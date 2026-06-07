import { pool } from '../db/client';

// Trust Framework §10.2 — append-only audit log.
// All state-changing actions in the system write here. There is no UPDATE
// or DELETE function — the log is forensic ground truth.

export type AuditAction =
  // Profile lifecycle
  | 'profile_created'
  | 'profile_updated'
  | 'profile_deleted'
  | 'profile_launched'
  // Posts
  | 'post_created'
  | 'post_blocked_trust'
  | 'post_blocked_ethics'
  | 'post_blocked_lifecycle'
  | 'post_blocked_contract'
  | 'post_blocked_paused'
  | 'post_posted'
  | 'post_failed'
  // Credentials
  | 'credentials_stored'
  | 'credentials_accessed'
  // Lifecycle
  | 'phase_promoted'
  | 'phase_demoted'
  // Incidents
  | 'incident_recorded'
  | 'profile_paused'
  | 'profile_released'
  // Proxies
  | 'proxy_created'
  | 'proxy_assigned'
  | 'proxy_disabled'
  // Admin
  | 'backup_exported'
  | 'data_wiped'
  | 'ethical_check_failed';

export type AuditResult = 'success' | 'failed' | 'blocked';

export interface AuditEntry {
  actor?: string;                  // defaults to 'system'
  action: AuditAction;
  resource_type: 'profile' | 'post' | 'proxy' | 'credential' | 'system';
  resource_id: string;
  reason?: string;
  before_state?: Record<string, unknown>;
  after_state?: Record<string, unknown>;
  result?: AuditResult;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO audit_log
       (actor, action, resource_type, resource_id, reason, before_state, after_state, result)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        entry.actor ?? 'system',
        entry.action,
        entry.resource_type,
        entry.resource_id,
        entry.reason ?? null,
        entry.before_state ? JSON.stringify(entry.before_state) : null,
        entry.after_state ? JSON.stringify(entry.after_state) : null,
        entry.result ?? 'success',
      ]
    );
  } catch (err) {
    // Audit log must never break the calling code path. Log + swallow.
    console.error('[audit] Failed to record audit entry:', err);
  }
}

export interface AuditQuery {
  resource_type?: AuditEntry['resource_type'];
  resource_id?: string;
  action?: AuditAction;
  actor?: string;
  since?: string;
  until?: string;
  limit?: number;
}

export async function queryAudit(q: AuditQuery): Promise<Array<{
  id: string;
  actor: string;
  action: AuditAction;
  resource_type: string;
  resource_id: string;
  reason: string | null;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  result: AuditResult;
  triggered_at: string;
}>> {
  const conds: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  if (q.resource_type) { conds.push(`resource_type = $${i++}`); params.push(q.resource_type); }
  if (q.resource_id) { conds.push(`resource_id = $${i++}`); params.push(q.resource_id); }
  if (q.action) { conds.push(`action = $${i++}`); params.push(q.action); }
  if (q.actor) { conds.push(`actor = $${i++}`); params.push(q.actor); }
  if (q.since) { conds.push(`triggered_at >= $${i++}`); params.push(q.since); }
  if (q.until) { conds.push(`triggered_at <= $${i++}`); params.push(q.until); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const limit = Math.min(q.limit ?? 100, 1000);
  // Parameterize LIMIT for consistency with the rest of this function — keeps
  // the SQL pattern uniform so a future refactor cannot accidentally interpolate
  // a user-controlled limit value into the query text.
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT * FROM audit_log ${where} ORDER BY triggered_at DESC LIMIT $${i}`,
    params
  );
  return rows;
}
