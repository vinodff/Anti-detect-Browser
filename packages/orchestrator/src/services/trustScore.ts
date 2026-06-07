import { pool } from '../db/client';

// Trust Framework §3 implementation. TrustScore is computed nightly and gates
// what each profile is allowed to do today. Positive signals compound; negative
// signals demote fast. Recovery requires sustained clean behavior.

export type TrustBand = 'critical' | 'probation' | 'restricted' | 'standard' | 'trusted';

export interface TrustScoreResult {
  profile_id: string;
  score: number;                       // 0–100
  band: TrustBand;
  components: {
    account_age: number;
    clean_streak: number;
    engagement: number;
    probe_pass: number;
    originality: number;
    graph_diversity: number;
  };
  penalties: {
    captcha: number;
    challenge: number;
    shadowban: number;
    policy: number;
  };
  consecutive_clean_days: number;
  computed_at: string;
  // What this band may do today — read by action gates
  permissions: {
    can_post: boolean;
    max_posts_today: number;
    can_dm: boolean;
    can_follow: boolean;
    max_actions_today: number;
  };
}

// Maximum contribution each component can make to the final score.
// Total positive = 100; total negative can push to 0.
const WEIGHTS = {
  account_age: 15,        // 0.15 × days, capped — 100 days = 15 pts
  clean_streak: 20,       // 0.20 × clean days — 100 days = 20 pts
  engagement: 15,         // engagement z-score vs baseline
  probe_pass: 10,         // probe pass rate over last 30d
  originality: 5,         // content distinctness
  graph_diversity: 10,    // anti-clustering signal
  // Penalties (subtracted)
  captcha_per: 5,         // -5 per captcha in last 7d, capped at -15
  challenge_per: 10,      // -10 per challenge in last 7d, capped at -20
  shadowban_flag: 25,     // -25 if currently flagged
  policy_flag: 30,        // -30 if any recent policy violation
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function bandForScore(score: number): TrustBand {
  if (score <= 20) return 'critical';
  if (score <= 40) return 'probation';
  if (score <= 60) return 'restricted';
  if (score <= 80) return 'standard';
  return 'trusted';
}

function permissionsForBand(band: TrustBand): TrustScoreResult['permissions'] {
  switch (band) {
    case 'critical':
      return { can_post: false, max_posts_today: 0, can_dm: false, can_follow: false, max_actions_today: 0 };
    case 'probation':
      return { can_post: false, max_posts_today: 0, can_dm: false, can_follow: false, max_actions_today: 0 };
    case 'restricted':
      return { can_post: true, max_posts_today: 1, can_dm: false, can_follow: false, max_actions_today: 5 };
    case 'standard':
      return { can_post: true, max_posts_today: 3, can_dm: true, can_follow: true, max_actions_today: 25 };
    case 'trusted':
      return { can_post: true, max_posts_today: 5, can_dm: true, can_follow: true, max_actions_today: 50 };
  }
}

export async function computeTrustScore(profileId: string): Promise<TrustScoreResult> {
  // --- Pull all inputs in one batch ---
  const [profileRes, healthRes, probeRes, incidentRes, postsRes] = await Promise.all([
    pool.query<{
      created_at: string;
      account_age_days: number;
      status: string;
      personality: Record<string, unknown>;
    }>(`SELECT created_at, account_age_days, status, personality FROM profiles WHERE id = $1`, [profileId]),

    pool.query<{
      reach_score: number | null;
      engagement_rate: number | null;
      captcha_count_7d: number;
      checkpoint_count_7d: number;
      hashtag_visible: boolean | null;
      status: string;
      timestamp: string;
    }>(
      `SELECT reach_score, engagement_rate, captcha_count_7d, checkpoint_count_7d,
              hashtag_visible, status, timestamp
       FROM health_metrics WHERE profile_id = $1 ORDER BY timestamp DESC LIMIT 30`,
      [profileId]
    ),

    pool.query<{ probe_type: string; passed: boolean; timestamp: string }>(
      `SELECT probe_type, passed, timestamp FROM probe_results
       WHERE profile_id = $1 AND timestamp > NOW() - INTERVAL '30 days'`,
      [profileId]
    ),

    pool.query<{ status: string; created_at: string; message: string | null }>(
      `SELECT status, created_at, message FROM job_events
       WHERE profile_id = $1 AND created_at > NOW() - INTERVAL '14 days'
       ORDER BY created_at DESC`,
      [profileId]
    ),

    pool.query<{ perceptual_hash: string | null; caption: string | null; status: string }>(
      `SELECT perceptual_hash, caption, status FROM scheduled_posts
       WHERE profile_id = $1 AND status = 'posted'
         AND posted_at > NOW() - INTERVAL '30 days'`,
      [profileId]
    ),
  ]);

  if (profileRes.rows.length === 0) {
    throw new Error(`Profile not found: ${profileId}`);
  }
  const profile = profileRes.rows[0]!;
  const latestHealth = healthRes.rows[0];

  // --- Component: account age (time alone earns trust, capped at 100d) ---
  const ageDays = profile.account_age_days ?? 0;
  const ageComponent = clamp((ageDays / 100) * WEIGHTS.account_age, 0, WEIGHTS.account_age);

  // --- Component: consecutive clean days (no incidents in job_events) ---
  // Count days since the most recent challenge/policy/shadowban event
  const incidents = incidentRes.rows.filter((r) =>
    r.status === 'failed' || r.status === 'challenge' || r.status === 'blocked'
  );
  let consecutiveCleanDays = 14; // default cap = lookback window
  if (incidents.length > 0) {
    const lastIncident = new Date(incidents[0]!.created_at).getTime();
    consecutiveCleanDays = Math.floor((Date.now() - lastIncident) / (24 * 60 * 60 * 1000));
  }
  const cleanStreakComponent = clamp(
    (consecutiveCleanDays / 100) * WEIGHTS.clean_streak,
    0,
    WEIGHTS.clean_streak
  );

  // --- Component: engagement (z-score vs the profile's own 30-day baseline) ---
  let engagementComponent = 0;
  if (latestHealth?.engagement_rate != null && healthRes.rows.length >= 5) {
    const baseline = healthRes.rows
      .filter((r) => r.engagement_rate != null)
      .map((r) => r.engagement_rate!);
    const median = baseline.sort((a, b) => a - b)[Math.floor(baseline.length / 2)] ?? 0;
    if (median > 0) {
      const ratio = latestHealth.engagement_rate / median;
      // ratio=1.0 → full points, drops off at <0.4 or >2.5
      if (ratio >= 0.4 && ratio <= 2.5) {
        engagementComponent = WEIGHTS.engagement;
      } else {
        engagementComponent = WEIGHTS.engagement * 0.4;
      }
    }
  } else {
    // No baseline yet — give half credit so new accounts aren't penalized
    engagementComponent = WEIGHTS.engagement * 0.5;
  }

  // --- Component: probe pass rate (last 30d) ---
  let probeComponent = 0;
  if (probeRes.rows.length > 0) {
    const passRate = probeRes.rows.filter((r) => r.passed).length / probeRes.rows.length;
    probeComponent = passRate * WEIGHTS.probe_pass;
  } else {
    // No probes run yet — half credit, can't punish for missing data
    probeComponent = WEIGHTS.probe_pass * 0.5;
  }

  // --- Component: content originality ---
  // Penalize if any pHash appears in another portfolio profile's posts.
  let originalityComponent = WEIGHTS.originality;
  const ownHashes = postsRes.rows
    .map((r) => r.perceptual_hash)
    .filter((h): h is string => h !== null);
  if (ownHashes.length > 0) {
    const { rows: dupCheck } = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM scheduled_posts
       WHERE profile_id != $1 AND perceptual_hash = ANY($2::text[])
         AND status IN ('scheduled','queued','posting','posted')`,
      [profileId, ownHashes]
    );
    const dupes = parseInt(dupCheck[0]?.n ?? '0', 10);
    if (dupes > 0) {
      originalityComponent = WEIGHTS.originality * Math.max(0, 1 - dupes / ownHashes.length);
    }
  }

  // --- Component: graph diversity ---
  // How many other portfolio profiles share this profile's geo+os bucket?
  // Fewer overlaps = more diverse = higher score.
  const { rows: bucketRows } = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM profiles
     WHERE id != $1
       AND geo_country = (SELECT geo_country FROM profiles WHERE id = $1)
       AND os_family = (SELECT os_family FROM profiles WHERE id = $1)
       AND deleted_at IS NULL`,
    [profileId]
  );
  const bucketSiblings = parseInt(bucketRows[0]?.n ?? '0', 10);
  // 0 siblings = full points; 5+ siblings = zero
  const graphComponent = clamp(WEIGHTS.graph_diversity * (1 - bucketSiblings / 5), 0, WEIGHTS.graph_diversity);

  // --- Penalties ---
  const captchaPenalty = clamp(
    (latestHealth?.captcha_count_7d ?? 0) * WEIGHTS.captcha_per,
    0,
    WEIGHTS.captcha_per * 3
  );
  const challengePenalty = clamp(
    (latestHealth?.checkpoint_count_7d ?? 0) * WEIGHTS.challenge_per,
    0,
    WEIGHTS.challenge_per * 2
  );
  const shadowbanPenalty =
    latestHealth?.hashtag_visible === false || latestHealth?.status === 'shadowbanned'
      ? WEIGHTS.shadowban_flag
      : 0;

  // Policy violations: look for job_events with policy-related messages
  const policyHits = incidents.filter((i) =>
    (i.message ?? '').toLowerCase().match(/policy|violation|removed|terms/)
  ).length;
  const policyPenalty = policyHits > 0 ? WEIGHTS.policy_flag : 0;

  // Bonus floor: banned/quarantined profiles can't score above 20
  let raw =
    ageComponent +
    cleanStreakComponent +
    engagementComponent +
    probeComponent +
    originalityComponent +
    graphComponent -
    captchaPenalty -
    challengePenalty -
    shadowbanPenalty -
    policyPenalty;

  if (profile.status === 'banned') raw = Math.min(raw, 0);
  if (profile.status === 'quarantined') raw = Math.min(raw, 20);
  if (profile.status === 'paused') raw = Math.min(raw, 40);

  const score = Math.round(clamp(raw, 0, 100) * 10) / 10;
  const band = bandForScore(score);

  return {
    profile_id: profileId,
    score,
    band,
    components: {
      account_age: Math.round(ageComponent * 10) / 10,
      clean_streak: Math.round(cleanStreakComponent * 10) / 10,
      engagement: Math.round(engagementComponent * 10) / 10,
      probe_pass: Math.round(probeComponent * 10) / 10,
      originality: Math.round(originalityComponent * 10) / 10,
      graph_diversity: Math.round(graphComponent * 10) / 10,
    },
    penalties: {
      captcha: Math.round(captchaPenalty * 10) / 10,
      challenge: Math.round(challengePenalty * 10) / 10,
      shadowban: Math.round(shadowbanPenalty * 10) / 10,
      policy: Math.round(policyPenalty * 10) / 10,
    },
    consecutive_clean_days: consecutiveCleanDays,
    computed_at: new Date().toISOString(),
    permissions: permissionsForBand(band),
  };
}

// Persist a daily snapshot to trust_scores table
export async function persistTrustScore(result: TrustScoreResult): Promise<void> {
  await pool.query(
    `INSERT INTO trust_scores (
      profile_id, score, band,
      comp_account_age, comp_clean_streak, comp_engagement, comp_probe_pass,
      comp_originality, comp_graph_diversity,
      penalty_captcha, penalty_challenge, penalty_shadowban, penalty_policy,
      consecutive_clean_days
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      result.profile_id,
      result.score,
      result.band,
      result.components.account_age,
      result.components.clean_streak,
      result.components.engagement,
      result.components.probe_pass,
      result.components.originality,
      result.components.graph_diversity,
      result.penalties.captcha,
      result.penalties.challenge,
      result.penalties.shadowban,
      result.penalties.policy,
      result.consecutive_clean_days,
    ]
  );
}

export async function getLatestTrustScore(profileId: string): Promise<TrustScoreResult | null> {
  const { rows } = await pool.query<{
    score: string;
    band: TrustBand;
    comp_account_age: string;
    comp_clean_streak: string;
    comp_engagement: string;
    comp_probe_pass: string;
    comp_originality: string;
    comp_graph_diversity: string;
    penalty_captcha: string;
    penalty_challenge: string;
    penalty_shadowban: string;
    penalty_policy: string;
    consecutive_clean_days: number;
    computed_at: string;
  }>(
    `SELECT * FROM trust_scores WHERE profile_id = $1 ORDER BY computed_at DESC LIMIT 1`,
    [profileId]
  );
  if (rows.length === 0) return null;
  const r = rows[0]!;
  const score = parseFloat(r.score);
  return {
    profile_id: profileId,
    score,
    band: r.band,
    components: {
      account_age: parseFloat(r.comp_account_age),
      clean_streak: parseFloat(r.comp_clean_streak),
      engagement: parseFloat(r.comp_engagement),
      probe_pass: parseFloat(r.comp_probe_pass),
      originality: parseFloat(r.comp_originality),
      graph_diversity: parseFloat(r.comp_graph_diversity),
    },
    penalties: {
      captcha: parseFloat(r.penalty_captcha),
      challenge: parseFloat(r.penalty_challenge),
      shadowban: parseFloat(r.penalty_shadowban),
      policy: parseFloat(r.penalty_policy),
    },
    consecutive_clean_days: r.consecutive_clean_days,
    computed_at: r.computed_at,
    permissions: permissionsForBand(r.band),
  };
}

// Compute + persist scores for every profile. Called by nightly cron and on-demand.
export async function recomputePortfolioTrust(): Promise<{ updated: number; durationMs: number }> {
  const t0 = Date.now();
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM profiles WHERE deleted_at IS NULL`
  );
  let updated = 0;
  for (const p of rows) {
    try {
      const result = await computeTrustScore(p.id);
      await persistTrustScore(result);
      updated++;
    } catch (err) {
      console.error(`[trustScore] failed for ${p.id}:`, err);
    }
  }
  return { updated, durationMs: Date.now() - t0 };
}

// History for sparkline / trend view
export async function getTrustScoreHistory(profileId: string, days: number = 30): Promise<Array<{ score: number; band: TrustBand; computed_at: string }>> {
  const { rows } = await pool.query<{ score: string; band: TrustBand; computed_at: string }>(
    `SELECT score, band, computed_at FROM trust_scores
     WHERE profile_id = $1 AND computed_at > NOW() - MAKE_INTERVAL(days => $2)
     ORDER BY computed_at ASC`,
    [profileId, Math.max(1, Math.floor(days))]
  );
  return rows.map((r) => ({ score: parseFloat(r.score), band: r.band, computed_at: r.computed_at }));
}

// Action gate — call before any post/follow/dm/like operation.
// Returns { allowed: false, reason } if the band forbids the action.
export async function checkActionAllowed(
  profileId: string,
  action: 'post' | 'follow' | 'dm' | 'like'
): Promise<{ allowed: boolean; reason?: string; score?: number; band?: TrustBand }> {
  let trust = await getLatestTrustScore(profileId);
  if (!trust) {
    // No score yet — compute now
    trust = await computeTrustScore(profileId);
    await persistTrustScore(trust);
  }

  const perms = trust.permissions;
  switch (action) {
    case 'post':
      if (!perms.can_post) {
        return {
          allowed: false,
          reason: `TrustScore ${trust.score} (${trust.band}) — posting blocked. Requires score ≥ 41.`,
          score: trust.score,
          band: trust.band,
        };
      }
      // Check daily post count
      const { rows: postCount } = await pool.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM scheduled_posts
         WHERE profile_id = $1 AND created_at > NOW() - INTERVAL '24 hours'
           AND status IN ('scheduled','queued','posted','posting')`,
        [profileId]
      );
      const n = parseInt(postCount[0]?.n ?? '0', 10);
      if (n >= perms.max_posts_today) {
        return {
          allowed: false,
          reason: `Daily post cap reached (${n}/${perms.max_posts_today}) for ${trust.band} band.`,
          score: trust.score,
          band: trust.band,
        };
      }
      return { allowed: true, score: trust.score, band: trust.band };
    case 'dm':
      if (!perms.can_dm) {
        return {
          allowed: false,
          reason: `TrustScore ${trust.score} (${trust.band}) — DMs blocked. Requires score ≥ 61.`,
          score: trust.score,
          band: trust.band,
        };
      }
      return { allowed: true, score: trust.score, band: trust.band };
    case 'follow':
      if (!perms.can_follow) {
        return {
          allowed: false,
          reason: `TrustScore ${trust.score} (${trust.band}) — follows blocked. Requires score ≥ 61.`,
          score: trust.score,
          band: trust.band,
        };
      }
      return { allowed: true, score: trust.score, band: trust.band };
    case 'like':
      return { allowed: trust.band !== 'critical' && trust.band !== 'probation', score: trust.score, band: trust.band };
  }
}
