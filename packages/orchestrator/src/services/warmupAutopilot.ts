import * as cron from 'node-cron';
import { pool } from '../db/client';
import { warmupQueue } from '../queue/queues';
import { listProfiles } from '../db/queries/profiles';
import type { Profile } from '@ghoststack/shared';

// ── Autonomous Warmup Autopilot ──────────────────────────────────────────────
// The differentiator no competitor ships: set up N accounts, walk away, and the
// system drips human-like warmup sessions to each warming profile on its own —
// respecting quiet hours, spacing sessions, and ramping per phase — until each
// account is warm enough to post. Multilogin/GoLogin make you drive by hand.
//
// Gated by env: WARMUP_AUTOPILOT=true (off by default — opt-in).
//
// Decision per profile, evaluated every tick:
//   - is the profile warming?            (phase in day1..day8_14, status active/warming)
//   - is it OUTSIDE the profile's quiet hours right now?
//   - has it had fewer than MAX_SESSIONS_PER_DAY warmups today?
//   - has enough time passed since the last warmup? (MIN_GAP_HOURS)
//   - probabilistic gate so sessions land at varied, human times (not every tick)

const TICK_CRON = '*/15 * * * *';     // evaluate every 15 minutes
const MIN_GAP_HOURS = 4;              // at least 4h between a profile's warmups
const MAX_SESSIONS_PER_DAY = 2;       // 1-2 sessions/day per warming profile
const FIRE_PROBABILITY = 0.35;        // per-tick chance to fire when otherwise eligible
const WARMING_PHASES = ['day1', 'day2_3', 'day4_7', 'day8_14'];

let _started = false;

export function isAutopilotEnabled(): boolean {
  return process.env['WARMUP_AUTOPILOT'] === 'true';
}

// Local hour in the profile's timezone (for quiet-hours check).
function hourInTz(tz: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).formatToParts(new Date());
    return parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10) % 24;
  } catch {
    return new Date().getUTCHours();
  }
}

// Warmups already started for this profile in the last 24h (from job_events).
async function warmupsToday(profileId: string): Promise<{ count: number; lastAt: Date | null }> {
  const { rows } = await pool.query<{ n: string; last_at: string | null }>(
    `SELECT COUNT(*)::text AS n, MAX(created_at) AS last_at
     FROM job_events
     WHERE profile_id = $1 AND job_type = 'warmup' AND status = 'started'
       AND created_at > NOW() - INTERVAL '24 hours'`,
    [profileId]
  );
  const r = rows[0];
  return { count: parseInt(r?.n ?? '0', 10), lastAt: r?.last_at ? new Date(r.last_at) : null };
}

async function isPausedOrIncident(profileId: string): Promise<boolean> {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM profile_pauses
     WHERE profile_id = $1 AND expires_at > NOW()`,
    [profileId]
  );
  return parseInt(rows[0]?.n ?? '0', 10) > 0;
}

async function evaluateProfile(profile: Profile): Promise<{ fired: boolean; reason: string }> {
  // Phase gate
  if (!WARMING_PHASES.includes(profile.warmup_phase)) return { fired: false, reason: 'not-warming' };
  if (profile.status !== 'active' && profile.status !== 'warming') return { fired: false, reason: `status=${profile.status}` };

  // Skip profiles with no proxy — the geo-leak guard would refuse the launch
  // anyway, and we never want the autopilot to silently expose the real IP.
  if (!profile.proxy_id && process.env['USE_TOR'] !== 'true') {
    return { fired: false, reason: 'no-proxy' };
  }

  // Pause / incident gate
  if (await isPausedOrIncident(profile.id)) return { fired: false, reason: 'paused' };

  // Quiet hours gate
  const tz = profile.fingerprint?.timezone ?? 'UTC';
  const localHour = hourInTz(tz);
  const quiet = profile.personality?.quiet_hours ?? [];
  if (quiet.includes(localHour)) return { fired: false, reason: `quiet-hour ${localHour}` };

  // Daily cap + spacing gate
  const { count, lastAt } = await warmupsToday(profile.id);
  if (count >= MAX_SESSIONS_PER_DAY) return { fired: false, reason: `daily-cap ${count}` };
  if (lastAt && (Date.now() - lastAt.getTime()) < MIN_GAP_HOURS * 3600 * 1000) {
    return { fired: false, reason: 'too-soon' };
  }

  // Probabilistic fire so sessions land at human-varied times, not on the tick.
  if (Math.random() > FIRE_PROBABILITY) return { fired: false, reason: 'dice' };

  // Already queued?
  const jobId = `warmup-auto:${profile.id}`;
  const existing = await warmupQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState().catch(() => 'unknown');
    if (state !== 'failed' && state !== 'completed') return { fired: false, reason: 'already-queued' };
    await existing.remove().catch(() => {});
  }

  // Randomized session length: earlier phases shorter, later phases longer.
  const phaseBase: Record<string, [number, number]> = {
    day1: [6, 12], day2_3: [8, 16], day4_7: [10, 22], day8_14: [12, 28],
  };
  const [lo, hi] = phaseBase[profile.warmup_phase] ?? [8, 18];
  const durationMinutes = Math.round(lo + Math.random() * (hi - lo));

  await warmupQueue.add(
    'warmup',
    { profile_id: profile.id, durationMinutes },
    {
      jobId: `${jobId}:${Date.now()}`,
      attempts: 1,
      removeOnComplete: { count: 200 },
      removeOnFail: { count: 100 },
    }
  );
  return { fired: true, reason: `queued ${durationMinutes}m` };
}

export function startWarmupAutopilot(): void {
  if (_started) return;
  _started = true;

  if (!isAutopilotEnabled()) {
    console.log('[autopilot] Warmup autopilot is OFF (set WARMUP_AUTOPILOT=true to enable).');
    return;
  }

  cron.schedule(TICK_CRON, async () => {
    try {
      const profiles = await listProfiles();
      let fired = 0;
      const skips: Record<string, number> = {};
      for (const p of profiles) {
        const { fired: didFire, reason } = await evaluateProfile(p);
        if (didFire) {
          fired++;
          console.log(`[autopilot] Queued warmup for ${p.name} (${p.id.slice(0, 8)}) — ${reason}`);
        } else {
          skips[reason] = (skips[reason] ?? 0) + 1;
        }
      }
      if (fired > 0) {
        console.log(`[autopilot] Tick: fired ${fired} warmup(s). Skips:`, skips);
      }
    } catch (err) {
      console.error('[autopilot] Tick error:', err);
    }
  });

  console.log(`[autopilot] Warmup autopilot ON — evaluating every 15 min (max ${MAX_SESSIONS_PER_DAY}/day per profile, ${MIN_GAP_HOURS}h gap).`);
}
