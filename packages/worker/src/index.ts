import 'dotenv/config';
import { buildServer } from './server';
import { startQueueWorkers, stopQueueWorkers } from './queue/worker';
import { closeAllSessions } from './browser/camoufox';

const PORT = parseInt(process.env.PORT ?? '3002', 10);

async function main(): Promise<void> {
  const server = await buildServer();

  // Start BullMQ workers connected to same Redis as orchestrator
  await startQueueWorkers();

  // Start Fastify HTTP server
  try {
    await server.listen({ port: PORT, host: '0.0.0.0' });
    server.log.info(`GhostStack Worker listening on port ${PORT}`);
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }

  // Graceful shutdown
  const shutdown = async (signal: string): Promise<void> => {
    server.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await server.close();
      await stopQueueWorkers();
      await closeAllSessions();
      server.log.info('Shutdown complete');
      process.exit(0);
    } catch (shutdownErr) {
      server.log.error({ err: shutdownErr }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('uncaughtException', (err) => {
    server.log.error({ err }, 'Uncaught exception');
    shutdown('uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    server.log.error({ err: reason }, 'Unhandled rejection');
    shutdown('unhandledRejection');
  });
}

main().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
