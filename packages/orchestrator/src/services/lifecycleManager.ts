import { pool } from '../db/client';
import type { LifecyclePhase } from '@ghoststack/shared';
import { computeTrustScore } from './trustScore';
import { recordAudit } from './auditLog';

// Trust Framework §4 — 7-phase lifecycle.
// Promotion: requires meeting ALL gates of the next phase. Idempotent: running
// daily moves each profile forward as soon as it qualifies.
// Demotion: any incident drops a profile back to "probation-equivalent" — but
// we model that in TrustScore. Phase itself only moves forward except on
// explicit operator action.

const PHASE_ORDER: LifecyclePhase[] = ['seed', 'born', 'warming', 'establishing', 'active', 'mature', 'steward'];

export interface PhaseGate {
  phase: LifecyclePhase;
  next: LifecyclePhase | null;
  // Capabilities this phase grants
  capabilities: {
    login_allowed: boolean;
    browse_allowed: boolean;
    story_post_allowed: boolean;
    feed_post_allowed: boolean;
    reel_post_allowed: boolean;
    dm_allowed: boolean;
    follow_allowed: boolean;
    paid_promo_allowed: boolean;
  };
}

const PHASE_GATES: Record<LifecyclePhase, PhaseGate> = {
  seed: {
    phase: 'seed',
    next: 'born',
    capabilities: {
      login_allowed: false, browse_allowed: false, story_post_allowed: false,
      feed_post_allowed: false, reel_post_allowed: false, dm_allowed: false,
      follow_allowed: false, paid_promo_allowed: false,
    },
  },
  born: {
    phase: 'born',
    next: 'warming',
    capabilities: {
      login_allowed: true, browse_allowed: true, story_post_allowed: false,
      feed_post_allowed: false, reel_post_allowed: false, dm_allowed: false,
      follow_allowed: false, paid_promo_allowed: false,
    },
  },
  warming: {
    phase: 'warming',
    next: 'establishing',
    capabilities: {
      login_allowed: true, browse_allowed: true, story_post_allowed: false,
      feed_post_allowed: false, reel_post_allowed: false, dm_allowed: false,
      follow_allowed: true, paid_promo_allowed: false,
    },
  },
  establishing: {
    phase: 'establishing',
    next: 'active',
    capabilities: {
      login_allowed: true, browse_allowed: true, story_post_allowed: true,
      feed_post_allowed: true, reel_post_allowed: false, dm_allowed: false,
      follow_allowed: true, paid_promo_allowed: false,
    },
  },
  active: {
    phase: 'active',
    next: 'mature',
    capabilities: {
      login_allowed: true, browse_allowed: true, story_post_allowed: true,
      feed_post_allowed: true, reel_post_allowed: true, dm_allowed: true,
      follow_allowed: true, paid_promo_allowed: false,
    },
  },
  mature: {
    phase: 'mature',
    next: 'steward',
    capabilities: {
      login_allowed: true, browse_allowed: true, story_post_allowed: true,
      feed_post_allowed: true, reel_post_allowed: true, dm_allowed: true,
      follow_allowed: true, paid_promo_allowed: true,
    },
  },
  steward: {
    phase: 'steward',
    next: null,
    capabilities: {
      login_allowed: true, browse_allowed: true, story_post_allowed: true,
      feed_post_allowed: true, reel_post_allowed: true, dm_allowed: true,
      follow_allowed: true, paid_promo_allowed: true,
    },
  },
};

export function getPhaseGate(phase: LifecyclePhase): PhaseGate {
  return PHASE_GATES[phase];
}

interface PromotionCheck {
  qualifies: boolean;
  blockers: string[];
}

// Check whether a profile meets the gate criteria to promote to the next phase
async function checkPromotionEligibility(profileId: string, currentPhase: LifecyclePhase): Promise<PromotionCheck> {
  const blockers: string[] = [];

  // Pull profile + recent activity in one batch
  const { rows: profRows } = await pool.query<{
    created_at: string;
    phase_entered_at: string;
    account_age_days: number;
    status: string;
  }>(
    `SELECT created_at, phase_entered_at, account_age_days, status FROM profiles WHERE id = $1`,
    [profileId]
  );
  if (profRows.length === 0) return { qualifies: false, blockers: ['profile_not_found'] };
  const profile = profRows[0]!;

  // Don't promote banned/quarantined/paused profiles
  if (profile.status !== 'warming' && profile.status !== 'active') {
    return { qualifies: false, blockers: [`status_${profile.status}_blocks_promotion`] };
  }

  const ageDays = Math.floor((Date.now() - new Date(profile.created_at).getTime()) / (24 * 60 * 60 * 1000));
  const phaseDays = Math.floor((Date.now() - new Date(profile.phase_entered_at).getTime()) / (24 * 60 * 60 * 1000));

  // Gate criteria per phase (from Trust Framework §4)
  switch (currentPhase) {
    case 'seed':
      // → Born: 1 day elapsed, fingerprint locked (always true in our system),
      // proxy assigned. We just check elapsed time.
      if (phaseDays < 1) blockers.push(`min_1d_in_phase (current: ${phaseDays}d)`);
      break;

    case 'born':
      // → Warming: 3 clean logins, no challenges
      if (phaseDays < 3) blockers.push(`min_3d_in_phase (current: ${phaseDays}d)`);
      // Check recent challenges
      const { rows: challenges } = await pool.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM job_events
         WHERE profile_id = $1 AND status IN ('failed','challenge')
           AND created_at > $2`,
        [profileId, profile.phase_entered_at]
      );
      if (parseInt(challenges[0]?.n ?? '0', 10) > 0) {
        blockers.push('challenges_in_phase');
      }
      // Need at least 1 successful login event
      const { rows: logins } = await pool.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM job_events
         WHERE profile_id = $1 AND job_type = 'launch' AND status = 'completed'
           AND created_at > $2`,
        [profileId, profile.phase_entered_at]
      );
      if (parseInt(logins[0]?.n ?? '0', 10) < 1) {
        blockers.push('need_at_least_1_successful_login');
      }
      break;

    case 'warming':
      // → Establishing: 14 clean days
      if (phaseDays < 14) blockers.push(`min_14d_in_phase (current: ${phaseDays}d)`);
      // Trust score must be ≥ probation (>20)
      const warmTrust = await computeTrustScore(profileId);
      if (warmTrust.score < 30) blockers.push(`trust_score_${warmTrust.score}_below_30`);
      break;

    case 'establishing':
      // → Active: 30d in phase + engagement_rate must exist
      if (phaseDays < 30) blockers.push(`min_30d_in_phase (current: ${phaseDays}d)`);
      const { rows: hasEng } = await pool.query<{ er: string | null }>(
        `SELECT engagement_rate::text AS er FROM health_metrics
         WHERE profile_id = $1 AND engagement_rate IS NOT NULL
         ORDER BY timestamp DESC LIMIT 1`,
        [profileId]
      );
      if (!hasEng[0]?.er) blockers.push('no_engagement_baseline');
      const estTrust = await computeTrustScore(profileId);
      if (estTrust.score < 50) blockers.push(`trust_score_${estTrust.score}_below_50`);
      break;

    case 'active':
      // → Mature: 60d + TrustScore ≥ 70 sustained 14d
      if (phaseDays < 60) blockers.push(`min_60d_in_phase (current: ${phaseDays}d)`);
      const { rows: trust14 } = await pool.query<{ score: string }>(
        `SELECT score::text FROM trust_scores
         WHERE profile_id = $1 AND computed_at > NOW() - INTERVAL '14 days'`,
        [profileId]
      );
      const allHigh = trust14.length >= 10 && trust14.every((r) => parseFloat(r.score) >= 70);
      if (!allHigh) blockers.push('trust_score_not_consistently_above_70_for_14d');
      break;

    case 'mature':
      // → Steward: 180d in phase + TrustScore ≥ 80 sustained 30d
      if (phaseDays < 180) blockers.push(`min_180d_in_phase (current: ${phaseDays}d)`);
      const { rows: trust30 } = await pool.query<{ score: string }>(
        `SELECT score::text FROM trust_scores
         WHERE profile_id = $1 AND computed_at > NOW() - INTERVAL '30 days'`,
        [profileId]
      );
      const allElite = trust30.length >= 25 && trust30.every((r) => parseFloat(r.score) >= 80);
      if (!allElite) blockers.push('trust_score_not_consistently_above_80_for_30d');
      break;

    case 'steward':
      // terminal — never promotes
      blockers.push('terminal_phase');
      break;
  }

  // Silence unused-var lint for ageDays (used in some branches as context only)
  void ageDays;

  return { qualifies: blockers.length === 0, blockers };
}

export async function tryPromoteProfile(profileId: string): Promise<{
  promoted: boolean;
  from?: LifecyclePhase;
  to?: LifecyclePhase;
  blockers?: string[];
}> {
  const { rows } = await pool.query<{ lifecycle_phase: LifecyclePhase }>(
    `SELECT lifecycle_phase FROM profiles WHERE id = $1`,
    [profileId]
  );
  if (rows.length === 0) return { promoted: false, blockers: ['profile_not_found'] };
  const current = rows[0]!.lifecycle_phase;
  const gate = PHASE_GATES[current];
  if (!gate.next) return { promoted: false, from: current, blockers: ['terminal_phase'] };

  const check = await checkPromotionEligibility(profileId, current);
  if (!check.qualifies) {
    return { promoted: false, from: current, to: gate.next, blockers: check.blockers };
  }

  // Promote in a transaction with audit log
  const trustNow = await computeTrustScore(profileId).catch(() => null);
  await pool.query('BEGIN');
  try {
    await pool.query(
      `UPDATE profiles SET lifecycle_phase = $1, phase_entered_at = NOW() WHERE id = $2`,
      [gate.next, profileId]
    );
    await pool.query(
      `INSERT INTO phase_transitions (profile_id, from_phase, to_phase, direction, reason, trust_score)
       VALUES ($1, $2, $3, 'promote', $4, $5)`,
      [profileId, current, gate.next, 'gate_criteria_met', trustNow?.score ?? null]
    );
    await pool.query('COMMIT');
  } catch (err) {
    await pool.query('ROLLBACK');
    throw err;
  }

  await recordAudit({
    action: 'phase_promoted',
    resource_type: 'profile',
    resource_id: profileId,
    before_state: { phase: current },
    after_state: { phase: gate.next, trust_score: trustNow?.score },
    reason: 'gate_criteria_met',
  });

  return { promoted: true, from: current, to: gate.next };
}

// Demote a profile (called by incident playbook engine — Trust Framework §7)
export async function demoteProfile(
  profileId: string,
  to: LifecyclePhase,
  reason: string
): Promise<void> {
  const { rows } = await pool.query<{ lifecycle_phase: LifecyclePhase }>(
    `SELECT lifecycle_phase FROM profiles WHERE id = $1`,
    [profileId]
  );
  if (rows.length === 0) return;
  const from = rows[0]!.lifecycle_phase;
  if (PHASE_ORDER.indexOf(to) >= PHASE_ORDER.indexOf(from)) return; // not a demotion

  await pool.query('BEGIN');
  try {
    await pool.query(
      `UPDATE profiles SET lifecycle_phase = $1, phase_entered_at = NOW() WHERE id = $2`,
      [to, profileId]
    );
    await pool.query(
      `INSERT INTO phase_transitions (profile_id, from_phase, to_phase, direction, reason)
       VALUES ($1, $2, $3, 'demote', $4)`,
      [profileId, from, to, reason]
    );
    await pool.query('COMMIT');
  } catch (err) {
    await pool.query('ROLLBACK');
    throw err;
  }

  await recordAudit({
    action: 'phase_demoted',
    resource_type: 'profile',
    resource_id: profileId,
    before_state: { phase: from },
    after_state: { phase: to },
    reason,
  });
}

// Capability gate — call before any action
export async function checkPhaseCapability(
  profileId: string,
  capability: keyof PhaseGate['capabilities']
): Promise<{ allowed: boolean; phase: LifecyclePhase; reason?: string }> {
  const { rows } = await pool.query<{ lifecycle_phase: LifecyclePhase }>(
    `SELECT lifecycle_phase FROM profiles WHERE id = $1`,
    [profileId]
  );
  if (rows.length === 0) return { allowed: false, phase: 'seed', reason: 'profile_not_found' };
  const phase = rows[0]!.lifecycle_phase;
  const gate = PHASE_GATES[phase];
  const allowed = gate.capabilities[capability];
  return {
    allowed,
    phase,
    reason: allowed ? undefined : `Phase "${phase}" does not allow "${capability}". Promote to a higher phase first.`,
  };
}

// Nightly job: try to promote every profile that qualifies
export async function tryPromoteAllProfiles(): Promise<{
  evaluated: number;
  promoted: number;
  transitions: Array<{ profile_id: string; from: LifecyclePhase; to: LifecyclePhase }>;
}> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM profiles WHERE deleted_at IS NULL AND lifecycle_phase != 'steward'`
  );
  const transitions: Array<{ profile_id: string; from: LifecyclePhase; to: LifecyclePhase }> = [];
  for (const p of rows) {
    const result = await tryPromoteProfile(p.id);
    if (result.promoted && result.from && result.to) {
      transitions.push({ profile_id: p.id, from: result.from, to: result.to });
    }
  }
  return { evaluated: rows.length, promoted: transitions.length, transitions };
}

// Get the history of phase transitions for a profile
export async function getPhaseHistory(profileId: string): Promise<Array<{
  from_phase: LifecyclePhase;
  to_phase: LifecyclePhase;
  direction: 'promote' | 'demote';
  reason: string;
  trust_score: number | null;
  triggered_at: string;
}>> {
  const { rows } = await pool.query<{
    from_phase: LifecyclePhase;
    to_phase: LifecyclePhase;
    direction: 'promote' | 'demote';
    reason: string;
    trust_score: string | null;
    triggered_at: string;
  }>(
    `SELECT from_phase, to_phase, direction, reason, trust_score::text, triggered_at
     FROM phase_transitions WHERE profile_id = $1 ORDER BY triggered_at DESC`,
    [profileId]
  );
  return rows.map((r) => ({
    from_phase: r.from_phase,
    to_phase: r.to_phase,
    direction: r.direction,
    reason: r.reason,
    trust_score: r.trust_score ? parseFloat(r.trust_score) : null,
    triggered_at: r.triggered_at,
  }));
}
