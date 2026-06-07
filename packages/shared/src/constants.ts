export const WARMUP_PHASES = {
  day1: { max_session_min: 10, can_like: false, can_follow: false, can_post: false },
  day2_3: { max_session_min: 15, can_like: true, can_follow: true, can_post: false },
  day4_7: { max_session_min: 20, can_like: true, can_follow: true, can_post: false, story_ok: true },
  day8_14: { max_session_min: 30, can_like: true, can_follow: true, can_post: true, max_posts: 3 },
  ready: { max_session_min: 60, can_like: true, can_follow: true, can_post: true },
} as const;

export const PROXY_HEALTH_INTERVAL_MS = 30 * 60 * 1000;
export const MIN_POST_STAGGER_MS = 12 * 60 * 1000;
export const HEALTH_PROBE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const FEED_SCROLL_DWELL = { p25: 1200, p50: 4000, p75: 11000 };
export const SESSION_WARMUP_MIN = { min: 3, max: 8 };

export const TRUST_TIER_ORDER: Record<string, number> = {
  mobile_carrier: 3,
  residential: 2,
  datacenter: 1,
};

export const IG_MAX_HASHTAGS = 30;
export const YT_UPLOAD_CHUNK_SIZE = 10 * 1024 * 1024;
