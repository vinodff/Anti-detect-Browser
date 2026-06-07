import { pool } from '../db/client';
import { listProfiles } from '../db/queries/profiles';

export interface GraphViolation {
  type: 'cross_follow' | 'cross_like' | 'duplicate_content' | 'simultaneous_activity';
  profile_a: string;
  profile_b: string;
  detail: string;
}

export interface GraphPolicyReport {
  violations: GraphViolation[];
  risk_level: 'clean' | 'warning' | 'violation';
  checked_at: string;
}

// Check if two profile IDs are both in this portfolio (they always are, but this
// is the enforcement gate that blocks cross-portfolio engagement actions).
export async function checkCrossEngagement(
  actingProfileId: string,
  targetHandle: string
): Promise<{ allowed: boolean; reason?: string }> {
  // Look up whether targetHandle belongs to any profile in the portfolio
  const { rows } = await pool.query<{ id: string; handle: string | null; name: string }>(
    `SELECT id, handle, name FROM profiles WHERE handle = $1`,
    [targetHandle]
  );

  if (rows.length === 0) return { allowed: true }; // not in portfolio

  const targetProfile = rows[0]!;
  if (targetProfile.id === actingProfileId) return { allowed: false, reason: 'Cannot engage with yourself' };

  return {
    allowed: false,
    reason: `Cross-portfolio engagement blocked: "${targetHandle}" is in your portfolio (${targetProfile.name}). Meta's graph detector clusters accounts that engage with each other.`,
  };
}

// Audit the entire portfolio for graph policy violations
export async function auditAccountGraph(): Promise<GraphPolicyReport> {
  const report: GraphPolicyReport = {
    violations: [],
    risk_level: 'clean',
    checked_at: new Date().toISOString(),
  };

  const profiles = await listProfiles();
  if (profiles.length < 2) return report;

  // Check 1: Profiles posting within 5 minutes of each other (simultaneous activity signal)
  const { rows: simultaneous } = await pool.query<{
    profile_a: string;
    profile_b: string;
    time_a: string;
    time_b: string;
  }>(`
    SELECT a.profile_id AS profile_a, b.profile_id AS profile_b,
           a.scheduled_at AS time_a, b.scheduled_at AS time_b
    FROM scheduled_posts a
    JOIN scheduled_posts b ON a.profile_id < b.profile_id
    WHERE ABS(EXTRACT(EPOCH FROM (a.scheduled_at::timestamptz - b.scheduled_at::timestamptz))) < 300
      AND a.status IN ('scheduled','queued','posted')
      AND b.status IN ('scheduled','queued','posted')
      AND a.scheduled_at > NOW() - INTERVAL '30 days'
    LIMIT 50
  `);

  for (const row of simultaneous) {
    report.violations.push({
      type: 'simultaneous_activity',
      profile_a: row.profile_a,
      profile_b: row.profile_b,
      detail: `Posts within 5 minutes of each other (${row.time_a} / ${row.time_b}) — stagger enforcer should prevent this`,
    });
  }

  // Check 2: Profiles created within 3 days of each other (creation clustering)
  const creationBuckets: Map<string, string[]> = new Map();
  for (const p of profiles) {
    const dayBucket = p.created_at.slice(0, 10); // YYYY-MM-DD
    if (!creationBuckets.has(dayBucket)) creationBuckets.set(dayBucket, []);
    creationBuckets.get(dayBucket)!.push(p.id);
  }
  for (const [day, ids] of creationBuckets.entries()) {
    if (ids.length >= 3) {
      for (let i = 0; i < ids.length - 1; i++) {
        report.violations.push({
          type: 'simultaneous_activity',
          profile_a: ids[i]!,
          profile_b: ids[i + 1]!,
          detail: `${ids.length} accounts created on the same day (${day}) — creation clustering is a graph signal`,
        });
      }
    }
  }

  // Check 3: Fingerprint bucket overlap (same geo+OS)
  const fpBuckets: Map<string, string[]> = new Map();
  for (const p of profiles) {
    const key = `${p.geo_country}|${p.os_family}`;
    if (!fpBuckets.has(key)) fpBuckets.set(key, []);
    fpBuckets.get(key)!.push(p.id);
  }
  for (const [bucket, ids] of fpBuckets.entries()) {
    if (ids.length > 1) {
      const [country, os] = bucket.split('|');
      for (let i = 0; i < ids.length - 1; i++) {
        report.violations.push({
          type: 'duplicate_content',
          profile_a: ids[i]!,
          profile_b: ids[i + 1]!,
          detail: `Shared fingerprint bucket (${country}/${os}) — these profiles look like the same device to platform ML`,
        });
      }
    }
  }

  if (report.violations.length === 0) {
    report.risk_level = 'clean';
  } else if (report.violations.length <= 3) {
    report.risk_level = 'warning';
  } else {
    report.risk_level = 'violation';
  }

  return report;
}
