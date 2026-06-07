import * as fs from 'node:fs';
import * as path from 'node:path';
import * as https from 'node:https';
import * as http from 'node:http';

interface UAEntry {
  os: 'windows' | 'macos' | 'linux' | 'android' | 'ios';
  platform: string;
  ua: string;
}

interface UACache {
  refreshedAt: string;        // ISO timestamp
  source: string;             // URL or 'built-in'
  entries: UAEntry[];
}

const CACHE_PATH = path.join(process.cwd(), '.ua-pool-cache.json');
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// If UA_REFRESH_URL is set in env, fetch from that URL weekly.
// The URL should return a JSON array of UAEntry objects.
// Example: host a raw GitHub gist or a private endpoint that serves fresh UAs.
const REFRESH_URL = process.env.UA_REFRESH_URL ?? '';

function loadCache(): UACache | null {
  try {
    const raw = fs.readFileSync(CACHE_PATH, 'utf-8');
    return JSON.parse(raw) as UACache;
  } catch {
    return null;
  }
}

function saveCache(cache: UACache): void {
  try {
    fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2), 'utf-8');
  } catch {
    // Non-fatal — cache save failure just means next run refetches
  }
}

function isCacheFresh(cache: UACache): boolean {
  const age = Date.now() - new Date(cache.refreshedAt).getTime();
  return age < CACHE_MAX_AGE_MS;
}

function fetchURL(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, { headers: { 'User-Agent': 'GhostStack/1.0' } }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
      res.on('error', reject);
    });
    req.setTimeout(10_000, () => { req.destroy(); reject(new Error('timeout')); });
    req.on('error', reject);
  });
}

function validateEntries(raw: unknown): UAEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is UAEntry => {
    return (
      typeof e === 'object' && e !== null &&
      typeof (e as UAEntry).ua === 'string' &&
      typeof (e as UAEntry).platform === 'string' &&
      ['windows','macos','linux','android','ios'].includes((e as UAEntry).os)
    );
  });
}

/**
 * Returns a fresh UA entry list. Checks local cache first (7-day TTL).
 * If REFRESH_URL is set and cache is stale, fetches and merges new entries.
 * Always returns at least an empty array (caller merges with built-in pool).
 */
export async function getRefreshedEntries(): Promise<UAEntry[]> {
  const cached = loadCache();

  if (cached && isCacheFresh(cached)) {
    return cached.entries;
  }

  if (!REFRESH_URL) {
    // No refresh URL — return existing cache or empty (caller uses built-in pool)
    return cached?.entries ?? [];
  }

  try {
    const raw = await fetchURL(REFRESH_URL);
    const parsed = JSON.parse(raw) as unknown;
    const entries = validateEntries(parsed);
    if (entries.length > 0) {
      saveCache({ refreshedAt: new Date().toISOString(), source: REFRESH_URL, entries });
      return entries;
    }
  } catch {
    // Network failure — fall back to stale cache or empty
  }

  return cached?.entries ?? [];
}

/**
 * Force-refreshes the UA pool from REFRESH_URL regardless of cache age.
 * Useful for manual refreshes: `UA_REFRESH_URL=https://... node -e "require('./dist/services/uaRefreshService').forceRefresh()"`
 */
export async function forceRefresh(): Promise<{ added: number; total: number }> {
  if (!REFRESH_URL) throw new Error('UA_REFRESH_URL environment variable is not set');

  const raw = await fetchURL(REFRESH_URL);
  const parsed = JSON.parse(raw) as unknown;
  const entries = validateEntries(parsed);

  const cache: UACache = {
    refreshedAt: new Date().toISOString(),
    source: REFRESH_URL,
    entries,
  };
  saveCache(cache);

  return { added: entries.length, total: entries.length };
}

/**
 * Returns cache metadata without loading entries — for health checks.
 */
export function getCacheStatus(): { fresh: boolean; age_hours: number; count: number; source: string } | null {
  const cached = loadCache();
  if (!cached) return null;
  const age_hours = Math.floor((Date.now() - new Date(cached.refreshedAt).getTime()) / 3_600_000);
  return {
    fresh: isCacheFresh(cached),
    age_hours,
    count: cached.entries.length,
    source: cached.source,
  };
}
