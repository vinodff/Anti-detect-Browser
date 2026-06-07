import 'dotenv/config';
import { buildServer } from './server';
import { startQueueWorkers, stopQueueWorkers } from './queue/workers/postWorker';
import { scheduleHealthChecks } from './services/proxyService';
import { startDuePostsPoller } from './services/schedulerService';
import { startWarmupAutopilot } from './services/warmupAutopilot';
import { pool } from './db/client';
import { redisConnection } from './queue/queues';

const PORT = parseInt(process.env['PORT'] ?? '3001', 10);

async function main(): Promise<void> {
  const server = await buildServer();

  // Start background services
  await startQueueWorkers();
  scheduleHealthChecks();
  startDuePostsPoller();
  startWarmupAutopilot();

  try {
    await server.listen({ port: PORT, host: '0.0.0.0' });
    server.log.info(`GhostStack Orchestrator running on port ${PORT}`);
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }

  const shutdown = async (signal: string): Promise<void> => {
    server.log.info(`${signal} received — shutting down`);
    await server.close();
    await stopQueueWorkers();
    await redisConnection.disconnect();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
