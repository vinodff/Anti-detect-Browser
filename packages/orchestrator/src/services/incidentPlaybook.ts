import { pool } from '../db/client';
import { demoteProfile } from './lifecycleManager';
import { recordAudit } from './auditLog';
import type { LifecyclePhase } from '@ghoststack/shared';

// Trust Framework §7 — Incident Playbook Engine
// When a platform pushback signal is detected, fire a graduated automatic
// response. Severity → response mapping is fixed; operator can review but
// cannot override the immediate response (the cost of waiting is too high).

export type IncidentSignal =
  | 'captcha'           // platform served a captcha (and we solved it)
  | 'challenge'         // login challenge / verify email
  | 'post_removed'      // platform removed a post for policy
  | 'shadowban'         // shadowban probe failed
  | 'reach_drop'        // engagement dropped >60% vs baseline
  | 'bot_wall'          // "Confirm you're not a bot" page
  | 'suspended';        // account suspended (terminal)

export type IncidentSeverity = 'low' | 'medium' | 'high' | 'critical' | 'terminal';

// Map signal → severity
const SEVERITY: Record<IncidentSignal, IncidentSeverity> = {
  captcha: 'low',
  challenge: 'medium',
  post_removed: 'high',
  shadowban: 'high',
  reach_drop: 'high',
  bot_wall: 'critical',
  suspended: 'terminal',
};

// Playbook response per signal — what we do automatically
interface PlaybookResponse {
  pause_hours: number;
  budget_reduction_pct: number;     // % cut to daily action budget after pause
  demote_to: LifecyclePhase | null;
  set_status: 'paused' | 'quarantined' | 'banned' | null;
  notes: string;
}

const PLAYBOOKS: Record<IncidentSignal, PlaybookResponse> = {
  captcha: {
    pause_hours: 0,
    budget_reduction_pct: 30,
    demote_to: null,
    set_status: null,
    notes: 'Reduce daily action budget by 30% for 7 days. Continue monitoring.',
  },
  challenge: {
    pause_hours: 24,
    budget_reduction_pct: 50,
    demote_to: null,
    set_status: 'paused',
    notes: 'Pause 24h. Run fingerprint probe. If probe fails, demote to warming.',
  },
  post_removed: {
    pause_hours: 48,
    budget_reduction_pct: 60,
    demote_to: 'establishing',
    set_status: 'paused',
    notes: 'Pause 48h. Audit recent content. Demote to establishing for caution.',
  },
  shadowban: {
    pause_hours: 72,
    budget_reduction_pct: 80,
    demote_to: null,
    set_status: 'quarantined',
    notes: 'Pause posting 72h. Continue browse/warmup activity only.',
  },
  reach_drop: {
    pause_hours: 24,
    budget_reduction_pct: 40,
    demote_to: null,
    set_status: null,
    notes: 'Pause new posts 24h. Run full probe suite. Audit recent content.',
  },
  bot_wall: {
    pause_hours: 168, // 7d
    budget_reduction_pct: 90,
    demote_to: 'warming',
    set_status: 'paused',
    notes: 'Pause 7d. Rotate cookies. Re-warm via Google search. Phantom Protocol activated.',
  },
  suspended: {
    pause_hours: 999999, // effectively permanent
    budget_reduction_pct: 100,
    demote_to: null,                 // demotion meaningless if banned
    set_status: 'banned',
    notes: 'Account is gone. Do NOT attempt recovery from same IP/fingerprint. Portfolio review required.',
  },
};

export interface RecordedIncident {
  id: string;
  profile_id: string;
  signal: IncidentSignal;
  severity: IncidentSeverity;
  response_taken: string;
  detected_at: string;
  resolved_at?: string;
}

export async function recordIncident(
  profileId: string,
  signal: IncidentSignal,
  detail?: string
): Promise<RecordedIncident> {
  const severity = SEVERITY[signal];
  const playbook = PLAYBOOKS[signal];

  // Run all playbook actions in a transaction
  await pool.query('BEGIN');
  try {
    // 1. Pause the profile if hours > 0
    if (playbook.pause_hours > 0) {
      const expiresAt = new Date(Date.now() + playbook.pause_hours * 3600 * 1000);
      await pool.query(
        `INSERT INTO profile_pauses (profile_id, expires_at, reason)
         VALUES ($1, $2, $3)`,
        [profileId, expiresAt, `${signal}: ${playbook.notes}`]
      );
    }

    // 2. Update status if dictated
    if (playbook.set_status) {
      await pool.query(`UPDATE profiles SET status = $1 WHERE id = $2`, [
        playbook.set_status,
        profileId,
      ]);
    }

    // 3. Record the incident
    const { rows } = await pool.query<RecordedIncident>(
      `INSERT INTO incidents (profile_id, signal, severity, detail, response_taken)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, profile_id, signal, severity, response_taken, detected_at`,
      [profileId, signal, severity, detail ?? null, playbook.notes]
    );

    // 4. Record audit INSIDE the transaction. If the audit write fails, the
    //    incident insert rolls back too — we never have an incident with no
    //    forensic record. (Previously the audit was after COMMIT; failure
    //    silently produced an incident with no audit trail.)
    await pool.query(
      `INSERT INTO audit_log
       (actor, action, resource_type, resource_id, reason, after_state, result)
       VALUES ('system', 'incident_recorded', 'profile', $1, $2, $3, $4)`,
      [
        profileId,
        detail ?? playbook.notes,
        JSON.stringify({
          signal, severity,
          pause_hours: playbook.pause_hours,
          new_status: playbook.set_status,
          demote_to: playbook.demote_to,
        }),
        severity === 'terminal' ? 'failed' : 'success',
      ]
    );

    await pool.query('COMMIT');

    // 5. Demote (uses its own transaction). Do NOT swallow errors —
    //    a silent demote failure leaves the profile with phase-level
    //    capabilities despite a critical signal. Log and propagate.
    if (playbook.demote_to) {
      try {
        await demoteProfile(profileId, playbook.demote_to, `incident_response_${signal}`);
      } catch (err) {
        console.error(`[incident] Demote failed for ${profileId} → ${playbook.demote_to}:`, err);
        // Surface it: the post-incident audit log shows the incident was
        // recorded but the response (demote) failed. Don't throw — the
        // incident itself was recorded successfully.
        await recordAudit({
          action: 'incident_recorded',
          resource_type: 'profile',
          resource_id: profileId,
          reason: `Demote to ${playbook.demote_to} FAILED: ${err instanceof Error ? err.message : String(err)}`,
          result: 'failed',
        });
      }
    }

    // 6. Three-strike rule: if 3+ medium+ incidents in 30 days, force demote to warming
    if (severity === 'medium' || severity === 'high' || severity === 'critical') {
      const { rows: strikes } = await pool.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM incidents
         WHERE profile_id = $1 AND severity IN ('medium','high','critical')
           AND detected_at > NOW() - INTERVAL '30 days'`,
        [profileId]
      );
      if (parseInt(strikes[0]?.n ?? '0', 10) >= 3) {
        try {
          await demoteProfile(profileId, 'warming', '3_strike_rule_30d');
        } catch (err) {
          console.error(`[incident] 3-strike demote failed for ${profileId}:`, err);
        }
      }
    }

    return rows[0]!;
  } catch (err) {
    await pool.query('ROLLBACK');
    throw err;
  }
}

// Check whether a profile is currently paused — call before any action
export async function isProfilePaused(profileId: string): Promise<{
  paused: boolean;
  expires_at?: string;
  reason?: string;
}> {
  const { rows } = await pool.query<{ expires_at: string; reason: string }>(
    `SELECT expires_at, reason FROM profile_pauses
     WHERE profile_id = $1 AND released_at IS NULL AND expires_at > NOW()
     ORDER BY expires_at DESC LIMIT 1`,
    [profileId]
  );
  if (rows.length === 0) return { paused: false };
  return { paused: true, expires_at: rows[0]!.expires_at, reason: rows[0]!.reason };
}

// Release expired pauses (run on a poller — once a minute is fine)
export async function releaseExpiredPauses(): Promise<number> {
  const { rows } = await pool.query<{ id: string; profile_id: string }>(
    `UPDATE profile_pauses
     SET released_at = NOW()
     WHERE released_at IS NULL AND expires_at <= NOW()
     RETURNING id, profile_id`
  );
  // Also un-pause profile status if no other active pause exists
  for (const row of rows) {
    const { rows: stillPaused } = await pool.query<{ id: string }>(
      `SELECT id FROM profile_pauses
       WHERE profile_id = $1 AND released_at IS NULL AND expires_at > NOW() LIMIT 1`,
      [row.profile_id]
    );
    if (stillPaused.length === 0) {
      // Restore status based on lifecycle phase instead of hardcoding 'warming'
      const { rows: prof } = await pool.query<{ lifecycle_phase: string }>(
        `SELECT lifecycle_phase FROM profiles WHERE id = $1`,
        [row.profile_id]
      );
      const phase = prof[0]?.lifecycle_phase ?? 'warming';
      const restoreStatus = (['seed', 'born', 'warming'] as string[]).includes(phase) ? 'warming' : 'active';
      await pool.query(
        `UPDATE profiles SET status = $1 WHERE id = $2 AND status = 'paused'`,
        [restoreStatus, row.profile_id]
      );
    }
  }
  return rows.length;
}

export async function listIncidents(
  profileId: string,
  limit = 20
): Promise<RecordedIncident[]> {
  const { rows } = await pool.query<RecordedIncident & { detail: string | null }>(
    `SELECT id, profile_id, signal, severity, detail, response_taken, detected_at, resolved_at
     FROM incidents WHERE profile_id = $1 ORDER BY detected_at DESC LIMIT $2`,
    [profileId, limit]
  );
  return rows;
}

// Auto-detect signals by examining current state. Called from the nightly
// trust-recompute job — turns "the system noticed something bad" into
// "the playbook ran automatically".
export async function autoDetectIncidents(profileId: string): Promise<RecordedIncident[]> {
  const fired: RecordedIncident[] = [];

  // Pull latest health snapshot
  const { rows: hr } = await pool.query<{
    captcha_count_7d: number;
    checkpoint_count_7d: number;
    hashtag_visible: boolean | null;
    reach_score: number | null;
    engagement_rate: number | null;
    status: string;
  }>(
    `SELECT captcha_count_7d, checkpoint_count_7d, hashtag_visible, reach_score, engagement_rate, status
     FROM health_metrics WHERE profile_id = $1 ORDER BY timestamp DESC LIMIT 1`,
    [profileId]
  );
  if (hr.length === 0) return fired;
  const latest = hr[0]!;

  // Skip if we already fired this incident in last 24h (debounce)
  const { rows: recent } = await pool.query<{ signal: string }>(
    `SELECT signal FROM incidents
     WHERE profile_id = $1 AND detected_at > NOW() - INTERVAL '24 hours'`,
    [profileId]
  );
  const recentSignals = new Set(recent.map((r) => r.signal));

  // Detection rules
  if (latest.checkpoint_count_7d > 0 && !recentSignals.has('challenge')) {
    fired.push(await recordIncident(profileId, 'challenge', `${latest.checkpoint_count_7d} challenges in 7d`));
  }
  if (latest.captcha_count_7d >= 3 && !recentSignals.has('captcha')) {
    fired.push(await recordIncident(profileId, 'captcha', `${latest.captcha_count_7d} captchas in 7d`));
  }
  if ((latest.hashtag_visible === false || latest.status === 'shadowbanned') && !recentSignals.has('shadowban')) {
    fired.push(await recordIncident(profileId, 'shadowban', 'Hashtag probe failed'));
  }

  // Reach drop: check vs 30-day median
  if (latest.reach_score != null && !recentSignals.has('reach_drop')) {
    const { rows: hist } = await pool.query<{ reach_score: string | null }>(
      `SELECT reach_score::text FROM health_metrics
       WHERE profile_id = $1 AND timestamp > NOW() - INTERVAL '30 days'
         AND timestamp < NOW() - INTERVAL '2 days'
       ORDER BY timestamp DESC LIMIT 30`,
      [profileId]
    );
    const values = hist.map((r) => parseFloat(r.reach_score ?? '0')).filter((v) => v > 0);
    if (values.length >= 5) {
      const median = values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
      if (median > 0 && latest.reach_score / median < 0.4) {
        fired.push(await recordIncident(profileId, 'reach_drop',
          `Reach ${latest.reach_score} vs 30d median ${median.toFixed(1)}`));
      }
    }
  }

  return fired;
}

export async function autoDetectAllProfiles(): Promise<{ profilesChecked: number; incidentsFired: number }> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM profiles WHERE deleted_at IS NULL AND status NOT IN ('banned')`
  );
  let total = 0;
  for (const p of rows) {
    const fired = await autoDetectIncidents(p.id).catch(() => [] as RecordedIncident[]);
    total += fired.length;
  }
  return { profilesChecked: rows.length, incidentsFired: total };
}
