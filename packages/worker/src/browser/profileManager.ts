import fs from 'node:fs';
import path from 'node:path';
import type { FingerprintConfig } from '@ghoststack/shared';

const PROFILES_DIR = process.env['PROFILES_DIR'] ?? './data/profiles';

export function ensureProfileDir(profileId: string): string {
  const dir = path.join(PROFILES_DIR, profileId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveFingerprintConfig(profileId: string, config: FingerprintConfig): void {
  const dir = ensureProfileDir(profileId);
  fs.writeFileSync(
    path.join(dir, 'fingerprint.json'),
    JSON.stringify(config, null, 2)
  );
}

export function loadFingerprintConfig(profileId: string): FingerprintConfig {
  const fp = path.join(PROFILES_DIR, profileId, 'fingerprint.json');
  if (!fs.existsSync(fp)) throw new Error(`No fingerprint for profile ${profileId}`);
  return JSON.parse(fs.readFileSync(fp, 'utf8')) as FingerprintConfig;
}

export function saveSessionState(profileId: string, cookies: unknown[]): void {
  const dir = ensureProfileDir(profileId);
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(cookies));
}

export function loadSessionState(profileId: string): unknown[] | null {
  const fp = path.join(PROFILES_DIR, profileId, 'session.json');
  if (!fs.existsSync(fp)) return null;
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8')) as unknown[];
  } catch {
    return null;
  }
}

export function profileDirExists(profileId: string): boolean {
  return fs.existsSync(path.join(PROFILES_DIR, profileId));
}

/**
 * Wipes Chrome's web storage for a profile directory (IndexedDB, localStorage,
 * sessionStorage, CacheStorage). Called before launching a fresh session to
 * prevent cross-session fingerprint leakage via stored values.
 *
 * IMPORTANT: Only call this when the browser for this profile is NOT running.
 */
export function clearWebStorage(profileDir: string): void {
  const storageDirs = [
    path.join(profileDir, 'Default', 'IndexedDB'),
    path.join(profileDir, 'Default', 'Local Storage'),
    path.join(profileDir, 'Default', 'Session Storage'),
    path.join(profileDir, 'Default', 'Cache'),
    path.join(profileDir, 'Default', 'Code Cache'),
  ];
  for (const dir of storageDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
      }
    } catch {
      // Non-fatal: storage wipe failure should not block launch
    }
  }
}

/**
 * Full session wipe for a Chrome user-data-dir.
 *
 * Use this BEFORE a manual-login launch so the user starts from a completely
 * clean slate with no pre-filled Google account, no remembered passwords,
 * and no session cookies from any previous (or bled) session.
 *
 * What is wiped vs kept:
 *   WIPED  — everything that identifies a previous session or user:
 *            Network/Cookies (Google web session cookies, chrome 96+)
 *            Network/Device Bound Sessions (device-credential binding)
 *            Extension Cookies
 *            Login Data / Login Data For Account
 *            Account Web Data
 *            Web Data (form autofill)
 *            Session Storage, Local Storage, IndexedDB
 *            Cache, Code Cache
 *            Sessions (tab/window restore data)
 *
 *   KEPT   — everything that makes the profile look like a real lived-in Chrome:
 *            Preferences (signin.allowed=false set by clearChromeSignIn)
 *            Bookmarks, Local State (gaia fields cleared by clearChromeSignIn)
 *            First Run, component data, shader cache
 *
 * Always pair with clearChromeSignIn() from profileSeeder.ts to also strip
 * the gaia metadata that Google reads from Local State.
 *
 * IMPORTANT: Only call when the browser for this profile is NOT running.
 */
export function wipeProfileSession(userDataDir: string): void {
  const defaultDir = path.join(userDataDir, 'Default');
  if (!fs.existsSync(defaultDir)) return;

  // Files to delete outright (Chrome recreates them on next launch)
  const filesToDelete = [
    // Chrome 96+ cookie store
    path.join(defaultDir, 'Network', 'Cookies'),
    path.join(defaultDir, 'Network', 'Cookies-journal'),
    // Device Bound Sessions — Chrome's device-credential feature that persists
    // auth across browser restarts. Wiping this prevents cross-profile credential reuse.
    path.join(defaultDir, 'Network', 'Device Bound Sessions'),
    path.join(defaultDir, 'Network', 'Device Bound Sessions-journal'),
    // Legacy cookie locations (Chrome < 96)
    path.join(defaultDir, 'Cookies'),
    path.join(defaultDir, 'Cookies-journal'),
    // Extension cookies
    path.join(defaultDir, 'Extension Cookies'),
    path.join(defaultDir, 'Extension Cookies-journal'),
    // Saved passwords — per-profile SQLite, but reset so no account is pre-filled
    path.join(defaultDir, 'Login Data'),
    path.join(defaultDir, 'Login Data-journal'),
    path.join(defaultDir, 'Login Data For Account'),
    path.join(defaultDir, 'Login Data For Account-journal'),
    // Account-linked web data (Google account autofill data)
    path.join(defaultDir, 'Account Web Data'),
    path.join(defaultDir, 'Account Web Data-journal'),
    // Form autofill (may contain previous user's name/email)
    path.join(defaultDir, 'Web Data'),
    path.join(defaultDir, 'Web Data-journal'),
  ];

  for (const filePath of filesToDelete) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch { /* non-fatal */ }
  }

  // Directories to wipe-and-recreate
  const dirsToWipe = [
    path.join(defaultDir, 'Session Storage'),
    path.join(defaultDir, 'Sessions'),
    path.join(defaultDir, 'Local Storage'),
    path.join(defaultDir, 'IndexedDB'),
    path.join(defaultDir, 'Cache'),
    path.join(defaultDir, 'Code Cache'),
    path.join(defaultDir, 'Storage'),
    path.join(defaultDir, 'WebStorage'),
    path.join(defaultDir, 'SharedStorage'),
  ];

  for (const dir of dirsToWipe) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* non-fatal */ }
  }
}
