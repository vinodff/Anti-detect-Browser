import type { Proxy } from '@ghoststack/shared';
import { runFullProbe, type FullSuiteResult } from './fullSuite';

// ── Stealth measurement harness ──────────────────────────────────────────────
// Converts the raw probe suite (iphey + pixelscan + browserleaks + tls) into a
// single objective 0-100 stealth score with a per-dimension breakdown. This is
// the number that lets us PROVE every future stealth change actually helped —
// you can't beat a score you can't measure.
//
// Weighting rationale (totals 100):
//   - iphey trust         35  (best single "do I look like a real human" signal)
//   - pixelscan coherence 20  (cross-signal consistency — the #1 antidetect tell)
//   - browserleaks        25  (WebRTC/canvas/audio/font leaks)
//   - TLS / JA4 match     20  (network-layer fingerprint matches a real browser)

export interface ScoreBreakdown {
  iphey: number;        // 0-35
  pixelscan: number;    // 0-20
  browserleaks: number; // 0-25
  tls: number;          // 0-20
}

export interface StealthScoreResult {
  profile_id: string;
  scored_at: string;
  score: number;            // 0-100 composite
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  breakdown: ScoreBreakdown;
  signals: string[];        // human-readable issues pulled from the suite
  probed_via: 'session' | 'incognito';
  raw: FullSuiteResult;     // full underlying data for drill-down
  error?: string;
}

function gradeFor(score: number): StealthScoreResult['grade'] {
  if (score >= 90) return 'A';
  if (score >= 78) return 'B';
  if (score >= 64) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}

export function computeStealthScore(full: FullSuiteResult): { score: number; breakdown: ScoreBreakdown } {
  // ── iphey (max 35) ─────────────────────────────────────────────────────────
  // iphey returns a 0-100 trust score; scale to 35. Automation flag zeroes it.
  let iphey = 0;
  if (full.iphey) {
    if (full.iphey.automation_detected) {
      iphey = 0;
    } else if (typeof full.iphey.trust_score === 'number') {
      iphey = Math.round((full.iphey.trust_score / 100) * 35);
    } else {
      // Status text fallback when no numeric score parsed
      iphey = full.iphey.status === 'real' ? 30 : full.iphey.status === 'suspicious' ? 15 : 8;
    }
  } else {
    iphey = 8; // probe failed to load — partial credit, not zero
  }

  // ── pixelscan (max 20) ──────────────────────────────────────────────────────
  let pixelscan = 0;
  if (full.pixelscan) {
    pixelscan = full.pixelscan.consistent ? 20 : 4;
    // Each inconsistency signal shaves a little
    pixelscan = Math.max(0, pixelscan - Math.min(8, (full.pixelscan.signals?.length ?? 0) * 2));
  } else {
    pixelscan = 6;
  }

  // ── browserleaks (max 25) ───────────────────────────────────────────────────
  let browserleaks = 0;
  if (full.browserleaks) {
    const bl = full.browserleaks;
    browserleaks += bl.webrtc_leak ? 0 : 10;            // no WebRTC IP leak
    browserleaks += bl.canvas_fingerprint_unique ? 5 : 2; // canvas noise produces a distinct hash
    browserleaks += bl.audio_context_unique ? 5 : 2;     // audio noise produces a distinct hash
    // Realistic font count (real desktop ~20-400; 0 or absurdly high is a tell)
    const fc = bl.font_count ?? 0;
    browserleaks += (fc >= 15 && fc <= 500) ? 5 : 1;
  } else {
    browserleaks = 8;
  }

  // ── TLS / JA4 (max 20) ──────────────────────────────────────────────────────
  let tls = 0;
  if (full.tls) {
    const matched = full.tls.matched_browser;
    if (matched && matched !== 'unknown') tls += 14;     // JA4 matches a known browser
    else tls += 3;
    if (full.tls.tls_version === 'TLS 1.3') tls += 6;     // current TLS version
  } else {
    tls = 6;
  }

  const breakdown: ScoreBreakdown = { iphey, pixelscan, browserleaks, tls };
  const score = Math.max(0, Math.min(100, iphey + pixelscan + browserleaks + tls));
  return { score, breakdown };
}

export async function runStealthScore(profileId: string, proxy?: Proxy | null): Promise<StealthScoreResult> {
  const full = await runFullProbe(profileId, proxy);
  const { score, breakdown } = computeStealthScore(full);
  return {
    profile_id: profileId,
    scored_at: new Date().toISOString(),
    score,
    grade: gradeFor(score),
    breakdown,
    signals: full.risk_signals ?? [],
    probed_via: full.probed_via,
    raw: full,
    error: full.error,
  };
}
