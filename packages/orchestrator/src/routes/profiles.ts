import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createProfile,
  listProfiles,
  getProfile,
  updateProfile,
  deleteProfile,
} from '../db/queries/profiles';
import { getProxy } from '../db/queries/proxies';
import { storeCredentials, getMaskedCredentials } from '../services/credentialVault';
import { generateFingerprint, generatePersonality } from '../services/fingerprintGenerator';
import { generatePersonaContract, selectArchetypeForPortfolio } from '../services/personaGenerator';
import { recordAudit } from '../services/auditLog';
import { workerPost } from '../services/workerClient';
import path from 'node:path';
import fs from 'node:fs';

const CreateProfileSchema = z.object({
  name: z.string().min(1).max(100),
  platform: z.enum(['instagram', 'youtube']),
  handle: z.string().optional(),
  proxy_id: z.string().uuid().optional(),
  geo_country: z.string().min(2),
  geo_city: z.string().min(1),
  os_family: z.enum(['windows', 'macos', 'linux', 'android', 'ios']),
});

const CredentialsSchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
  totp_secret: z.string().optional(),
  recovery_email: z.string().optional(),
});

const PROFILES_DIR = process.env['PROFILES_DIR'] ?? './data/profiles';

// CSV columns: name,platform,geo_country,geo_city,os_family,proxy_id(optional)
function parseProfilesCsv(csv: string): z.infer<typeof CreateProfileSchema>[] {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  const headers = lines[0]?.toLowerCase().split(',').map((h) => h.trim()) ?? [];
  return lines.slice(1).map((line) => {
    const values = line.split(',').map((v) => v.trim());
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { row[h] = values[i] ?? ''; });
    return {
      name: row['name'] ?? `Profile-${Date.now()}`,
      platform: (row['platform'] === 'youtube' ? 'youtube' : 'instagram') as 'instagram' | 'youtube',
      geo_country: row['geo_country'] || 'IN',
      geo_city: row['geo_city'] || 'Hyderabad',
      os_family: (['windows', 'macos', 'linux', 'android', 'ios'].includes(row['os_family'])
        ? row['os_family']
        : 'android') as z.infer<typeof CreateProfileSchema>['os_family'],
      proxy_id: row['proxy_id'] || undefined,
      handle: row['handle'] || undefined,
    };
  });
}

export async function profileRoutes(server: FastifyInstance): Promise<void> {
  // List all profiles
  server.get('/', async (req) => {
    const query = req.query as { platform?: string };
    return listProfiles(query.platform ? { platform: query.platform as 'instagram' | 'youtube' } : undefined);
  });

  // Create profile
  server.post('/', async (req, reply) => {
    const body = CreateProfileSchema.parse(req.body);

    const fingerprint = generateFingerprint({ os_family: body.os_family, geo_country: body.geo_country, geo_city: body.geo_city });
    const personality = generatePersonality(body.geo_country);
    const profileId = crypto.randomUUID();
    const profileDir = path.join(PROFILES_DIR, profileId);
    fs.mkdirSync(profileDir, { recursive: true });

    // Trust Framework §5 — generate the Persona Contract. Frozen at this moment.
    // Pick an archetype that doesn't already exist in the portfolio (graph diversity).
    const existing = await listProfiles();
    const existingArchetypes = existing
      .map((p) => p.persona_contract?.archetype)
      .filter((a): a is NonNullable<typeof a> => !!a);
    const archetype = selectArchetypeForPortfolio(body.platform, existingArchetypes);
    const personaContract = generatePersonaContract({
      archetype,
      geoCountry: body.geo_country,
      platform: body.platform,
    });

    const profile = await createProfile({
      id: profileId,
      ...body,
      fingerprint,
      personality,
      persona_contract: personaContract,
      profile_dir: profileDir,
    });

    await recordAudit({
      action: 'profile_created',
      resource_type: 'profile',
      resource_id: profileId,
      after_state: {
        name: profile.name,
        platform: profile.platform,
        geo_country: profile.geo_country,
        archetype: personaContract.archetype,
        niche: personaContract.niche_primary,
      },
      reason: 'manual creation via /api/profiles',
    });

    reply.status(201).send(profile);
  });

  // Bulk import from CSV
  server.post('/import/csv', async (req, reply) => {
    const body = req.body as { csv: string };
    if (!body?.csv) return reply.status(400).send({ error: 'csv field required' });

    let rows: z.infer<typeof CreateProfileSchema>[];
    try {
      rows = parseProfilesCsv(body.csv);
    } catch (err) {
      return reply.status(400).send({ error: `CSV parse error: ${err instanceof Error ? err.message : err}` });
    }
    if (rows.length === 0) return reply.status(400).send({ error: 'No valid rows found in CSV' });
    if (rows.length > 50) return reply.status(400).send({ error: 'Maximum 50 profiles per import' });

    const results: { name: string; id?: string; error?: string }[] = [];
    const existing = await listProfiles();
    const existingArchetypes = existing
      .map((p) => p.persona_contract?.archetype)
      .filter((a): a is NonNullable<typeof a> => !!a);
    for (const row of rows) {
      try {
        const parsed = CreateProfileSchema.parse(row);
        const fingerprint = generateFingerprint({ os_family: parsed.os_family, geo_country: parsed.geo_country, geo_city: parsed.geo_city });
        const personality = generatePersonality(parsed.geo_country);
        const profileId = crypto.randomUUID();
        const profileDir = path.join(PROFILES_DIR, profileId);
        fs.mkdirSync(profileDir, { recursive: true });
        const archetype = selectArchetypeForPortfolio(parsed.platform, existingArchetypes);
        existingArchetypes.push(archetype);
        const personaContract = generatePersonaContract({
          archetype,
          geoCountry: parsed.geo_country,
          platform: parsed.platform,
        });
        const profile = await createProfile({
          id: profileId, ...parsed, fingerprint, personality,
          persona_contract: personaContract, profile_dir: profileDir,
        });
        results.push({ name: row.name, id: profile.id });
      } catch (err) {
        results.push({ name: row.name, error: err instanceof Error ? err.message : String(err) });
      }
    }

    reply.status(207).send({ imported: results.filter((r) => r.id).length, failed: results.filter((r) => r.error).length, results });
  });

  // Get single profile
  server.get('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = await getProfile(id);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });
    return profile;
  });

  // Update profile
  server.patch('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const updates = req.body as Record<string, unknown>;
    const profile = await updateProfile(id, updates);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });
    return profile;
  });

  // Delete profile
  server.delete('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteProfile(id);
    reply.status(204).send();
  });

  // Manual login — opens user's REAL Chrome (no Playwright/CDP) at the profile's
  // data dir. The only reliable way past Google's "Couldn't sign you in" wall.
  server.post('/:id/manual-login', async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = await getProfile(id);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });
    // CRITICAL: forward the profile's proxy so manual-login Chrome routes
    // through it. Without this, Google sees the operator's REAL IP during
    // sign-in. The worker enforces the geo-leak guard and refuses (412) if
    // there's no proxy and no Tor (unless allow_geo_leak is passed).
    const proxy = profile.proxy_id ? await getProxy(profile.proxy_id) : null;
    const allowGeoLeak = (req.body as { allow_geo_leak?: boolean } | undefined)?.allow_geo_leak === true;
    try {
      const data = await workerPost(`/manual-login/${id}`, {
        geoCountry: profile.geo_country,
        geoCity: profile.geo_city,
        timezone: profile.fingerprint.timezone,
        locale: profile.fingerprint.locale,
        acceptLanguages: profile.fingerprint.languages,
        // CRITICAL: ship the full fingerprint so the worker's stealth extension
        // injects the correct UA/cores/RAM/GPU/Battery/etc.
        fingerprint: profile.fingerprint,
        // Ship the proxy (creds get sealed by workerClient) so manual-login
        // Chrome egresses through it instead of the real IP.
        proxy: proxy ?? undefined,
        allow_geo_leak: allowGeoLeak,
      }, { timeout: 30000 });
      return data;
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string }; status?: number } };
      const status = axiosErr.response?.status ?? 502;
      return reply.status(status === 412 ? 412 : 502).send({
        error: axiosErr.response?.data?.error || (err instanceof Error ? err.message : 'Worker error'),
        code: status === 412 ? 'NO_PROXY_NO_TOR' : undefined,
      });
    }
  });

  // Trigger a human-like warmup session on demand. Runs synchronously so the
  // operator can watch the headed browser scroll/search/like/follow live.
  // The worker launches the profile (if not already open) and runs the warmup
  // sequence appropriate for the profile's current warmup_phase.
  server.post('/:id/warmup', async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = await getProfile(id);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });
    const body = (req.body ?? {}) as { durationMinutes?: number; allow_geo_leak?: boolean };
    const durationMinutes = typeof body.durationMinutes === 'number'
      ? Math.max(1, Math.min(120, body.durationMinutes))
      : undefined;
    try {
      const proxy = profile.proxy_id ? await getProxy(profile.proxy_id) : null;
      // HTTP timeout must exceed the warmup duration + margin so the request
      // doesn't abort mid-session. Default 15 min; for longer timers, add 5 min.
      const httpTimeoutMs = ((durationMinutes ?? 10) + 5) * 60 * 1000;
      const data = await workerPost('/warmup', {
        profile,
        proxy: proxy ?? undefined,
        durationMinutes,
        allow_geo_leak: body.allow_geo_leak === true,
      }, { timeout: httpTimeoutMs });
      return data;
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string }; status?: number } };
      const status = axiosErr.response?.status ?? 502;
      return reply.status(status === 412 ? 412 : 502).send({
        error: axiosErr.response?.data?.error || (err instanceof Error ? err.message : 'Worker error'),
      });
    }
  });

  // Launch profile (sends to worker). Optional ?engine=chrome forces the
  // real-Chrome stealth path — required for Gmail/Google login (Firefox forks
  // hit "Couldn't sign you in — browser may not be secure").
  server.post('/:id/launch', async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = await getProfile(id);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });

    const { engine } = req.query as { engine?: 'firefox' | 'chrome' };
    const launchBody = (req.body ?? {}) as { allow_geo_leak?: boolean };
    try {
      const proxy = profile.proxy_id ? await getProxy(profile.proxy_id) : null;
      const data = await workerPost('/launch', {
        engine,
        profile,
        proxy: proxy ?? undefined,
        allow_geo_leak: launchBody.allow_geo_leak === true,
      }, { timeout: 90000 });
      return data;
    } catch (err: unknown) {
      let message = 'Worker unavailable';
      if (err && typeof err === 'object' && 'response' in err) {
        // Axios error — extract body from worker response
        const axiosErr = err as { response?: { data?: { error?: unknown; message?: string }; status?: number } };
        const body = axiosErr.response?.data;
        const status = axiosErr.response?.status ?? 502;
        if (body?.message) message = body.message;
        else if (typeof body?.error === 'string' && body.error) message = body.error;
        else if (typeof body?.error === 'object') message = JSON.stringify(body.error);
        else if (err instanceof Error && err.message) message = `Worker error ${status}: ${err.message}`;
        else message = `Worker returned HTTP ${status}`;
      } else if (err instanceof Error) {
        message = err.message || 'Worker unavailable';
      }
      return reply.status(502).send({ error: message });
    }
  });

  // Store credentials
  server.post('/:id/credentials', async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = await getProfile(id);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });

    const creds = CredentialsSchema.parse(req.body);
    await storeCredentials(id, creds);
    reply.status(204).send();
  });

  // Get credentials (masked — password never returned in cleartext).
  // Decryption still happens inside getMaskedCredentials but the result strips
  // the password before returning. We also emit a credentials_accessed audit
  // so credential reads have a forensic trail.
  server.get('/:id/credentials', async (req, reply) => {
    const { id } = req.params as { id: string };
    const masked = await getMaskedCredentials(id);
    if (!masked) return reply.status(404).send({ error: 'No credentials stored' });
    await recordAudit({
      action: 'credentials_accessed',
      resource_type: 'profile',
      resource_id: id,
      reason: 'GET /api/profiles/:id/credentials',
    }).catch(() => { /* audit failure should not block the response */ });
    return {
      email: masked.email,
      password_masked: masked.password_masked,
      has_totp: masked.has_totp,
      recovery_email: masked.recovery_email,
    };
  });
}
