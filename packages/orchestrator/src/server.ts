import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { profileRoutes } from './routes/profiles';
import { proxyRoutes } from './routes/proxies';
import { postRoutes } from './routes/posts';
import { healthRoutes } from './routes/health';
import { jobRoutes } from './routes/jobs';
import { adminRoutes } from './routes/admin';
import { mediaRoutes } from './routes/media';

export async function buildServer(): Promise<FastifyInstance> {
  const server = Fastify({
    logger: {
      level: process.env['NODE_ENV'] === 'production' ? 'warn' : 'info',
      transport:
        process.env['NODE_ENV'] !== 'production'
          ? { target: 'pino-pretty' }
          : undefined,
    },
  });

  // CORS: explicit allowlist only. `origin: true` reflects any origin + credentials,
  // which lets any website the operator visits call localhost:3001 and read responses
  // cross-origin — full data exfiltration. The default below is the Next.js dev URL;
  // override with ALLOWED_ORIGINS=https://yoursite.com when shipping.
  const allowedOrigins = (process.env['ALLOWED_ORIGINS'] ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  await server.register(cors, {
    origin: allowedOrigins,
    credentials: true,
  });

  await server.register(multipart, {
    limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB
  });

  // Health ping (no auth needed)
  server.get('/ping', async () => ({ ok: true, ts: new Date().toISOString() }));

  // API routes
  await server.register(profileRoutes, { prefix: '/api/profiles' });
  await server.register(proxyRoutes, { prefix: '/api/proxies' });
  await server.register(postRoutes, { prefix: '/api/posts' });
  await server.register(healthRoutes, { prefix: '/api/health' });
  await server.register(jobRoutes, { prefix: '/api/jobs' });
  await server.register(adminRoutes, { prefix: '/api/admin' });
  await server.register(mediaRoutes, { prefix: '/api/media' });

  server.setErrorHandler((error, _req, reply) => {
    server.log.error(error);
    const statusCode = error.statusCode ?? 500;
    // Production: hide error.message (may contain paths, env vars, stack frames).
    // Dev: surface the message so debugging stays fast.
    const isProd = process.env['NODE_ENV'] === 'production';
    reply.status(statusCode).send({
      error: isProd && statusCode >= 500 ? 'Internal Server Error' : (error.message ?? 'Internal Server Error'),
      statusCode,
    });
  });

  return server;
}
