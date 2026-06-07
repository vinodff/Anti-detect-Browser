import { pool } from '../client';
import type {
  Proxy,
  CreateProxyInput,
  ProxyStatus,
  ProxyHealthResult,
  ProxyType,
  TrustTier,
} from '@ghoststack/shared';

export interface ProxyRow {
  id: string;
  type: ProxyType;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
  geo_country: string;
  geo_city: string;
  carrier: string | null;
  trust_tier: TrustTier;
  health_score: number;
  status: ProxyStatus;
  assigned_profile_id: string | null;
  last_checked_at: string | null;
  latency_ms: number | null;
  created_at: string;
}

function rowToProxy(row: ProxyRow): Proxy {
  return {
    id: row.id,
    type: row.type,
    host: row.host,
    port: row.port,
    username: row.username ?? undefined,
    password: row.password ?? undefined,
    geo_country: row.geo_country,
    geo_city: row.geo_city,
    carrier: row.carrier ?? undefined,
    trust_tier: row.trust_tier,
    health_score: row.health_score,
    status: row.status,
    assigned_profile_id: row.assigned_profile_id ?? undefined,
    last_checked_at: row.last_checked_at ?? undefined,
    latency_ms: row.latency_ms ?? undefined,
    created_at: row.created_at,
  };
}

export interface CreateProxyData extends CreateProxyInput {
  id: string;
}

export async function createProxy(input: CreateProxyData): Promise<Proxy> {
  const result = await pool.query<ProxyRow>(
    `INSERT INTO proxies (
      id, type, host, port, username, password,
      geo_country, geo_city, carrier, trust_tier,
      health_score, status
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,100,'active')
    RETURNING *`,
    [
      input.id,
      input.type,
      input.host,
      input.port,
      input.username ?? null,
      input.password ?? null,
      input.geo_country,
      input.geo_city,
      input.carrier ?? null,
      input.trust_tier,
    ]
  );
  return rowToProxy(result.rows[0]!);
}

export async function getProxy(id: string): Promise<Proxy | null> {
  const result = await pool.query<ProxyRow>(
    `SELECT * FROM proxies WHERE id = $1`,
    [id]
  );
  if (result.rows.length === 0) return null;
  return rowToProxy(result.rows[0]!);
}

export async function listProxies(): Promise<Proxy[]> {
  const result = await pool.query<ProxyRow>(
    `SELECT * FROM proxies ORDER BY created_at DESC`
  );
  return result.rows.map(rowToProxy);
}

export interface UpdateProxyData {
  type?: ProxyType;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  geo_country?: string;
  geo_city?: string;
  carrier?: string;
  trust_tier?: TrustTier;
  status?: ProxyStatus;
}

export async function updateProxy(id: string, updates: UpdateProxyData): Promise<Proxy | null> {
  const fields: string[] = [];
  const params: unknown[] = [];
  let idx = 1;

  if (updates.type !== undefined) { fields.push(`type = $${idx++}`); params.push(updates.type); }
  if (updates.host !== undefined) { fields.push(`host = $${idx++}`); params.push(updates.host); }
  if (updates.port !== undefined) { fields.push(`port = $${idx++}`); params.push(updates.port); }
  if (updates.username !== undefined) { fields.push(`username = $${idx++}`); params.push(updates.username); }
  if (updates.password !== undefined) { fields.push(`password = $${idx++}`); params.push(updates.password); }
  if (updates.geo_country !== undefined) { fields.push(`geo_country = $${idx++}`); params.push(updates.geo_country); }
  if (updates.geo_city !== undefined) { fields.push(`geo_city = $${idx++}`); params.push(updates.geo_city); }
  if (updates.carrier !== undefined) { fields.push(`carrier = $${idx++}`); params.push(updates.carrier); }
  if (updates.trust_tier !== undefined) { fields.push(`trust_tier = $${idx++}`); params.push(updates.trust_tier); }
  if (updates.status !== undefined) { fields.push(`status = $${idx++}`); params.push(updates.status); }

  if (fields.length === 0) return getProxy(id);

  params.push(id);
  const result = await pool.query<ProxyRow>(
    `UPDATE proxies SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
    params
  );
  if (result.rows.length === 0) return null;
  return rowToProxy(result.rows[0]!);
}

export async function deleteProxy(id: string): Promise<void> {
  await pool.query(`DELETE FROM proxies WHERE id = $1`, [id]);
}

export async function assignProxyToProfile(proxyId: string, profileId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. If the proxy is currently assigned to a DIFFERENT profile, unassign it
    //    AND clear that profile's proxy_id. Without this, two profiles end up
    //    pointing at the same proxy_id, sharing one IP simultaneously — the
    //    single biggest fingerprint-correlation failure mode the framework
    //    exists to prevent.
    const prev = await client.query<{ assigned_profile_id: string | null }>(
      `SELECT assigned_profile_id FROM proxies WHERE id = $1 FOR UPDATE`,
      [proxyId]
    );
    const prevProfile = prev.rows[0]?.assigned_profile_id ?? null;
    if (prevProfile && prevProfile !== profileId) {
      await client.query(
        `UPDATE profiles SET proxy_id = NULL WHERE id = $1`,
        [prevProfile]
      );
    }

    // 2. Unassign any proxy currently on THIS profile (in case the profile
    //    is switching proxies).
    await client.query(
      `UPDATE proxies SET assigned_profile_id = NULL WHERE assigned_profile_id = $1 AND id <> $2`,
      [profileId, proxyId]
    );

    // 3. Assign the new proxy
    await client.query(
      `UPDATE proxies SET assigned_profile_id = $1 WHERE id = $2`,
      [profileId, proxyId]
    );

    // 4. Update profile's proxy_id reference
    await client.query(
      `UPDATE profiles SET proxy_id = $1 WHERE id = $2`,
      [proxyId, profileId]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function updateProxyHealth(id: string, healthResult: ProxyHealthResult): Promise<Proxy | null> {
  // Health score calculation: each failed check deducts points
  let score = 100;
  if (healthResult.webrtc_leak) score -= 30;
  if (healthResult.dns_leak) score -= 30;
  if (!healthResult.geo_match) score -= 20;
  if (healthResult.latency_ms > 3000) score -= 20;
  else if (healthResult.latency_ms > 1500) score -= 10;

  const newStatus: ProxyStatus = score < 40 ? 'failed' : score < 60 ? 'checking' : 'active';

  const result = await pool.query<ProxyRow>(
    `UPDATE proxies
     SET health_score = $1,
         last_checked_at = $2,
         latency_ms = $3,
         status = $4
     WHERE id = $5
     RETURNING *`,
    [score, healthResult.timestamp, healthResult.latency_ms, newStatus, id]
  );
  if (result.rows.length === 0) return null;
  return rowToProxy(result.rows[0]!);
}
