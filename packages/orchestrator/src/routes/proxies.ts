import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createProxy,
  listProxies,
  getProxy,
  updateProxy,
  deleteProxy,
  assignProxyToProfile,
} from '../db/queries/proxies';
import { checkProxyHealth } from '../services/proxyService';

const CreateProxySchema = z.object({
  type: z.enum(['http', 'https', 'socks5']),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  username: z.string().optional(),
  password: z.string().optional(),
  geo_country: z.string().min(2),
  geo_city: z.string().min(1),
  carrier: z.string().optional(),
  trust_tier: z.enum(['mobile_carrier', 'residential', 'datacenter']),
});

export async function proxyRoutes(server: FastifyInstance): Promise<void> {
  // List all proxies
  server.get('/', async () => listProxies());

  // Create proxy
  server.post('/', async (req, reply) => {
    const body = CreateProxySchema.parse(req.body);
    const proxy = await createProxy({ id: crypto.randomUUID(), ...body });
    reply.status(201).send(proxy);
  });

  // Get proxy
  server.get('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proxy = await getProxy(id);
    if (!proxy) return reply.status(404).send({ error: 'Proxy not found' });
    return proxy;
  });

  // Update proxy
  server.patch('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proxy = await updateProxy(id, req.body as Record<string, unknown>);
    if (!proxy) return reply.status(404).send({ error: 'Proxy not found' });
    return proxy;
  });

  // Delete proxy
  server.delete('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteProxy(id);
    reply.status(204).send();
  });

  // Assign proxy to profile
  server.post('/:id/assign', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { profile_id } = req.body as { profile_id: string };
    if (!profile_id) return reply.status(400).send({ error: 'profile_id required' });
    await assignProxyToProfile(id, profile_id);
    reply.status(204).send();
  });

  // Run health check now
  server.post('/:id/check', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proxy = await getProxy(id);
    if (!proxy) return reply.status(404).send({ error: 'Proxy not found' });

    const result = await checkProxyHealth(proxy);
    return result;
  });
}
