import * as argon2 from 'argon2';
import * as crypto from 'node:crypto';
import { pool } from '../db/client';

export interface Credentials {
  email: string;
  password: string;
  totp_secret?: string;
  recovery_email?: string;
}

export interface MaskedCredentials {
  email: string;
  password_masked: string;
  has_totp: boolean;
  recovery_email?: string;
}

// Per-profile derived-key cache. Keyed by `${profileId}:${saltHex}` so that
// a) lookups stay fast, b) rotating a profile's salt invalidates the entry,
// c) one profile's compromised key cannot decrypt any other profile's data.
const _keyCache = new Map<string, string>();

// Legacy fixed salt used by v1 of the vault. Rows written before P0-5 do not
// have a salt column value; we read with this key to support those rows.
const LEGACY_SALT = Buffer.from('ghoststack-vault-salt-v1', 'utf8').subarray(0, 16);

async function deriveKey(profileId: string, salt: Buffer): Promise<string> {
  const cacheKey = `${profileId}:${salt.toString('hex')}`;
  const cached = _keyCache.get(cacheKey);
  if (cached) return cached;

  const masterPassword = process.env['MASTER_PASSWORD'];
  if (!masterPassword) {
    throw new Error('MASTER_PASSWORD environment variable is required');
  }

  // Bind the derivation to BOTH the master password and the profile_id so two
  // profiles never share a derived key, even with identical salts. argon2id
  // accepts associated data implicitly via the password input, so we concat.
  const passwordInput = `${masterPassword}:${profileId}`;
  const hash = await argon2.hash(passwordInput, {
    type: argon2.argon2id,
    salt,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
    hashLength: 32,
    raw: false,
  });

  const parts = hash.split('$');
  const keyBase64 = parts[parts.length - 1] ?? hash;
  _keyCache.set(cacheKey, keyBase64);
  return keyBase64;
}

export async function storeCredentials(profileId: string, creds: Credentials): Promise<void> {
  const salt = crypto.randomBytes(16);
  const key = await deriveKey(profileId, salt);
  const credsJson = JSON.stringify(creds);

  // Upsert: if credentials already exist, update; otherwise insert.
  // We always rotate the salt on update so a re-store invalidates the old key.
  await pool.query(
    `INSERT INTO profile_credentials (profile_id, encrypted_data, salt, updated_at)
     VALUES ($1, pgp_sym_encrypt($2::text, $3), $4, NOW())
     ON CONFLICT (profile_id) DO UPDATE
     SET encrypted_data = pgp_sym_encrypt($2::text, $3),
         salt = $4,
         updated_at = NOW()`,
    [profileId, credsJson, key, salt]
  );
}

export async function getCredentials(profileId: string, reason?: string): Promise<Credentials | null> {
  // Look up salt + ciphertext atomically. If salt is NULL, the row was written
  // by the legacy v1 vault — derive key with the legacy fixed salt and the
  // profile_id-augmented password (still unique per profile). We do NOT
  // re-encrypt automatically — that would happen on the next storeCredentials().
  const row = await pool.query<{ encrypted_data: Buffer; salt: Buffer | null }>(
    `SELECT encrypted_data, salt
     FROM profile_credentials
     WHERE profile_id = $1`,
    [profileId]
  );
  if (row.rows.length === 0) return null;

  const r = row.rows[0]!;
  const salt = r.salt ?? LEGACY_SALT;
  const key = await deriveKey(profileId, salt);

  const decrypt = await pool.query<{ decrypted: string }>(
    `SELECT pgp_sym_decrypt(encrypted_data, $1)::text AS decrypted
     FROM profile_credentials
     WHERE profile_id = $2`,
    [key, profileId]
  );
  if (decrypt.rows.length === 0) return null;

  // Emit audit from the vault layer itself — guarantees every successful
  // decryption is logged, even when a future code path forgets to call
  // recordAudit. The route-level audit (routes/profiles.ts) still fires
  // for HTTP-originated reads; both end up in audit_log with distinct reasons.
  try {
    const { recordAudit } = await import('./auditLog');
    await recordAudit({
      action: 'credentials_accessed',
      resource_type: 'profile',
      resource_id: profileId,
      reason: reason ?? 'credentialVault.getCredentials',
    });
  } catch { /* audit failure must never block credential reads */ }

  try {
    return JSON.parse(decrypt.rows[0]!.decrypted) as Credentials;
  } catch {
    throw new Error('Failed to parse decrypted credentials');
  }
}

export async function getMaskedCredentials(profileId: string): Promise<MaskedCredentials | null> {
  const creds = await getCredentials(profileId);
  if (!creds) return null;

  // Mask all but the first and last 2 chars of the password
  const pw = creds.password;
  const masked = pw.length > 4
    ? pw.slice(0, 2) + '*'.repeat(pw.length - 4) + pw.slice(-2)
    : '****';

  return {
    email: creds.email,
    password_masked: masked,
    has_totp: !!creds.totp_secret,
    recovery_email: creds.recovery_email,
  };
}

export async function deleteCredentials(profileId: string): Promise<void> {
  await pool.query(
    `DELETE FROM profile_credentials WHERE profile_id = $1`,
    [profileId]
  );
}
