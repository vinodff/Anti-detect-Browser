import { FastifyInstance } from 'fastify';
import * as crypto from 'node:crypto';
import { pool } from '../db/client';
import {
  isTotpEnabled,
  setupTotp,
  verifyAndEnableTotp,
  verifyTotpToken,
  disableTotp,
} from '../services/totpService';
import { auditAccountGraph } from '../services/graphPolicy';
import { classifyShadowbanRisk, classifyPortfolioRisk } from '../services/shadowbanClassifier';
import {
  computeTrustScore,
  persistTrustScore,
  getLatestTrustScore,
  getTrustScoreHistory,
  recomputePortfolioTrust,
} from '../services/trustScore';
import { generatePersonaContract, selectArchetypeForPortfolio } from '../services/personaGenerator';
import { listProfiles, getProfile } from '../db/queries/profiles';
import {
  tryPromoteProfile,
  tryPromoteAllProfiles,
  getPhaseHistory,
  getPhaseGate,
  demoteProfile,
} from '../services/lifecycleManager';
import {
  recordIncident,
  isProfilePaused,
  listIncidents,
  autoDetectAllProfiles,
  type IncidentSignal,
} from '../services/incidentPlaybook';
import { queryAudit, type AuditAction } from '../services/auditLog';

export async function adminRoutes(server: FastifyInstance): Promise<void> {
  // Warmup autopilot status — whether the autonomous daily warmup drip is on,
  // plus how many warmup sessions fired in the last 24h across all profiles.
  server.get('/autopilot', async (_req, reply) => {
    const { isAutopilotEnabled } = await import('../services/warmupAutopilot');
    const { rows } = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM job_events
       WHERE job_type = 'warmup' AND status = 'started'
         AND created_at > NOW() - INTERVAL '24 hours'`
    );
    return reply.send({
      enabled: isAutopilotEnabled(),
      warmups_last_24h: parseInt(rows[0]?.n ?? '0', 10),
    });
  });

  // Export full database snapshot as JSON (no credentials — those stay encrypted in DB)
  server.get('/backup', async (_req, reply) => {
    const [profiles, proxies, posts, health] = await Promise.all([
      pool.query(`
        SELECT id, name, platform, handle, proxy_id, status, warmup_phase,
               geo_country, geo_city, os_family, fingerprint, personality,
               profile_dir, account_age_days, created_at, last_active_at
        FROM profiles WHERE deleted_at IS NULL ORDER BY created_at
      `),
      pool.query(`
        SELECT id, type, host, port, username, geo_country, geo_city,
               carrier, trust_tier, health_score, status, assigned_profile_id,
               last_checked_at, latency_ms, created_at
        FROM proxies ORDER BY created_at
      `),
      pool.query(`
        SELECT id, profile_id, platform, post_type, status, scheduled_at,
               posted_at, media_paths, caption, hashtags, title, description,
               tags, created_at
        FROM scheduled_posts ORDER BY scheduled_at
      `),
      pool.query(`
        SELECT profile_id, timestamp, status, hashtag_visible,
               reach_score, engagement_rate, captcha_count_7d,
               checkpoint_count_7d, notes
        FROM health_metrics ORDER BY timestamp DESC LIMIT 1000
      `),
    ]);

    const backup = {
      exported_at: new Date().toISOString(),
      version: '1',
      profiles: profiles.rows,
      proxies: proxies.rows,
      posts: posts.rows,
      health_metrics: health.rows,
    };

    const filename = `ghoststack-backup-${new Date().toISOString().slice(0, 10)}.json`;
    reply
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('Content-Type', 'application/json')
      .send(JSON.stringify(backup, null, 2));
  });

  // Encrypted backup — AES-256-GCM, key derived from MASTER_PASSWORD via PBKDF2.
  // Binary format: salt(32) || iv(12) || authTag(16) || ciphertext
  // Decrypt with: openssl enc -d -aes-256-gcm (or the matching decrypt util)
  server.get('/backup/encrypted', async (_req, reply) => {
    const masterPassword = process.env['MASTER_PASSWORD'];
    if (!masterPassword) {
      return reply.status(503).send({ error: 'MASTER_PASSWORD not set — start the server with it to enable encrypted backups' });
    }

    const [profiles, proxies, posts, health] = await Promise.all([
      pool.query(`
        SELECT id, name, platform, handle, proxy_id, status, warmup_phase,
               geo_country, geo_city, os_family, fingerprint, personality,
               profile_dir, account_age_days, created_at, last_active_at
        FROM profiles WHERE deleted_at IS NULL ORDER BY created_at
      `),
      pool.query(`
        SELECT id, type, host, port, username, geo_country, geo_city,
               carrier, trust_tier, health_score, status, assigned_profile_id,
               last_checked_at, latency_ms, created_at
        FROM proxies ORDER BY created_at
      `),
      pool.query(`
        SELECT id, profile_id, platform, post_type, status, scheduled_at,
               posted_at, media_paths, caption, hashtags, title, description,
               tags, created_at
        FROM scheduled_posts ORDER BY scheduled_at
      `),
      pool.query(`
        SELECT profile_id, timestamp, status, hashtag_visible,
               reach_score, engagement_rate, captcha_count_7d,
               checkpoint_count_7d, notes
        FROM health_metrics ORDER BY timestamp DESC LIMIT 1000
      `),
    ]);

    const backup = {
      exported_at: new Date().toISOString(),
      version: '1',
      profiles: profiles.rows,
      proxies: proxies.rows,
      posts: posts.rows,
      health_metrics: health.rows,
    };

    const plaintext = Buffer.from(JSON.stringify(backup), 'utf8');
    const salt = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const key = crypto.pbkdf2Sync(masterPassword, salt, 210_000, 32, 'sha256');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag(); // 16 bytes

    // Layout: salt(32) | iv(12) | authTag(16) | ciphertext
    const result = Buffer.concat([salt, iv, authTag, ciphertext]);

    const filename = `ghoststack-backup-${new Date().toISOString().slice(0, 10)}.enc`;
    reply
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('Content-Type', 'application/octet-stream')
      .send(result);
  });

  // Account graph policy audit — detects cross-portfolio engagement risks
  server.get('/graph-audit', async () => {
    return auditAccountGraph();
  });

  // Shadowban risk classification for a specific profile
  server.get('/shadowban-risk/:profileId', async (req, reply) => {
    const { profileId } = req.params as { profileId: string };
    try {
      const result = await classifyShadowbanRisk(profileId);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.status(500).send({ error: msg });
    }
  });

  // Cross-engagement check — verify whether a target handle is in this portfolio
  server.get('/check-engagement', async (req, reply) => {
    const { acting_profile_id, target_handle } = req.query as {
      acting_profile_id?: string;
      target_handle?: string;
    };
    if (!acting_profile_id || !target_handle) {
      return reply.status(400).send({ error: 'acting_profile_id and target_handle required' });
    }
    const { checkCrossEngagement } = await import('../services/graphPolicy');
    return checkCrossEngagement(acting_profile_id, target_handle);
  });

  // Portfolio-wide shadowban risk summary
  server.get('/portfolio-risk', async () => {
    return classifyPortfolioRisk();
  });

  // Trust Framework §3 — TrustScore endpoints
  server.get('/trust-score/:profileId', async (req, reply) => {
    const { profileId } = req.params as { profileId: string };
    const { fresh } = req.query as { fresh?: string };
    try {
      if (fresh === 'true') {
        const result = await computeTrustScore(profileId);
        await persistTrustScore(result);
        return result;
      }
      const latest = await getLatestTrustScore(profileId);
      if (latest) return latest;
      // No cached score yet — compute and persist
      const result = await computeTrustScore(profileId);
      await persistTrustScore(result);
      return result;
    } catch (err) {
      return reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.get('/trust-score/:profileId/history', async (req) => {
    const { profileId } = req.params as { profileId: string };
    const { days } = req.query as { days?: string };
    return getTrustScoreHistory(profileId, days ? parseInt(days, 10) : 30);
  });

  server.post('/trust-score/recompute', async () => {
    return recomputePortfolioTrust();
  });

  // Trust Framework §5 — backfill persona contracts for existing profiles
  // that were created before contracts were a thing. Skips any profile that
  // already has a non-empty contract.
  server.post('/persona-contract/backfill', async () => {
    const profiles = await listProfiles();
    const existingArchetypes = profiles
      .map((p) => p.persona_contract?.archetype)
      .filter((a): a is NonNullable<typeof a> => !!a);

    let backfilled = 0;
    for (const p of profiles) {
      if (p.persona_contract?.archetype) continue; // already has contract
      const archetype = selectArchetypeForPortfolio(p.platform, existingArchetypes);
      existingArchetypes.push(archetype); // include in subsequent selection
      const contract = generatePersonaContract({
        archetype,
        geoCountry: p.geo_country,
        platform: p.platform,
      });
      await pool.query(`UPDATE profiles SET persona_contract = $1 WHERE id = $2`, [
        JSON.stringify(contract),
        p.id,
      ]);
      backfilled++;
    }
    return { backfilled, total: profiles.length };
  });

  // Read a profile's contract (read-only — contract is immutable)
  server.get('/persona-contract/:profileId', async (req, reply) => {
    const { profileId } = req.params as { profileId: string };
    const profile = await getProfile(profileId);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });
    if (!profile.persona_contract?.archetype) {
      return reply.status(404).send({ error: 'No contract assigned. Run /admin/persona-contract/backfill.' });
    }
    return profile.persona_contract;
  });

  // Trust Framework §4 — Lifecycle endpoints
  server.get('/lifecycle/:profileId', async (req, reply) => {
    const { profileId } = req.params as { profileId: string };
    const { rows } = await pool.query<{ lifecycle_phase: string; phase_entered_at: string }>(
      `SELECT lifecycle_phase, phase_entered_at FROM profiles WHERE id = $1`,
      [profileId]
    );
    if (rows.length === 0) return reply.status(404).send({ error: 'Profile not found' });
    const phase = rows[0]!.lifecycle_phase as 'seed' | 'born' | 'warming' | 'establishing' | 'active' | 'mature' | 'steward';
    const gate = getPhaseGate(phase);
    return {
      phase,
      next_phase: gate.next,
      phase_entered_at: rows[0]!.phase_entered_at,
      capabilities: gate.capabilities,
    };
  });

  server.post('/lifecycle/:profileId/try-promote', async (req) => {
    const { profileId } = req.params as { profileId: string };
    return tryPromoteProfile(profileId);
  });

  server.post('/lifecycle/promote-all', async () => {
    return tryPromoteAllProfiles();
  });

  server.post('/lifecycle/:profileId/demote', async (req, reply) => {
    const { profileId } = req.params as { profileId: string };
    const { to_phase, reason } = req.body as { to_phase: string; reason: string };
    if (!to_phase || !reason) return reply.status(400).send({ error: 'to_phase and reason required' });
    await demoteProfile(profileId, to_phase as 'seed' | 'born' | 'warming' | 'establishing' | 'active' | 'mature' | 'steward', reason);
    return { ok: true };
  });

  server.get('/lifecycle/:profileId/history', async (req) => {
    const { profileId } = req.params as { profileId: string };
    return getPhaseHistory(profileId);
  });

  // Trust Framework §7 — Incident playbook endpoints
  server.post('/incident/:profileId', async (req, reply) => {
    const { profileId } = req.params as { profileId: string };
    const { signal, detail } = req.body as { signal: IncidentSignal; detail?: string };
    if (!signal) return reply.status(400).send({ error: 'signal required' });
    try {
      const inc = await recordIncident(profileId, signal, detail);
      return inc;
    } catch (err) {
      return reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.get('/incident/:profileId', async (req) => {
    const { profileId } = req.params as { profileId: string };
    return listIncidents(profileId);
  });

  server.get('/incident/:profileId/pause', async (req) => {
    const { profileId } = req.params as { profileId: string };
    return isProfilePaused(profileId);
  });

  server.post('/incident/auto-detect', async () => {
    return autoDetectAllProfiles();
  });

  // TOTP 2FA — setup, verify, disable
  server.get('/totp/status', async () => ({ enabled: isTotpEnabled() }));

  server.post('/totp/setup', async (_req, reply) => {
    try {
      const result = await setupTotp();
      return result;
    } catch (err) {
      return reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.post('/totp/verify-setup', async (req, reply) => {
    const { token } = req.body as { token?: string };
    if (!token) return reply.status(400).send({ error: 'token required' });
    const ok = await verifyAndEnableTotp(token);
    if (!ok) return reply.status(400).send({ error: 'Invalid token — check your authenticator app and try again' });
    return { ok: true, message: 'TOTP 2FA enabled' };
  });

  server.post('/totp/verify', async (req, reply) => {
    const { token } = req.body as { token?: string };
    if (!token) return reply.status(400).send({ error: 'token required' });
    const ok = await verifyTotpToken(token);
    if (!ok) return reply.status(401).send({ error: 'Invalid or expired token' });
    return { ok: true };
  });

  server.delete('/totp/disable', async () => {
    disableTotp();
    return { ok: true, message: 'TOTP 2FA disabled' };
  });

  // Trust Framework §10.2 — audit log query
  server.get('/audit', async (req) => {
    const q = req.query as {
      resource_type?: 'profile' | 'post' | 'proxy' | 'credential' | 'system';
      resource_id?: string;
      action?: AuditAction;
      actor?: string;
      since?: string;
      until?: string;
      limit?: string;
    };
    return queryAudit({
      resource_type: q.resource_type,
      resource_id: q.resource_id,
      action: q.action,
      actor: q.actor,
      since: q.since,
      until: q.until,
      limit: q.limit ? parseInt(q.limit, 10) : 100,
    });
  });
}
