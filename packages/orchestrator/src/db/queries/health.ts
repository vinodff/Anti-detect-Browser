import { pool } from '../client';
import type { HealthMetric, ProbeResult, HealthStatus } from '@ghoststack/shared';

export interface HealthMetricRow {
  id: string;
  profile_id: string;
  timestamp: string;
  reach_score: number | null;
  engagement_rate: number | null;
  hashtag_visible: boolean | null;
  captcha_count_7d: number;
  checkpoint_count_7d: number;
  status: HealthStatus;
  notes: string | null;
}

function rowToHealthMetric(row: HealthMetricRow): HealthMetric {
  return {
    id: row.id,
    profile_id: row.profile_id,
    timestamp: row.timestamp,
    reach_score: row.reach_score ?? undefined,
    engagement_rate: row.engagement_rate ?? undefined,
    hashtag_visible: row.hashtag_visible,
    captcha_count_7d: row.captcha_count_7d,
    checkpoint_count_7d: row.checkpoint_count_7d,
    status: row.status,
    notes: row.notes ?? undefined,
  };
}

export interface InsertHealthMetricData {
  id: string;
  profile_id: string;
  reach_score?: number;
  engagement_rate?: number;
  hashtag_visible?: boolean | null;
  captcha_count_7d?: number;
  checkpoint_count_7d?: number;
  status: HealthStatus;
  notes?: string;
}

export async function insertHealthMetric(metric: InsertHealthMetricData): Promise<HealthMetric> {
  const result = await pool.query<HealthMetricRow>(
    `INSERT INTO health_metrics (
      id, profile_id, reach_score, engagement_rate, hashtag_visible,
      captcha_count_7d, checkpoint_count_7d, status, notes
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    RETURNING *`,
    [
      metric.id,
      metric.profile_id,
      metric.reach_score ?? null,
      metric.engagement_rate ?? null,
      metric.hashtag_visible ?? null,
      metric.captcha_count_7d ?? 0,
      metric.checkpoint_count_7d ?? 0,
      metric.status,
      metric.notes ?? null,
    ]
  );
  return rowToHealthMetric(result.rows[0]!);
}

export async function getLatestHealthMetric(profileId: string): Promise<HealthMetric | null> {
  const result = await pool.query<HealthMetricRow>(
    `SELECT * FROM health_metrics WHERE profile_id = $1 ORDER BY timestamp DESC LIMIT 1`,
    [profileId]
  );
  if (result.rows.length === 0) return null;
  return rowToHealthMetric(result.rows[0]!);
}

export async function listHealthMetrics(profileId: string, limit = 50): Promise<HealthMetric[]> {
  const result = await pool.query<HealthMetricRow>(
    `SELECT * FROM health_metrics WHERE profile_id = $1 ORDER BY timestamp DESC LIMIT $2`,
    [profileId, limit]
  );
  return result.rows.map(rowToHealthMetric);
}

export interface ProbeResultRow {
  id: string;
  profile_id: string;
  probe_type: string;
  passed: boolean;
  details: Record<string, unknown>;
  timestamp: string;
}

export interface InsertProbeResultData {
  id: string;
  profile_id: string;
  probe_type: ProbeResult['probe_type'];
  passed: boolean;
  details: Record<string, unknown>;
}

export async function insertProbeResult(result: InsertProbeResultData): Promise<ProbeResult> {
  const row = await pool.query<ProbeResultRow>(
    `INSERT INTO probe_results (id, profile_id, probe_type, passed, details)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING *`,
    [
      result.id,
      result.profile_id,
      result.probe_type,
      result.passed,
      JSON.stringify(result.details),
    ]
  );
  return {
    profile_id: row.rows[0]!.profile_id,
    probe_type: row.rows[0]!.probe_type as ProbeResult['probe_type'],
    passed: row.rows[0]!.passed,
    details: row.rows[0]!.details,
    timestamp: row.rows[0]!.timestamp,
  };
}
