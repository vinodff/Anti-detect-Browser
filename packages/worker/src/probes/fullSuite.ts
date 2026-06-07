import type { Page } from 'playwright';
import type { Proxy } from '@ghoststack/shared';
import { getSession } from '../browser/camoufox';
import { launchStealthBrowser, closeStealthSession, performCookieWarmup } from '../browser/stealthChromium';

export interface FullSuiteResult {
  profile_id: string;
  probed_at: string;
  probed_via: 'session' | 'incognito';   // session = profile's actual Camoufox; incognito = generic stealth Chromium
  ua_used: string | null;                // UA that the probes actually saw
  iphey: IpheyResult | null;
  pixelscan: PixelscanResult | null;
  browserleaks: BrowserleaksResult | null;
  tls: TlsResult | null;
  overall_risk: 'low' | 'medium' | 'high' | 'critical';
  risk_signals: string[];
  error?: string;
}

interface IpheyResult {
  trust_score: number | null;   // 0–100
  automation_detected: boolean;
  status: string;               // e.g. "real", "bot", "suspicious"
}

interface PixelscanResult {
  consistent: boolean;
  status: string;               // "consistent" | "inconsistent" | "unknown"
  signals: string[];
}

interface BrowserleaksResult {
  webrtc_leak: boolean;
  canvas_fingerprint_unique: boolean;
  audio_context_unique: boolean;
  font_count: number | null;
  webgl_vendor: string | null;
  issues: string[];
}

interface TlsResult {
  ja3_hash: string | null;
  ja4_hash: string | null;
  tls_version: string | null;
  matched_browser: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

async function probeIphey(page: Page): Promise<IpheyResult> {
  const result: IpheyResult = { trust_score: null, automation_detected: false, status: 'unknown' };
  try {
    await page.goto('https://iphey.com/', { waitUntil: 'networkidle', timeout: 30000 });
    // iphey runs heavy JS — wait for the result panel to materialize
    await page.waitForSelector('[class*="result"], [class*="check"], .status', { timeout: 15000 }).catch(() => {});
    await sleep(6000);

    // Heuristic scan: look for verdict text anywhere on the page
    const verdict = await page.evaluate(() => {
      const t = (document.body?.innerText ?? '').toLowerCase();
      const hasReal = /\b(real|trusted|genuine|authentic)\b/.test(t);
      const hasBot = /\b(automation|bot|fake|suspicious|detected)\b/.test(t);
      // Look for a percentage anywhere on the page
      const pctMatch = t.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
      return {
        text_excerpt: t.slice(0, 500),
        has_real: hasReal,
        has_bot: hasBot,
        pct: pctMatch ? parseFloat(pctMatch[1]!) : null,
      };
    }).catch(() => null);

    if (verdict) {
      result.trust_score = verdict.pct;
      result.automation_detected = verdict.has_bot && !verdict.has_real;
      if (verdict.has_real && !verdict.has_bot) result.status = 'real';
      else if (verdict.has_bot && !verdict.has_real) result.status = 'bot';
      else if (verdict.has_real && verdict.has_bot) result.status = 'suspicious';
    }
  } catch {
    // non-fatal
  }
  return result;
}

async function probePixelscan(page: Page): Promise<PixelscanResult> {
  const result: PixelscanResult = { consistent: false, status: 'unknown', signals: [] };
  try {
    await page.goto('https://pixelscan.net/fingerprint-check', { waitUntil: 'networkidle', timeout: 30000 });
    // Pixelscan runs a multi-step audit — give it real time
    await sleep(12000);

    const audit = await page.evaluate(() => {
      const text = (document.body?.innerText ?? '').toLowerCase();
      // Pixelscan uses words like "consistent", "inconsistent", "automation"
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      const issues: string[] = [];
      for (const line of lines) {
        if (/\b(detected|inconsistent|fail|mismatch|spoof)\b/.test(line) && line.length < 120) {
          issues.push(line);
        }
      }
      return {
        text_excerpt: text.slice(0, 500),
        has_consistent: /\bconsistent\b/.test(text) && !/\binconsistent\b/.test(text),
        has_inconsistent: /\binconsistent\b/.test(text),
        issues: issues.slice(0, 8),
      };
    }).catch(() => null);

    if (audit) {
      result.consistent = audit.has_consistent && !audit.has_inconsistent;
      result.status = audit.has_inconsistent ? 'inconsistent' : audit.has_consistent ? 'consistent' : 'unknown';
      result.signals = audit.issues;
    }
  } catch {
    // non-fatal
  }
  return result;
}

async function probeBrowserleaks(page: Page): Promise<BrowserleaksResult> {
  const result: BrowserleaksResult = {
    webrtc_leak: false,
    canvas_fingerprint_unique: false,
    audio_context_unique: false,
    font_count: null,
    webgl_vendor: null,
    issues: [],
  };
  try {
    // WebRTC leak check
    await page.goto('https://browserleaks.com/webrtc', { waitUntil: 'networkidle', timeout: 30000 });
    await sleep(3000);
    const webrtcText = await page.evaluate(() => document.body?.textContent?.toLowerCase() ?? '').catch(() => '');
    result.webrtc_leak = webrtcText.includes('local ip') || webrtcText.includes('leak detected');
    if (result.webrtc_leak) result.issues.push('webrtc_ip_leak');

    // Canvas fingerprint
    await page.goto('https://browserleaks.com/canvas', { waitUntil: 'networkidle', timeout: 30000 });
    await sleep(3000);
    const canvasText = await page.evaluate(() => document.body?.textContent?.toLowerCase() ?? '').catch(() => '');
    // If canvas hash is unique (not a common hash) it's passing
    result.canvas_fingerprint_unique = !canvasText.includes('blocked') && !canvasText.includes('error');

    // WebGL info
    await page.goto('https://browserleaks.com/webgl', { waitUntil: 'networkidle', timeout: 25000 });
    await sleep(2000);
    result.webgl_vendor = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('tr'));
      for (const row of rows) {
        const cells = row.querySelectorAll('td');
        if (cells[0]?.textContent?.toLowerCase().includes('vendor')) {
          return cells[1]?.textContent?.trim() ?? null;
        }
      }
      return null;
    }).catch(() => null);

    // Font detection
    await page.goto('https://browserleaks.com/fonts', { waitUntil: 'networkidle', timeout: 25000 });
    await sleep(3000);
    const fontCountText = await page.evaluate(() => {
      const el = document.querySelector('[class*="count"], td:last-child') as HTMLElement | null;
      return el?.textContent?.trim() ?? null;
    }).catch(() => null);
    if (fontCountText) {
      const m = fontCountText.match(/(\d+)/);
      result.font_count = m ? parseInt(m[1]!) : null;
    }
  } catch {
    // non-fatal
  }
  return result;
}

async function probeTls(page: Page): Promise<TlsResult> {
  const result: TlsResult = { ja3_hash: null, ja4_hash: null, tls_version: null, matched_browser: null };
  try {
    // Use the page's own fetch so we get the browser's TLS handshake (not a side-channel HTTP lib)
    const data = await page.evaluate(async () => {
      try {
        const r = await fetch('https://tls.peet.ws/api/all', { credentials: 'omit' });
        return await r.json() as Record<string, unknown>;
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    }).catch(() => null);

    if (data && typeof data === 'object' && !('error' in data)) {
      const d = data as {
        ja3?: string;
        ja3_hash?: string;
        ja4?: string;
        tls?: { tls_version_negotiated?: string; version?: string };
      };
      result.ja3_hash = d.ja3_hash ?? d.ja3 ?? null;
      result.ja4_hash = d.ja4 ?? null;
      result.tls_version = d.tls?.tls_version_negotiated ?? d.tls?.version ?? null;

      if (result.ja4_hash) {
        // JA4 prefix t13d means TLS 1.3 + dump - Chrome family signature is t13d15** or t13d16**
        const ja4Prefix = result.ja4_hash.slice(0, 6);
        if (ja4Prefix === 't13d15' || ja4Prefix === 't13d16') {
          result.matched_browser = 'Chrome family (TLS 1.3)';
        } else if (ja4Prefix === 't13d17') {
          result.matched_browser = 'Firefox family (TLS 1.3)';
        } else if (ja4Prefix === 't13d18') {
          result.matched_browser = 'Safari family (TLS 1.3)';
        } else {
          result.matched_browser = `unknown_${ja4Prefix}`;
        }
      }
    }
  } catch {
    // non-fatal
  }
  return result;
}

function computeOverallRisk(
  iphey: IpheyResult | null,
  pixelscan: PixelscanResult | null,
  browserleaks: BrowserleaksResult | null,
  tls: TlsResult | null,
  _signals: string[]
): 'low' | 'medium' | 'high' | 'critical' {
  let score = 0;

  if (iphey) {
    if (iphey.automation_detected) score += 40;
    if (iphey.trust_score !== null && iphey.trust_score < 50) score += 30;
    else if (iphey.trust_score !== null && iphey.trust_score < 70) score += 15;
    if (iphey.status === 'bot') score += 20;
  }

  if (pixelscan && !pixelscan.consistent) score += 25;

  if (browserleaks) {
    if (browserleaks.webrtc_leak) score += 30;
    if (browserleaks.issues.length > 2) score += 10;
  }

  if (tls && tls.ja4_hash && tls.matched_browser === 'unknown') score += 15;

  if (score >= 80) return 'critical';
  if (score >= 50) return 'high';
  if (score >= 20) return 'medium';
  return 'low';
}

export async function runFullProbe(profileId: string, proxy?: Proxy | null): Promise<FullSuiteResult> {
  const result: FullSuiteResult = {
    profile_id: profileId,
    probed_at: new Date().toISOString(),
    probed_via: 'incognito',
    ua_used: null,
    iphey: null,
    pixelscan: null,
    browserleaks: null,
    tls: null,
    overall_risk: 'low',
    risk_signals: [],
  };

  // Prefer the active session page if available; otherwise launch stealth Chromium
  const session = getSession(profileId);
  let stealthSession = null;
  let usedSessionPage = false;

  try {
    let page: Page;

    if (session) {
      page = session.page;
      usedSessionPage = true;
      result.probed_via = 'session';
    } else {
      stealthSession = await launchStealthBrowser({
        profileId,
        headless: true,
        proxy: proxy
          ? {
              server: `${proxy.type === 'socks5' ? 'socks5' : 'http'}://${proxy.host}:${proxy.port}`,
              username: proxy.username,
              password: proxy.password,
            }
          : undefined,
      });
      page = stealthSession.page;
      result.probed_via = 'incognito';

      // Phantom #4: Warm up cookies on Google/Bing/Wikipedia before any
      // identity-bearing site, so we look like a returning real user
      // rather than a brand-new automation session.
      // Skipped automatically when no proxy is configured — see P0-10.
      await performCookieWarmup(page, !!proxy).catch(() => {});
    }

    // Capture the UA the probes actually see (helps debug mismatches with profile.fingerprint.userAgent)
    result.ua_used = await page.evaluate(() => navigator.userAgent).catch(() => null);
    if (!usedSessionPage) {
      result.risk_signals.push('probed_without_active_session — fingerprint reflects probe browser, not profile');
    }

    result.iphey = await probeIphey(page);
    result.pixelscan = await probePixelscan(page);
    result.browserleaks = await probeBrowserleaks(page);
    result.tls = await probeTls(page);

    // Collect risk signals
    if (result.iphey?.automation_detected) result.risk_signals.push('iphey:automation_detected');
    if (result.iphey?.trust_score !== null && (result.iphey?.trust_score ?? 100) < 70) {
      result.risk_signals.push(`iphey:low_trust_${result.iphey.trust_score?.toFixed(0)}%`);
    }
    if (!result.pixelscan?.consistent) result.risk_signals.push('pixelscan:inconsistent');
    if (result.browserleaks?.webrtc_leak) result.risk_signals.push('browserleaks:webrtc_leak');
    for (const issue of (result.browserleaks?.issues ?? [])) {
      result.risk_signals.push(`browserleaks:${issue}`);
    }
    if (result.tls?.matched_browser === 'unknown') result.risk_signals.push('tls:ja4_unrecognized');

    result.overall_risk = computeOverallRisk(result.iphey, result.pixelscan, result.browserleaks, result.tls, result.risk_signals);

    // Return page to a neutral state if we used the active session
    if (usedSessionPage) {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    result.overall_risk = 'high';
  } finally {
    if (stealthSession) await closeStealthSession(stealthSession);
  }

  return result;
}
