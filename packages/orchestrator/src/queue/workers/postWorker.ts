import { Worker, Job } from 'bullmq';
import { redisConnection } from '../queues';
import { updatePostStatus, getPost } from '../../db/queries/posts';
import { getProfile } from '../../db/queries/profiles';
import { getProxy } from '../../db/queries/proxies';
import { pool } from '../../db/client';
import { workerPost } from '../../services/workerClient';

async function logJobEvent(
  jobId: string,
  jobType: string,
  profileId: string | undefined,
  status: string,
  message?: string
): Promise<void> {
  await pool.query(
    `INSERT INTO job_events (job_id, job_type, profile_id, status, message)
     VALUES ($1, $2, $3, $4, $5)`,
    [jobId, jobType, profileId ?? null, status, message ?? null]
  );
}

// Per-profile in-process lock. BullMQ concurrency=3 means three workers can pull
// jobs at once; without this lock, two jobs for the SAME profile run in parallel,
// either hammering the same Camoufox window (double-click Share) or racing for
// the session lock and corrupting cookies. The lock is held only while we hold
// the worker hostage; jobs queued for the same profile are not lost — BullMQ
// retries via the throw path below.
const _activeProfiles = new Set<string>();

async function processPostJob(job: Job): Promise<void> {
  const { profile_id, post_id } = job.data as { profile_id: string; post_id: string };

  // Per-profile single-flight check
  if (_activeProfiles.has(profile_id)) {
    // Throw so BullMQ retries this job after another job for the same profile finishes
    throw new Error(`Profile ${profile_id} is already running a job; will retry`);
  }
  _activeProfiles.add(profile_id);

  try {
    await logJobEvent(job.id!, 'post', profile_id, 'started', `Processing post ${post_id}`);
    await updatePostStatus(post_id, 'posting');

    const [profile, post] = await Promise.all([
      getProfile(profile_id),
      getPost(post_id),
    ]);
    if (!profile) {
      await updatePostStatus(post_id, 'failed', 'Profile not found');
      throw new Error(`Profile ${profile_id} not found`);
    }
    if (!post) {
      await updatePostStatus(post_id, 'failed', 'Post not found');
      throw new Error(`Post ${post_id} not found`);
    }

    // P1-41: enqueuer or stale retry could pass a profile_id that doesn't match
    // the post's actual profile_id. If we trust job.data blindly, the worker
    // posts content under profile A's session/proxy/fingerprint while audit logs
    // attribute it to profile B — silent cross-profile content misposting.
    if (post.profile_id !== profile_id) {
      await updatePostStatus(post_id, 'failed', 'Job profile_id mismatch with post profile_id');
      throw new Error(
        `Job profile_id=${profile_id} does not match post.profile_id=${post.profile_id}; refusing to post`
      );
    }

    // P1-42: post might have been cancelled while the job sat in the queue.
    // Without this check, a stale BullMQ job fires and posts content the user
    // explicitly cancelled. Acceptable states for posting: queued/scheduled/posting.
    if (post.status === 'draft' || post.status === 'posted' || post.status === 'failed' || post.status === 'blocked') {
      await logJobEvent(job.id!, 'post', profile_id, 'skipped', `Post status is ${post.status} — skipping`);
      return;
    }

    const proxy = profile.proxy_id ? await getProxy(profile.proxy_id) : null;

    try {
      const data = await workerPost<{ status: string; challenge?: string }>(
        '/post',
        { profile, proxy, post },
        { timeout: 300000 }
      );

      const { status: workerStatus, challenge } = data;

      if (workerStatus === 'posted') {
        await updatePostStatus(post_id, 'posted');
        await logJobEvent(job.id!, 'post', profile_id, 'completed', `Posted successfully`);
      } else if (workerStatus === 'challenge_required' || challenge) {
        await updatePostStatus(post_id, 'blocked', `Challenge: ${challenge}`);
        await logJobEvent(job.id!, 'post', profile_id, 'challenge_required', challenge);
      } else {
        await updatePostStatus(post_id, 'failed', workerStatus);
        throw new Error(`Worker returned unexpected status: ${workerStatus}`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      await updatePostStatus(post_id, 'failed', message);
      await logJobEvent(job.id!, 'post', profile_id, 'failed', message);
      throw err;
    }
  } finally {
    _activeProfiles.delete(profile_id);
  }
}

let postWorker: Worker | null = null;
let warmupWorkerInstance: Worker | null = null;

export async function startQueueWorkers(): Promise<void> {
  postWorker = new Worker('posts', processPostJob, {
    connection: redisConnection,
    concurrency: 3,
    // YouTube uploads can take 10+ minutes; default lockDuration of 30s causes
    // BullMQ to mark the job stalled and re-queue it WHILE the upload is still
    // running. Set to 15 min and stalled-check interval to match.
    lockDuration: 15 * 60 * 1000,
    stalledInterval: 60 * 1000,
    maxStalledCount: 1,
    limiter: { max: 5, duration: 60000 }, // 5 jobs per minute
  });

  postWorker.on('failed', (job, err) => {
    console.error(`Post job ${job?.id} failed:`, err.message);
  });

  warmupWorkerInstance = new Worker(
    'warmup',
    async (job: Job) => {
      const { profile_id, durationMinutes } = job.data as { profile_id: string; durationMinutes?: number };
      // Same per-profile lock applies — warmup and post for the same profile
      // must not run concurrently against the same Camoufox window.
      if (_activeProfiles.has(profile_id)) {
        throw new Error(`Profile ${profile_id} is already running a job; will retry`);
      }
      _activeProfiles.add(profile_id);
      try {
        await logJobEvent(job.id!, 'warmup', profile_id, 'started');
        const profile = await getProfile(profile_id);
        if (!profile) {
          await logJobEvent(job.id!, 'warmup', profile_id, 'failed', 'Profile not found');
          throw new Error(`Profile ${profile_id} not found`);
        }
        const proxy = profile.proxy_id ? await getProxy(profile.proxy_id) : null;
        // Autopilot passes a randomized durationMinutes so each session length
        // differs. The worker clamps and jitters it further.
        await workerPost('/warmup', { profile, proxy, durationMinutes }, { timeout: ((durationMinutes ?? 10) + 6) * 60 * 1000 });
        await logJobEvent(job.id!, 'warmup', profile_id, 'completed');
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Warmup failed';
        await logJobEvent(job.id!, 'warmup', profile_id, 'failed', message);
        throw err;
      } finally {
        _activeProfiles.delete(profile_id);
      }
    },
    {
      connection: redisConnection,
      concurrency: 2,
      lockDuration: 15 * 60 * 1000,
      stalledInterval: 60 * 1000,
      maxStalledCount: 1,
    }
  );

  console.log('BullMQ workers started (posts, warmup)');
}

export async function stopQueueWorkers(): Promise<void> {
  await postWorker?.close();
  await warmupWorkerInstance?.close();
}
