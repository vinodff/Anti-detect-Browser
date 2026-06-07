export type HealthStatus = 'healthy' | 'watch' | 'shadowbanned' | 'unknown';

export interface HealthMetric {
  id: string;
  profile_id: string;
  timestamp: string;
  reach_score?: number;
  engagement_rate?: number;
  hashtag_visible: boolean | null;
  captcha_count_7d: number;
  checkpoint_count_7d: number;
  status: HealthStatus;
  notes?: string;
}

export interface ProbeResult {
  profile_id: string;
  probe_type: 'hashtag_reach' | 'engagement_drift' | 'login_challenge' | 'fingerprint_check';
  passed: boolean;
  details: Record<string, unknown>;
  timestamp: string;
}
