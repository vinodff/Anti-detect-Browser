import * as cron from 'node-cron';
import type { ScheduledPost, PersonalityVector } from '@ghoststack/shared';
import { MIN_POST_STAGGER_MS } from '@ghoststack/shared';
import { postQueue } from '../queue/queues';
import {
  listDuePosts,
  updatePostStatus,
  getRecentPostsInWindowForProfile,
} from '../db/queries/posts';
import { recomputePortfolioTrust } from './trustScore';
import { tryPromoteAllProfiles } from './lifecycleManager';
import { autoDetectAllProfiles, releaseExpiredPauses } from './incidentPlaybook';

const STAGGER_MS = MIN_POST_STAGGER_MS; // 12 minutes

export async function schedulePost(post: ScheduledPost): Promise<void> {
  const now = Date.now();
  const scheduledAt = new Date(post.scheduled_at).getTime();
  if (isNaN(scheduledAt)) {
    throw new Error(`Invalid scheduled_at date for post ${post.id}: ${post.scheduled_at}`);
  }
  const delay = Math.max(0, scheduledAt - now);

  await postQueue.add(
    'post',
    {
      type: 'post',
      profile_id: post.profile_id,
      post_id: post.id,
    },
    {
      delay,
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 30000, // 30 seconds base
      },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
      jobId: `post:${post.id}`,
    }
  );

  // Mark as queued
  await updatePostStatus(post.id, 'queued');
}

export async function enforceStagger(
  profileId: string,
  scheduledAt: Date
): Promise<Date> {
  // Iterative (not recursive) to avoid stack overflow when many posts are clustered.
  // 50 iterations = can handle up to 50 × (STAGGER_MS + 1min) of conflicts, ~10 hours.
  const MAX_ITERATIONS = 50;
  let current = scheduledAt;

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const windowStart = new Date(current.getTime() - STAGGER_MS);
    const windowEnd = new Date(current.getTime() + STAGGER_MS);
    // P0-16: use the per-profile query so we space THIS profile's posts apart.
    // The prior call used getRecentPostsInWindow(..., excludeProfileId) which
    // listed every OTHER profile's posts in the window and ignored the target
    // profile entirely — the exact inverse of what stagger is supposed to do.
    const conflicting = await getRecentPostsInWindowForProfile(windowStart, windowEnd, profileId);

    if (conflicting.length === 0) return current;

    const latestConflict = conflicting.reduce((latest, post) => {
      const postTime = new Date(post.scheduled_at).getTime();
      return isNaN(postTime) ? latest : Math.max(latest, postTime);
    }, 0);

    current = new Date(latestConflict + STAGGER_MS + 60_000); // +1 min buffer
  }

  console.warn(`[enforceStagger] Hit iteration limit for profile ${profileId} — using best-effort time ${current.toISOString()}`);
  return current;
}

export function startDuePostsPoller(): void {
  // Poll every 60 seconds for due posts
  cron.schedule('*/1 * * * *', async () => {
    try {
      const duePosts = await listDuePosts();

      if (duePosts.length === 0) return;

      console.log(`[schedulerService] Found ${duePosts.length} due posts to enqueue`);

      for (const post of duePosts) {
        try {
          // Check if already in queue
          const existingJob = await postQueue.getJob(`post:${post.id}`);
          if (existingJob) {
            const state = await existingJob.getState();
            if (state !== 'failed') {
              continue; // Already queued
            }
          }

          await schedulePost(post);
          console.log(`[schedulerService] Enqueued post ${post.id} for profile ${post.profile_id}`);
        } catch (err) {
          console.error(`[schedulerService] Failed to enqueue post ${post.id}:`, err);
        }
      }
    } catch (err) {
      console.error('[schedulerService] Due posts poller error:', err);
    }
  });

  console.log('[schedulerService] Due posts poller started (60s interval)');

  // Trust Framework §3: nightly recompute of TrustScore for all profiles.
  // 2 AM IST = 20:30 UTC. Cron is configured in UTC.
  cron.schedule('30 20 * * *', async () => {
    try {
      const result = await recomputePortfolioTrust();
      console.log(`[trustScore] Nightly recompute: ${result.updated} profiles in ${result.durationMs}ms`);
    } catch (err) {
      console.error('[trustScore] Nightly recompute failed:', err);
    }
  });
  console.log('[trustScore] Nightly recompute scheduled (20:30 UTC = 02:00 IST)');

  // Trust Framework §4: 5 minutes after TrustScore recompute, evaluate phase promotions
  cron.schedule('35 20 * * *', async () => {
    try {
      const result = await tryPromoteAllProfiles();
      if (result.promoted > 0) {
        console.log(`[lifecycle] Promoted ${result.promoted}/${result.evaluated} profiles:`,
          result.transitions.map((t) => `${t.profile_id.slice(0,8)}: ${t.from}→${t.to}`).join(', '));
      } else {
        console.log(`[lifecycle] Evaluated ${result.evaluated} profiles, no promotions`);
      }
    } catch (err) {
      console.error('[lifecycle] Nightly promotion check failed:', err);
    }
  });
  console.log('[lifecycle] Nightly promotion check scheduled (20:35 UTC)');

  // Trust Framework §7: incident auto-detect runs every 30 minutes
  cron.schedule('*/30 * * * *', async () => {
    try {
      const result = await autoDetectAllProfiles();
      if (result.incidentsFired > 0) {
        console.log(`[incident] Auto-detect fired ${result.incidentsFired} incidents across ${result.profilesChecked} profiles`);
      }
    } catch (err) {
      console.error('[incident] Auto-detect failed:', err);
    }
  });
  console.log('[incident] Auto-detect scheduled (every 30 min)');

  // Release expired pauses every minute
  cron.schedule('* * * * *', async () => {
    try {
      const released = await releaseExpiredPauses();
      if (released > 0) console.log(`[incident] Released ${released} expired pauses`);
    } catch (err) {
      console.error('[incident] Pause release failed:', err);
    }
  });
  console.log('[incident] Pause release scheduled (every minute)');
}

// Shift a scheduled time out of the profile's quiet hours into the nearest peak hour.
// `personality.quiet_hours` are LOCAL hours in the profile's timezone — so we
// need to convert UTC → profile-local using the profile's actual IANA timezone,
// not the previous hardcoded IST/UTC+5:30 (which broke every non-Indian profile).
export function enforceCircadian(
  scheduledAt: Date,
  personality: PersonalityVector,
  timezone?: string
): Date {
  if (!personality.quiet_hours || personality.quiet_hours.length === 0) return scheduledAt;

  const tz = timezone || 'Asia/Kolkata';
  // Use Intl.DateTimeFormat to read the hour in the profile's actual TZ.
  // Handles DST and arbitrary zones correctly; the previous arithmetic
  // hardcoded +5:30 and made US/EU profiles post during their quiet hours.
  const hourInTz = (d: Date): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour: 'numeric', hour12: false,
    }).formatToParts(d);
    const h = parts.find((p) => p.type === 'hour')?.value ?? '0';
    return parseInt(h, 10) % 24;
  };

  const localHour = hourInTz(scheduledAt);
  if (!personality.quiet_hours.includes(localHour)) return scheduledAt;

  // Walk forward in 1-hour steps; re-check using the TZ each time so we
  // correctly cross DST boundaries.
  for (let offset = 1; offset <= 24; offset++) {
    const candidate = new Date(scheduledAt.getTime() + offset * 60 * 60 * 1000);
    if (!personality.quiet_hours.includes(hourInTz(candidate))) {
      return candidate;
    }
  }
  console.warn('[enforceCircadian] All 24 hours are quiet_hours — circadian enforcement skipped. Check personality config.');
  return scheduledAt;
}

export async function cancelScheduledPost(postId: string): Promise<boolean> {
  const job = await postQueue.getJob(`post:${postId}`);
  if (!job) {
    // No queued job — still mark draft so the row doesn't sit in 'scheduled'.
    await updatePostStatus(postId, 'draft');
    return false;
  }

  // job.remove() can throw on running jobs ("Job is locked"). Let the error
  // propagate so callers can decide: a running upload should NOT silently
  // continue while the DB says 'draft'. Previously this swallowed and returned
  // false, leaving stale BullMQ jobs that fired later against a 'draft' row.
  await job.remove();
  await updatePostStatus(postId, 'draft');
  return true;
}
