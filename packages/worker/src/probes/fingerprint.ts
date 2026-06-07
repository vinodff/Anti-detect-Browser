import type { Proxy } from '@ghoststack/shared';
import { getSession } from '../browser/camoufox';
import { launchStealthBrowser, closeStealthSession, performCookieWarmup } from '../browser/stealthChromium';

export interface FingerprintProbeResult {
  profile_id: string;
  probed_at: string;
  webrtc_leak: boolean;
  canvas_noise_detected: boolean;
  webdriver_detected: boolean;
  bot_signals: string[];
  creepjs_trust_score: number | null;
  // Probes that threw an exception while running. A check listed here did NOT
  // actually verify the property — the dashboard must NOT show it as "passed".
  // Previously every probe used `.catch(() => false)` which reported success
  // on timeouts and page crashes, hiding real detection signals behind a
  // green dashboard.
  probe_errors: string[];
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export async function runFingerprintProbe(profileId: string, proxy?: Proxy | null): Promise<FingerprintProbeResult> {
  const result: FingerprintProbeResult = {
    profile_id: profileId,
    probed_at: new Date().toISOString(),
    webrtc_leak: false,
    canvas_noise_detected: false,
    webdriver_detected: false,
    bot_signals: [],
    creepjs_trust_score: null,
    probe_errors: [],
  };

  // Check the active session's page for basic bot signals
  const session = getSession(profileId);
  if (session) {
    try {
      // Test webdriver flag on the active session. Mark probe_errors on
      // exception rather than reporting "no webdriver detected" — a failed
      // probe is not a passed probe.
      const wdDetected = await session.page.evaluate(() => {
        /* eslint-disable @typescript-eslint/no-explicit-any */
        const nav = navigator as any;
        const win = window as any;
        return !!(
          nav['webdriver'] === true ||
          win['_phantom'] ||
          win['callPhantom'] ||
          win['__nightmare']
        );
      }).catch((e) => { result.probe_errors.push(`webdriver_check:${e instanceof Error ? e.message : String(e)}`); return null; });
      if (wdDetected !== null) {
        result.webdriver_detected = wdDetected;
        if (wdDetected) result.bot_signals.push('webdriver_flag');
      }

      // Test for WebRTC IP leak — gather ICE candidates and check if any expose real IPs.
      // RTCPeerConnection NOT existing is also a bot signal (null-out is a known tell).
      const rtcMissing = await session.page.evaluate(() =>
        typeof RTCPeerConnection === 'undefined'
      ).catch((e) => { result.probe_errors.push(`rtc_existence:${e instanceof Error ? e.message : String(e)}`); return null; });
      if (rtcMissing === true) result.bot_signals.push('webrtc_api_missing');

      const hasIpLeak = await session.page.evaluate(() => {
        return new Promise<boolean>((resolve) => {
          try {
            const pc = new RTCPeerConnection({
              iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
            });
            pc.onicecandidate = (ev) => {
              if (ev.candidate?.candidate) {
                // host = LAN IP, srflx = public WAN IP — both expose the operator
                if (/\bhost\b|\bsrflx\b/.test(ev.candidate.candidate)) {
                  pc.close();
                  resolve(true);
                }
              } else {
                // null = gathering complete with no leaking candidates
                pc.close();
                resolve(false);
              }
            };
            pc.createDataChannel('_probe');
            pc.createOffer()
              .then((o) => pc.setLocalDescription(o))
              .catch(() => { pc.close(); resolve(false); });
            setTimeout(() => { try { pc.close(); } catch { /* ignore */ } resolve(false); }, 3000);
          } catch {
            resolve(false);
          }
        });
      }).catch((e) => { result.probe_errors.push(`webrtc_leak:${e instanceof Error ? e.message : String(e)}`); return null; });
      if (hasIpLeak !== null) {
        result.webrtc_leak = hasIpLeak as boolean;
        if (hasIpLeak) result.bot_signals.push('webrtc_ip_leak');
      }

      // Canvas noise check — draw twice on the SAME canvas so the per-draw-call
      // seed counter bumps between reads. Two separate canvases would share the
      // same initial counter (0) and produce identical noise.
      const canvasNoiseResult = await session.page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 10; c.height = 10;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = 'rgba(100,200,50,0.8)';
        ctx.fillRect(0, 0, 10, 10);
        const v1 = ctx.getImageData(0, 0, 1, 1).data[0];
        // Second fillRect bumps the draw counter — noise seed changes
        ctx.fillRect(0, 0, 10, 10);
        const v2 = ctx.getImageData(0, 0, 1, 1).data[0];
        return { v1, v2 };
      }).catch((e) => { result.probe_errors.push(`canvas_noise:${e instanceof Error ? e.message : String(e)}`); return undefined; });
      if (canvasNoiseResult !== undefined) {
        result.canvas_noise_detected = canvasNoiseResult !== null && canvasNoiseResult.v1 !== canvasNoiseResult.v2;
        if (!result.canvas_noise_detected) result.bot_signals.push('canvas_no_noise');
      }
    } catch (e) {
      result.probe_errors.push(`session_eval_error:${e instanceof Error ? e.message : String(e)}`);
      result.bot_signals.push('session_eval_error');
    }
  } else {
    result.bot_signals.push('no_active_session');
  }

  // Run CreepJS check in a stealth Chromium session (webdriver flag hidden, real UA)
  let stealthSession = null;
  try {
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
    const page = stealthSession.page;

    // Phantom #4: cookie warmup before CreepJS sees us.
    // Skipped automatically when no proxy is configured — see P0-10:
    // warming up without a proxy hits Google from the operator's real IP.
    await performCookieWarmup(page, !!proxy).catch(() => {});

    await page.goto('https://abrahamjuliot.github.io/creepjs/', {
      waitUntil: 'networkidle',
      timeout: 30000,
    });
    // CreepJS runs a heavy fingerprint pipeline — typically takes 8-12 seconds
    // for all sections to render. Wait for the trust score badge to appear.
    await page.waitForSelector('.trust-score, .fingerprint-score, [class*="grade"]', { timeout: 20000 }).catch(() => {});
    await sleep(8000);

    // Extract trust score — CreepJS has gone through several DOM revisions.
    // Try multiple selector + text-pattern strategies.
    const trustScore = await page.evaluate(() => {
      // Strategy 1: known class names
      const knownSelectors = ['.trust-score', '.fingerprint-score', '.grade', '[class*="grade"]'];
      for (const sel of knownSelectors) {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (el && el.textContent) {
          const m = el.textContent.match(/(\d+(\.\d+)?)\s*%/);
          if (m) return parseFloat(m[1]!);
        }
      }
      // Strategy 2: scan all elements for a "Trust Score: NN%" pattern
      const text = document.body?.innerText ?? '';
      const m = text.match(/trust\s*score[:\s]+(\d+(\.\d+)?)\s*%/i);
      if (m) return parseFloat(m[1]!);
      // Strategy 3: look for a standalone percentage near top of page (CreepJS shows grade prominently)
      const topText = (document.body?.innerText ?? '').slice(0, 800);
      const pctM = topText.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
      return pctM ? parseFloat(pctM[1]!) : null;
    }).catch(() => null);

    result.creepjs_trust_score = trustScore;
    if (trustScore !== null && trustScore < 50) {
      result.bot_signals.push(`creepjs_low_trust:${trustScore.toFixed(1)}%`);
    }

    // Check for obvious bot signals on creepjs output
    const botWarnings = await page.evaluate(() => {
      const warnings: string[] = [];
      document.querySelectorAll('.bold-fail, [class*="fail"]').forEach((el) => {
        const text = el.textContent?.trim();
        if (text) warnings.push(text.slice(0, 60));
      });
      return warnings.slice(0, 10);
    }).catch(() => [] as string[]);

    for (const w of botWarnings) {
      result.bot_signals.push(`creepjs:${w}`);
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (stealthSession) await closeStealthSession(stealthSession);
  }

  return result;
}
