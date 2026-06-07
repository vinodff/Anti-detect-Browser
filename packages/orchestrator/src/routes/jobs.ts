import { FastifyInstance } from 'fastify';
import { postQueue, warmupQueue, healthQueue } from '../queue/queues';
import { pool } from '../db/client';

export async function jobRoutes(server: FastifyInstance): Promise<void> {
  // List recent jobs from DB audit log
  server.get('/', async () => {
    const { rows } = await pool.query(
      `SELECT job_id, job_type, profile_id, status, message, data, created_at
       FROM job_events ORDER BY created_at DESC LIMIT 50`
    );
    return rows;
  });

  // Get BullMQ job state
  server.get('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const job =
      (await postQueue.getJob(id)) ??
      (await warmupQueue.getJob(id)) ??
      (await healthQueue.getJob(id));

    if (!job) return reply.status(404).send({ error: 'Job not found' });

    const state = await job.getState();
    return {
      id: job.id,
      name: job.name,
      data: job.data,
      state,
      progress: job.progress,
      attemptsMade: job.attemptsMade,
      failedReason: job.failedReason,
      timestamp: job.timestamp,
    };
  });

  // Cancel a queued job
  server.post('/:id/cancel', async (req, reply) => {
    const { id } = req.params as { id: string };
    const job =
      (await postQueue.getJob(id)) ??
      (await warmupQueue.getJob(id)) ??
      (await healthQueue.getJob(id));

    if (!job) return reply.status(404).send({ error: 'Job not found' });
    await job.remove();
    reply.status(204).send();
  });
}
