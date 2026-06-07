import { Queue } from 'bullmq';
import IORedis from 'ioredis';

const connection = new IORedis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
});

export const postQueue = new Queue('posts', { connection });
export const warmupQueue = new Queue('warmup', { connection });
export const healthQueue = new Queue('health', { connection });

export { connection as redisConnection };
