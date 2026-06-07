import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { generateSecret, verify, generateURI } from 'otplib';
import QRCode from 'qrcode';

const CONFIG_PATH = path.join(os.homedir(), '.ghoststack', 'totp-config.json');

interface TotpConfig {
  enabled: boolean;
  // AES-256-GCM ciphertext of the TOTP secret.
  // Format on disk: { enabled, secret_ct, secret_iv, secret_tag } — never the raw
  // secret. Encryption key derived from MASTER_PASSWORD; mode 0o600 alone is not
  // enough because any process running as the same user (other Node apps, IDE
  // extensions, malware in user space) can read the file.
  secret_ct?: string;
  secret_iv?: string;
  secret_tag?: string;
  // Legacy field — older configs stored the raw secret. Auto-migrated on next write.
  secret?: string;
}

function getKey(): Buffer {
  const master = process.env['MASTER_PASSWORD'];
  if (!master) {
    throw new Error('MASTER_PASSWORD environment variable is required to read/write TOTP config');
  }
  // Domain-separated KDF input — different purpose than credential vault keys.
  return crypto.createHash('sha256').update('totp:' + master).digest();
}

function encryptSecret(plaintext: string): { ct: string; iv: string; tag: string } {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ct: ct.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

function decryptSecret(cfg: TotpConfig): string | null {
  if (cfg.secret_ct && cfg.secret_iv && cfg.secret_tag) {
    try {
      const key = getKey();
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm', key, Buffer.from(cfg.secret_iv, 'base64')
      );
      decipher.setAuthTag(Buffer.from(cfg.secret_tag, 'base64'));
      const pt = Buffer.concat([decipher.update(Buffer.from(cfg.secret_ct, 'base64')), decipher.final()]);
      return pt.toString('utf8');
    } catch {
      return null;
    }
  }
  // Legacy plaintext fallback — supports config files written before encryption
  // was added. The next write re-encrypts.
  return cfg.secret ?? null;
}

function readConfig(): TotpConfig | null {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return null;
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as TotpConfig;
  } catch {
    return null;
  }
}

function writeConfig(cfg: { enabled: boolean; secret: string }): void {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  const enc = encryptSecret(cfg.secret);
  const onDisk: TotpConfig = {
    enabled: cfg.enabled,
    secret_ct: enc.ct,
    secret_iv: enc.iv,
    secret_tag: enc.tag,
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(onDisk), { mode: 0o600 });
}

export function isTotpEnabled(): boolean {
  const cfg = readConfig();
  return cfg?.enabled === true;
}

export async function setupTotp(): Promise<{ secret: string; otpauthUrl: string; qrDataUrl: string }> {
  const secret = generateSecret();
  const otpauthUrl = generateURI({ issuer: 'GhostStack', label: 'GhostStack Admin', secret });
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

  // Save as pending (not yet verified/enabled)
  writeConfig({ enabled: false, secret });

  return { secret, otpauthUrl, qrDataUrl };
}

export async function verifyAndEnableTotp(token: string): Promise<boolean> {
  const cfg = readConfig();
  if (!cfg) return false;
  const secret = decryptSecret(cfg);
  if (!secret) return false;
  const result = await verify({ token, secret });
  if (result.valid) {
    writeConfig({ enabled: true, secret });
  }
  return result.valid;
}

export async function verifyTotpToken(token: string): Promise<boolean> {
  const cfg = readConfig();
  if (!cfg?.enabled) return false;
  const secret = decryptSecret(cfg);
  if (!secret) return false;
  const result = await verify({ token, secret });
  return result.valid;
}

export function disableTotp(): void {
  const cfg = readConfig();
  if (!cfg) return;
  const secret = decryptSecret(cfg);
  if (secret) {
    writeConfig({ enabled: false, secret });
  } else {
    // No recoverable secret — delete the config rather than leave a half-state.
    try { fs.unlinkSync(CONFIG_PATH); } catch { /* non-fatal */ }
  }
}
