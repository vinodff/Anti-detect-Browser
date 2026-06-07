import { pool } from '../db/client';
import { getLatestHealthMetric, listHealthMetrics } from '../db/queries/health';

export type RiskAction = 'none' | 'monitor' | 'slow_down' | 'quarantine' | 'pause';

export interface ShadowbanRiskResult {
  profile_id: string;
  risk_score: number;       // 0–100
  risk_level: 'low' | 'medium' | 'high' | 'critical';
  action: RiskAction;
  signals: RiskSignal[];
  classified_at: string;
}

export interface RiskSignal {
  name: string;
  weight: number;           // contribution to total score (0–100 scale)
  value: string;            // human-readable observed value
}

// Weighted risk signals — each has a maximum contribution to the 0-100 score
const SIGNAL_WEIGHTS = {
  hashtag_invisible:          35,   // shadowban probe failed
  captcha_high:               20,   // ≥2 captchas in 7 days
  checkpoint_present:         20,   // any login checkpoint
  reach_collapsed:            20,   // reach_score dropped >60% vs 30d baseline
  engagement_collapsed:       15,   // engagement_rate dropped >50% vs 30d baseline
  bot_signals_present:        15,   // fingerprint probe flagged bot signals
  creepjs_low:                10,   // creepjs trust score < 50
  webrtc_leak:                10,   // WebRTC IP leak detected
  recent_probe_fail:          10,   // last probe failed
};

export async function classifyShadowbanRisk(profileId: string): Promise<ShadowbanRiskResult> {
  const signals: RiskSignal[] = [];
  let totalScore = 0;

  // --- Latest health metric ---
  const latest = await getLatestHealthMetric(profileId);
  const history = await listHealthMetrics(profileId, 30);

  if (latest) {
    // Hashtag visibility
    if (latest.hashtag_visible === false) {
      signals.push({ name: 'hashtag_invisible', weight: SIGNAL_WEIGHTS.hashtag_invisible, value: 'Post not visible in hashtag feed' });
      totalScore += SIGNAL_WEIGHTS.hashtag_invisible;
    }

    // Captcha count
    if (latest.captcha_count_7d >= 2) {
      const w = latest.captcha_count_7d >= 5 ? SIGNAL_WEIGHTS.captcha_high : SIGNAL_WEIGHTS.captcha_high * 0.6;
      signals.push({ name: 'captcha_high', weight: Math.round(w), value: `${latest.captcha_count_7d} captchas in 7d` });
      totalScore += w;
    }

    // Checkpoint (login challenge)
    if (latest.checkpoint_count_7d > 0) {
      signals.push({ name: 'checkpoint_present', weight: SIGNAL_WEIGHTS.checkpoint_present, value: `${latest.checkpoint_count_7d} login challenges` });
      totalScore += SIGNAL_WEIGHTS.checkpoint_present;
    }

    // Reach collapse: compare to 30-day median
    if (latest.reach_score !== undefined && latest.reach_score !== null && history.length >= 5) {
      const historicReach = history
        .filter((h) => h.reach_score !== undefined && h.reach_score !== null)
        .map((h) => h.reach_score!)
        .sort((a, b) => a - b);
      if (historicReach.length >= 3) {
        const median = historicReach[Math.floor(historicReach.length / 2)]!;
        const drop = (median - latest.reach_score) / Math.max(median, 1);
        if (drop > 0.6) {
          const w = SIGNAL_WEIGHTS.reach_collapsed * Math.min(drop, 1);
          signals.push({ name: 'reach_collapsed', weight: Math.round(w), value: `Reach dropped ${(drop * 100).toFixed(0)}% from 30d median` });
          totalScore += w;
        }
      }
    }

    // Engagement rate collapse
    if (latest.engagement_rate !== undefined && latest.engagement_rate !== null && history.length >= 5) {
      const historicEng = history
        .filter((h) => h.engagement_rate !== undefined && h.engagement_rate !== null)
        .map((h) => h.engagement_rate!)
        .sort((a, b) => a - b);
      if (historicEng.length >= 3) {
        const median = historicEng[Math.floor(historicEng.length / 2)]!;
        const drop = (median - latest.engagement_rate) / Math.max(median, 0.001);
        if (drop > 0.5) {
          const w = SIGNAL_WEIGHTS.engagement_collapsed * Math.min(drop, 1);
          signals.push({ name: 'engagement_collapsed', weight: Math.round(w), value: `Engagement dropped ${(drop * 100).toFixed(0)}% from 30d median` });
          totalScore += w;
        }
      }
    }
  }

  // --- Latest fingerprint/full probe results ---
  const { rows: probeRows } = await pool.query<{
    probe_type: string;
    passed: boolean;
    details: Record<string, unknown>;
    timestamp: string;
  }>(
    `SELECT probe_type, passed, details, timestamp FROM probe_results
     WHERE profile_id = $1 ORDER BY timestamp DESC LIMIT 10`,
    [profileId]
  );

  const latestByType: Record<string, typeof probeRows[0]> = {};
  for (const row of probeRows) {
    if (!latestByType[row.probe_type]) latestByType[row.probe_type] = row;
  }

  // Fingerprint probe signals
  const fpProbe = latestByType['fingerprint'];
  if (fpProbe) {
    const details = fpProbe.details as {
      bot_signals?: string[];
      webrtc_leak?: boolean;
      creepjs_trust_score?: number | null;
    };
    const botSignals = details.bot_signals ?? [];

    if (botSignals.length > 0) {
      signals.push({ name: 'bot_signals_present', weight: SIGNAL_WEIGHTS.bot_signals_present, value: botSignals.slice(0, 3).join(', ') });
      totalScore += SIGNAL_WEIGHTS.bot_signals_present;
    }

    if (details.webrtc_leak) {
      signals.push({ name: 'webrtc_leak', weight: SIGNAL_WEIGHTS.webrtc_leak, value: 'WebRTC IP leak detected' });
      totalScore += SIGNAL_WEIGHTS.webrtc_leak;
    }

    if (details.creepjs_trust_score !== null && details.creepjs_trust_score !== undefined && details.creepjs_trust_score < 50) {
      signals.push({ name: 'creepjs_low', weight: SIGNAL_WEIGHTS.creepjs_low, value: `CreepJS trust: ${details.creepjs_trust_score.toFixed(1)}%` });
      totalScore += SIGNAL_WEIGHTS.creepjs_low;
    }
  }

  // Recent probe failure
  const recentProbe = probeRows[0];
  if (recentProbe && !recentProbe.passed) {
    signals.push({ name: 'recent_probe_fail', weight: SIGNAL_WEIGHTS.recent_probe_fail, value: `Last ${recentProbe.probe_type} probe failed` });
    totalScore += SIGNAL_WEIGHTS.recent_probe_fail;
  }

  const score = Math.min(Math.round(totalScore), 100);

  // Risk level thresholds
  let risk_level: ShadowbanRiskResult['risk_level'];
  let action: RiskAction;

  if (score >= 70) {
    risk_level = 'critical';
    action = 'quarantine';
  } else if (score >= 45) {
    risk_level = 'high';
    action = 'slow_down';
  } else if (score >= 20) {
    risk_level = 'medium';
    action = 'monitor';
  } else {
    risk_level = 'low';
    action = 'none';
  }

  return {
    profile_id: profileId,
    risk_score: score,
    risk_level,
    action,
    signals,
    classified_at: new Date().toISOString(),
  };
}

// Classify all profiles and return a portfolio-wide risk summary
export async function classifyPortfolioRisk(): Promise<ShadowbanRiskResult[]> {
  const { rows: profiles } = await pool.query<{ id: string }>('SELECT id FROM profiles WHERE status != $1', ['banned']);
  const results: ShadowbanRiskResult[] = [];
  for (const p of profiles) {
    results.push(await classifyShadowbanRisk(p.id));
  }
  return results.sort((a, b) => b.risk_score - a.risk_score);
}
