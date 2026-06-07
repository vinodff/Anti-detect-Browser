import { FastifyInstance } from 'fastify';
import {
  getLatestHealthMetric,
  listHealthMetrics,
  insertProbeResult,
} from '../db/queries/health';
import { listProfiles, getProfile } from '../db/queries/profiles';
import { listProxies, getProxy } from '../db/queries/proxies';
import { listAllPosts } from '../db/queries/posts';
import { pool } from '../db/client';
import { workerGet, workerPost } from '../services/workerClient';

// Module-scoped progress for the portfolio "Score All" run. A single run at a
// time; the profiles table polls /scores/run-all/status to show progress.
const _scoreAllState: {
  running: boolean;
  total: number;
  done: number;
  failed: number;
  startedAt: string | null;
  currentProfile: string | null;
} = { running: false, total: 0, done: 0, failed: 0, startedAt: null, currentProfile: null };

export async function healthRoutes(server: FastifyInstance): Promise<void> {
  // Overview: stats across all profiles
  server.get('/overview', async () => {
    const profiles = await listProfiles();
    const proxies = await listProxies();
    const allPosts = await listAllPosts();

    const now = new Date();
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - 7);

    const postsThisWeek = allPosts.filter(
      (p) => new Date(p.scheduled_at) >= weekStart
    );

    // posts per day for last 7 days
    const postsPerDay: { date: string; count: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const count = postsThisWeek.filter(
        (p) => p.scheduled_at.slice(0, 10) === dateStr
      ).length;
      postsPerDay.push({ date: dateStr, count });
    }

    // Recent job events. Raw `message` may contain Playwright stack traces,
    // proxy creds, file paths, or other operator secrets — Playwright errors
    // are notorious for embedding userDataDir + full argv. Redact to a short
    // summary so the overview is safe to expose in dashboards.
    const { rows: recentJobs } = await pool.query<{
      job_id: string; job_type: string; profile_id: string | null;
      status: string; message: string | null; timestamp: string;
    }>(
      `SELECT job_id, job_type, profile_id, status, message, created_at as timestamp
       FROM job_events ORDER BY created_at DESC LIMIT 20`
    );

    const SECRET_PATTERNS = [
      /\/data\/profiles\/[^\s"]+/g,
      /[A-Za-z]:\\[^\s"]+/g,                    // Windows paths
      /password[=:][^\s,;]+/gi,
      /[A-Za-z0-9._-]+:[A-Za-z0-9._-]+@/g,       // user:pass@ in URLs
      /Bearer\s+[A-Za-z0-9._-]+/g,
    ];
    const safeJobs = recentJobs.map((j) => {
      let msg = j.message ?? null;
      if (msg) {
        for (const p of SECRET_PATTERNS) msg = msg.replace(p, '<redacted>');
        if (msg.length > 200) msg = msg.slice(0, 200) + '…';
      }
      return { ...j, message: msg };
    });

    return {
      total_profiles: profiles.length,
      active: profiles.filter((p) => p.status === 'active').length,
      paused: profiles.filter((p) => p.status === 'paused').length,
      quarantined: profiles.filter((p) => p.status === 'quarantined').length,
      banned: profiles.filter((p) => p.status === 'banned').length,
      proxies_healthy: proxies.filter((p) => p.status === 'active' && p.health_score > 50).length,
      proxies_failed: proxies.filter((p) => p.status === 'failed' || p.health_score <= 50).length,
      posts_this_week: postsThisWeek.length,
      posts_per_day: postsPerDay,
      recent_jobs: safeJobs,
    };
  });

  // Profile health history
  server.get('/:id', async (req) => {
    const { id } = req.params as { id: string };
    const metrics = await listHealthMetrics(id, 30);
    const latest = await getLatestHealthMetric(id);
    return { latest, history: metrics };
  });

  // Fingerprint probe
  server.post('/:id/probe/fingerprint', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const profile = await getProfile(id);
      const proxy = profile?.proxy_id ? await getProxy(profile.proxy_id) : null;
      const data = await workerPost('/probe/fingerprint', {
        profile_id: id,
        proxy: proxy ?? undefined,
      }, { timeout: 60000 });
      return reply.send(data);
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string } } };
      const message = axiosErr.response?.data?.error || (err instanceof Error ? err.message : 'Worker error');
      return reply.status(502).send({ error: message });
    }
  });

  // Full probe suite (iphey + pixelscan + browserleaks + tls.peet.ws)
  server.post('/:id/probe/full', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const profile = await getProfile(id);
      const proxy = profile?.proxy_id ? await getProxy(profile.proxy_id) : null;
      const data = await workerPost('/probe/full', {
        profile_id: id,
        proxy: proxy ?? undefined,
      }, { timeout: 180000 });
      return reply.send(data);
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string } } };
      const message = axiosErr.response?.data?.error || (err instanceof Error ? err.message : 'Worker error');
      return reply.status(502).send({ error: message });
    }
  });

  // Stealth score — run the measurement harness, persist the result, return it.
  // This is the number that proves every stealth change helped.
  server.post('/:id/score', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const profile = await getProfile(id);
      const proxy = profile?.proxy_id ? await getProxy(profile.proxy_id) : null;
      const data = await workerPost<{
        score: number; grade: string; breakdown: Record<string, number>;
        signals: string[]; probed_via: string; scored_at: string; error?: string;
      }>('/probe/score', { profile_id: id, proxy: proxy ?? undefined }, { timeout: 200000 });
      // Persist the score so the trend chart has history.
      await pool.query(
        `INSERT INTO probe_scores (profile_id, score, grade, breakdown, signals, probed_via)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, data.score, data.grade, JSON.stringify(data.breakdown ?? {}),
         JSON.stringify(data.signals ?? []), data.probed_via ?? 'incognito']
      ).catch(() => { /* persistence failure must not lose the live result */ });
      return reply.send(data);
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string } } };
      const message = axiosErr.response?.data?.error || (err instanceof Error ? err.message : 'Worker error');
      return reply.status(502).send({ error: message });
    }
  });

  // Score the whole fleet. Kicks off a sequential background run (one headless
  // browser at a time — never parallel, which would exhaust resources) and
  // returns immediately. Scores persist as each profile completes; the table
  // polls /scores/run-all/status and refetches /scores/overview to show them
  // landing progressively. Skips profiles with no proxy (the probe would launch
  // over the real IP / be refused).
  server.post('/scores/run-all', async (_req, reply) => {
    if (_scoreAllState.running) {
      return reply.code(409).send({ error: 'A score-all run is already in progress', state: _scoreAllState });
    }
    const profiles = await listProfiles();
    const eligible = profiles.filter((p) => p.proxy_id || process.env['USE_TOR'] === 'true');
    _scoreAllState.running = true;
    _scoreAllState.total = eligible.length;
    _scoreAllState.done = 0;
    _scoreAllState.failed = 0;
    _scoreAllState.startedAt = new Date().toISOString();
    _scoreAllState.currentProfile = null;

    // Fire-and-forget background loop. Not awaited so the HTTP call returns now.
    void (async () => {
      for (const p of eligible) {
        _scoreAllState.currentProfile = p.id;
        try {
          const proxy = p.proxy_id ? await getProxy(p.proxy_id) : null;
          const data = await workerPost<{
            score: number; grade: string; breakdown: Record<string, number>;
            signals: string[]; probed_via: string;
          }>('/probe/score', { profile_id: p.id, proxy: proxy ?? undefined }, { timeout: 200000 });
          await pool.query(
            `INSERT INTO probe_scores (profile_id, score, grade, breakdown, signals, probed_via)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [p.id, data.score, data.grade, JSON.stringify(data.breakdown ?? {}),
             JSON.stringify(data.signals ?? []), data.probed_via ?? 'incognito']
          ).catch(() => {});
          _scoreAllState.done++;
        } catch {
          _scoreAllState.failed++;
        }
        // Brief gap between profiles so probe sites don't rate-limit us.
        await new Promise((r) => setTimeout(r, 2000));
      }
      _scoreAllState.running = false;
      _scoreAllState.currentProfile = null;
    })();

    return reply.send({ started: eligible.length, skipped_no_proxy: profiles.length - eligible.length });
  });

  // Progress of the current/last score-all run.
  server.get('/scores/run-all/status', async (_req, reply) => {
    return reply.send(_scoreAllState);
  });

  // Portfolio stealth scores — latest score per profile, for the fleet view.
  // One query (DISTINCT ON) returns each profile's most recent score so the
  // profiles table can show a Stealth column without N round-trips.
  server.get('/scores/overview', async (_req, reply) => {
    const { rows } = await pool.query<{
      profile_id: string; score: number; grade: string; scored_at: string;
    }>(
      `SELECT DISTINCT ON (profile_id) profile_id, score, grade, scored_at
       FROM probe_scores
       ORDER BY profile_id, scored_at DESC`
    );
    const map: Record<string, { score: number; grade: string; scored_at: string }> = {};
    for (const r of rows) map[r.profile_id] = { score: r.score, grade: r.grade, scored_at: r.scored_at };
    return reply.send({ scores: map });
  });

  // Stealth score history — newest first, for the trend chart.
  server.get('/:id/scores', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { rows } = await pool.query<{
      score: number; grade: string; breakdown: Record<string, number>;
      signals: string[]; probed_via: string; scored_at: string;
    }>(
      `SELECT score, grade, breakdown, signals, probed_via, scored_at
       FROM probe_scores WHERE profile_id = $1 ORDER BY scored_at DESC LIMIT 30`,
      [id]
    );
    return reply.send({ scores: rows });
  });

  // Tor (free IP masking) status — proxies through to worker which actually
  // probes 127.0.0.1:9050. The UI uses this to show whether free IP masking
  // is available and to give the operator install instructions otherwise.
  server.get('/system/tor', async (_req, reply) => {
    try {
      const data = await workerGet('/system/tor', { timeout: 3000 });
      return reply.send(data);
    } catch (err: unknown) {
      return reply.status(502).send({
        available: false,
        error: err instanceof Error ? err.message : 'Worker unreachable',
      });
    }
  });

  // Manual probe trigger
  server.post('/:id/probe', async (req, reply) => {
    const { id } = req.params as { id: string };

    try {
      const data = await workerPost<{ visible?: boolean }>('/probe/shadowban', {
        profile_id: id,
      }, { timeout: 120000 });

      const result = {
        id: crypto.randomUUID(),
        profile_id: id,
        probe_type: 'hashtag_reach' as const,
        passed: data.visible === true,
        details: data as Record<string, unknown>,
      };

      await insertProbeResult(result);
      return { ...result, timestamp: new Date().toISOString() };
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string } } };
      const message = axiosErr.response?.data?.error || (err instanceof Error ? err.message : 'Worker error');
      return reply.status(502).send({ error: message });
    }
  });
}
