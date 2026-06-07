// Body-level encryption envelope for orchestrator → worker traffic.
//
// Why this exists (P1-36):
//   The orchestrator ships decrypted credentials (email/password/totp_secret)
//   and proxy credentials to the worker over plain HTTP. Even with WORKER_TOKEN
//   in the header (P0-3), the body itself traverses the loopback / internal
//   network in cleartext. A core dump, packet capture, or co-located process
//   that can read loopback (multi-tenant host, malware in user space) sees
//   every Google password.
//
// Approach:
//   AES-256-GCM with a key derived from WORKER_TOKEN. Sender wraps any
//   sensitive payload via `seal(plaintext)`. Receiver calls `open(envelope)`
//   and gets the raw value back. If WORKER_TOKEN is unset (dev), seal/open
//   are no-ops — the payload travels in plaintext but only over loopback,
//   matching the rest of the dev-mode threat model.

import * as crypto from 'node:crypto';

export interface SealedEnvelope {
  v: 1;                    // version (allows rotation)
  iv: string;              // base64, 12 bytes
  tag: string;             // base64, 16 bytes (GCM auth tag)
  ct: string;              // base64, ciphertext
}

function getKey(): Buffer | null {
  const token = process.env['WORKER_TOKEN'];
  if (!token) return null;
  // Domain-separated KDF input — distinct from the TOTP key and credential
  // vault key so a compromised envelope key cannot decrypt those.
  return crypto.createHash('sha256').update('worker-envelope:' + token).digest();
}

/**
 * Encrypt a value for the worker. Returns the envelope wrapper or the
 * original value if no WORKER_TOKEN is set (dev mode).
 */
export function seal<T>(value: T): SealedEnvelope | T {
  const key = getKey();
  if (!key) return value;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return {
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

function looksSealed(x: unknown): x is SealedEnvelope {
  return !!x && typeof x === 'object' && (x as SealedEnvelope).v === 1
    && typeof (x as SealedEnvelope).iv === 'string'
    && typeof (x as SealedEnvelope).tag === 'string'
    && typeof (x as SealedEnvelope).ct === 'string';
}

/**
 * Decrypt an envelope back to the original value. If the input is NOT a
 * sealed envelope, return it unchanged (dev-mode passthrough).
 * Throws on auth tag mismatch — silently returning corrupt creds would be worse.
 */
export function open<T = unknown>(input: unknown): T {
  if (!looksSealed(input)) return input as T;
  const key = getKey();
  if (!key) {
    throw new Error('Received sealed envelope but WORKER_TOKEN is not set — cannot decrypt');
  }
  const iv = Buffer.from(input.iv, 'base64');
  const tag = Buffer.from(input.tag, 'base64');
  const ct = Buffer.from(input.ct, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(pt.toString('utf8')) as T;
}
