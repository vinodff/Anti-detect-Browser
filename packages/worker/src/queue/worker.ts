import { Worker, Job } from 'bullmq';
import IORedis from 'ioredis';
import axios from 'axios';
import { launchProfile, getSession } from '../browser/camoufox';
import { executeWarmupPhase } from '../warmup/sequences';
import { postToInstagramFeed } from '../platforms/instagram/feedPost';
import { uploadYouTubeVideo } from '../platforms/youtube/upload';

const ORCHESTRATOR_URL = process.env['ORCHESTRATOR_URL'] ?? 'http://localhost:3001';

const connection = new IORedis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
  enableOfflineQueue: false,
  lazyConnect: true,
});
connection.on('error', (err) => console.error('[Redis] connection error:', err.message));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getProfileAndPost(profileId: string, postId: string): Promise<{
  profile: any;
  post: any;
  credentials: any;
}> {
  const [profileResp, postResp] = await Promise.all([
    axios.get(`${ORCHESTRATOR_URL}/api/profiles/${profileId}`),
    axios.get(`${ORCHESTRATOR_URL}/api/posts/${postId}`),
  ]);
  let credentials = null;
  try {
    const credsResp = await axios.get(`${ORCHESTRATOR_URL}/api/profiles/${profileId}/credentials`);
    credentials = credsResp.data;
  } catch {
    // credentials not set yet
  }
  return { profile: profileResp.data, post: postResp.data, credentials };
}

const postJobWorker = new Worker(
  'posts',
  async (job: Job) => {
    const { profile_id, post_id } = job.data as { profile_id: string; post_id: string };
    const { profile, post } = await getProfileAndPost(profile_id, post_id);

    // Get or create browser session
    let session = getSession(profile_id);
    if (!session) {
      const proxy = profile.proxy_id
        ? (await axios.get(`${ORCHESTRATOR_URL}/api/proxies/${profile.proxy_id}`)).data
        : null;
      session = await launchProfile(profile, proxy);
    }

    // Execute posting based on platform
    if (profile.platform === 'instagram') {
      const result = await postToInstagramFeed(
        session.page,
        {
          mediaPath: post.media_paths[0],
          caption: post.caption ?? '',
          hashtags: post.hashtags ?? [],
        },
        profile.personality
      );
      if (result.challenge) {
        return { status: 'challenge_required', challenge: result.challenge };
      }
      return { status: 'posted', postUrl: result.postUrl };
    }

    if (profile.platform === 'youtube') {
      const result = await uploadYouTubeVideo(
        session.page,
        {
          videoPath: post.media_paths[0],
          title: post.title ?? '',
          description: post.description ?? '',
          tags: post.tags ?? [],
          isShort: post.post_type === 'short',
        },
        profile.personality
      );
      if (!result.success) {
        return { status: 'failed', challenge: result.challenge };
      }
      return { status: 'posted', videoId: result.videoId };
    }

    throw new Error(`Unknown platform: ${profile.platform}`);
  },
  { connection, concurrency: 2 }
);

const warmupJobWorker = new Worker(
  'warmup',
  async (job: Job) => {
    const { profile_id } = job.data as { profile_id: string };
    const profileResp = await axios.get(`${ORCHESTRATOR_URL}/api/profiles/${profile_id}`);
    const profile = profileResp.data;

    let session = getSession(profile_id);
    if (!session) {
      const proxy = profile.proxy_id
        ? (await axios.get(`${ORCHESTRATOR_URL}/api/proxies/${profile.proxy_id}`)).data
        : null;
      session = await launchProfile(profile, proxy);
    }

    await executeWarmupPhase(session.page, profile, profile.platform, profile.personality);
    return { status: 'completed' };
  },
  { connection, concurrency: 1 }
);

export async function startQueueWorkers(): Promise<void> {
  postJobWorker.on('failed', (job, err) => console.error(`Post job ${job?.id} failed:`, err.message));
  postJobWorker.on('error', (err) => console.error('[postJobWorker] error:', err.message));
  warmupJobWorker.on('failed', (job, err) => console.error(`Warmup job ${job?.id} failed:`, err.message));
  warmupJobWorker.on('error', (err) => console.error('[warmupJobWorker] error:', err.message));
  console.log('Worker queue processors started');
}

export async function stopQueueWorkers(): Promise<void> {
  await postJobWorker.close();
  await warmupJobWorker.close();
}
