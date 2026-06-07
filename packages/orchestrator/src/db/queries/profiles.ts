import { pool } from '../client';
import type {
  Profile,
  CreateProfileInput,
  ProfileStatus,
  WarmupPhase,
  FingerprintConfig,
  PersonalityVector,
  PersonaContract,
  Platform,
} from '@ghoststack/shared';

export interface ProfileRow {
  id: string;
  name: string;
  platform: Platform;
  handle: string | null;
  proxy_id: string | null;
  status: ProfileStatus;
  warmup_phase: WarmupPhase;
  created_at: string;
  last_active_at: string | null;
  geo_country: string;
  geo_city: string;
  os_family: string;
  personality: PersonalityVector;
  fingerprint: FingerprintConfig;
  persona_contract: PersonaContract | Record<string, never>;
  profile_dir: string;
  account_age_days: number;
}

function rowToProfile(row: ProfileRow): Profile {
  const contract = row.persona_contract && Object.keys(row.persona_contract).length > 0
    ? (row.persona_contract as PersonaContract)
    : undefined;
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    handle: row.handle ?? undefined,
    proxy_id: row.proxy_id ?? undefined,
    status: row.status,
    warmup_phase: row.warmup_phase,
    created_at: row.created_at,
    last_active_at: row.last_active_at ?? undefined,
    geo_country: row.geo_country,
    geo_city: row.geo_city,
    os_family: row.os_family,
    personality: row.personality,
    fingerprint: row.fingerprint,
    persona_contract: contract,
    profile_dir: row.profile_dir,
    account_age_days: row.account_age_days,
  };
}

export interface CreateProfileData extends CreateProfileInput {
  id: string;
  personality: PersonalityVector;
  fingerprint: FingerprintConfig;
  persona_contract?: PersonaContract;
  profile_dir: string;
}

export async function createProfile(input: CreateProfileData): Promise<Profile> {
  const result = await pool.query<ProfileRow>(
    `INSERT INTO profiles (
      id, name, platform, handle, proxy_id, status, warmup_phase,
      geo_country, geo_city, os_family, personality, fingerprint,
      persona_contract, profile_dir, account_age_days
    ) VALUES ($1,$2,$3,$4,$5,'warming','day1',$6,$7,$8,$9,$10,$11,$12,0)
    RETURNING *`,
    [
      input.id,
      input.name,
      input.platform,
      input.handle ?? null,
      input.proxy_id ?? null,
      input.geo_country,
      input.geo_city,
      input.os_family,
      JSON.stringify(input.personality),
      JSON.stringify(input.fingerprint),
      JSON.stringify(input.persona_contract ?? {}),
      input.profile_dir,
    ]
  );
  return rowToProfile(result.rows[0]!);
}

export async function getProfile(id: string): Promise<Profile | null> {
  const result = await pool.query<ProfileRow>(
    `SELECT * FROM profiles WHERE id = $1`,
    [id]
  );
  if (result.rows.length === 0) return null;
  return rowToProfile(result.rows[0]!);
}

export interface ListProfilesFilters {
  platform?: Platform;
  status?: ProfileStatus;
}

export async function listProfiles(filters?: ListProfilesFilters): Promise<Profile[]> {
  // Use deleted_at (the column that actually tracks soft-delete) — status enum
  // has no 'deleted' value, so the prior `status != 'deleted'` filter was a no-op.
  const conditions: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  let idx = 1;

  if (filters?.platform) {
    conditions.push(`platform = $${idx++}`);
    params.push(filters.platform);
  }
  if (filters?.status) {
    conditions.push(`status = $${idx++}`);
    params.push(filters.status);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await pool.query<ProfileRow>(
    `SELECT * FROM profiles ${where} ORDER BY created_at DESC`,
    params
  );
  return result.rows.map(rowToProfile);
}

export interface UpdateProfileData {
  name?: string;
  handle?: string;
  proxy_id?: string;
  status?: ProfileStatus;
  warmup_phase?: WarmupPhase;
  last_active_at?: string;
  account_age_days?: number;
}

export async function updateProfile(id: string, updates: UpdateProfileData): Promise<Profile | null> {
  const fields: string[] = [];
  const params: unknown[] = [];
  let idx = 1;

  if (updates.name !== undefined) { fields.push(`name = $${idx++}`); params.push(updates.name); }
  if (updates.handle !== undefined) { fields.push(`handle = $${idx++}`); params.push(updates.handle); }
  if (updates.proxy_id !== undefined) { fields.push(`proxy_id = $${idx++}`); params.push(updates.proxy_id); }
  if (updates.status !== undefined) { fields.push(`status = $${idx++}`); params.push(updates.status); }
  if (updates.warmup_phase !== undefined) { fields.push(`warmup_phase = $${idx++}`); params.push(updates.warmup_phase); }
  if (updates.last_active_at !== undefined) { fields.push(`last_active_at = $${idx++}`); params.push(updates.last_active_at); }
  if (updates.account_age_days !== undefined) { fields.push(`account_age_days = $${idx++}`); params.push(updates.account_age_days); }

  if (fields.length === 0) return getProfile(id);

  params.push(id);
  const result = await pool.query<ProfileRow>(
    `UPDATE profiles SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
    params
  );
  if (result.rows.length === 0) return null;
  return rowToProfile(result.rows[0]!);
}

// Soft-delete: set deleted_at. The status column enum has no 'deleted' value
// (see init.sql), so the prior implementation set status='banned' instead.
// Combined with listProfiles filtering `status != 'deleted'` (matches everything),
// "deleted" profiles still appeared in every list, audit, and portfolio query.
// The rest of the codebase uses `deleted_at IS NULL` — match that convention.
export async function deleteProfile(id: string): Promise<void> {
  await pool.query(
    `UPDATE profiles SET deleted_at = NOW(), status = 'banned' WHERE id = $1`,
    [id]
  );
}

export async function updateWarmupPhase(id: string, phase: WarmupPhase): Promise<Profile | null> {
  const result = await pool.query<ProfileRow>(
    `UPDATE profiles SET warmup_phase = $1 WHERE id = $2 RETURNING *`,
    [phase, id]
  );
  if (result.rows.length === 0) return null;
  return rowToProfile(result.rows[0]!);
}

export async function getAllProfileIds(): Promise<string[]> {
  const result = await pool.query<{ id: string }>(
    `SELECT id FROM profiles WHERE status NOT IN ('banned', 'deleted')`
  );
  return result.rows.map((r) => r.id);
}
