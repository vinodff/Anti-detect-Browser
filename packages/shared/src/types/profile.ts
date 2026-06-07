export type Platform = 'instagram' | 'youtube';
// Legacy warmup phases — kept for backward compatibility with existing data.
// New code should use LifecyclePhase (Trust Framework §4).
export type WarmupPhase = 'day1' | 'day2_3' | 'day4_7' | 'day8_14' | 'ready';

// Trust Framework §4 — 7-phase lifecycle. Promotion requires meeting hard
// gates; demotion is one-way (any incident drops to Probation regardless
// of current phase).
export type LifecyclePhase =
  | 'seed'           // 0-1d: account created, no login yet
  | 'born'           // 1-3d: first logins, read-only
  | 'warming'        // 3-14d: scrolling, stories, search; no posts
  | 'establishing'   // 14-30d: first posts (stories first, then feed)
  | 'active'         // 30-60d: normal cadence, Reels enabled
  | 'mature'         // 60-180d: full feature set, monetization eligible
  | 'steward';       // 180d+: crown jewel, indefinite
export type EngagementStyle = 'lurker' | 'chatty' | 'power_user';
export type ProfileStatus = 'active' | 'paused' | 'banned' | 'warming' | 'quarantined';

export interface PersonalityVector {
  typing_speed_wpm: number;
  typing_error_rate: number;
  scroll_velocity_p50_pxs: number;
  scroll_dwell_p50_ms: number;
  session_length_p50_min: number;
  peak_hours: number[];
  quiet_hours: number[];
  engagement_style: EngagementStyle;
  emoji_use_rate: number;
  hashtag_count_distribution: number[];
}

export interface FingerprintConfig {
  userAgent: string;
  platform: string;
  hardwareConcurrency: number;
  deviceMemory: number;
  languages: string[];
  screenWidth: number;
  screenHeight: number;
  colorDepth: number;
  pixelRatio: number;
  webglVendor: string;
  webglRenderer: string;
  timezone: string;
  locale: string;
  canvasNoiseSeed: number;
  audioNoiseSeed: number;
  fonts: string[];
}

// Trust Framework §5 — frozen-at-creation contract that constrains every action
export type PersonaArchetype =
  | 'food_creator'
  | 'fitness_motivator'
  | 'travel_storyteller'
  | 'tech_reviewer'
  | 'fashion_curator'
  | 'music_enthusiast'
  | 'comedy_creator'
  | 'beauty_creator'
  | 'photography_creator'
  | 'lifestyle_vlogger'
  | 'educational_creator'
  | 'gaming_creator';

export interface PersonaContract {
  archetype: PersonaArchetype;
  niche_primary: string;
  niche_secondary: string[];
  voice: {
    tone: 'warm_casual' | 'professional' | 'playful' | 'edgy' | 'inspirational';
    languages: string[];                  // ISO 639-1 codes
    code_switch_rate: number;             // 0–1
    emoji_lexicon: string[];
    forbidden_topics: string[];           // hard ethical lines per persona
  };
  cadence: {
    posts_per_week: number;
    reels_share: number;                  // 0–1: fraction of posts that are Reels
    stories_per_day_min: number;
    stories_per_day_max: number;
    peak_post_hours: number[];            // 0–23 local
    blackout_hours: number[];             // 0–23 local
    weekly_off_day: 0 | 1 | 2 | 3 | 4 | 5 | 6;  // Sun=0
  };
  graph_policy: {
    follow_to_follower_ratio_max: number;
    follows_per_day_min: number;
    follows_per_day_max: number;
    unfollows_per_day_min: number;
    unfollows_per_day_max: number;
    portfolio_isolation: true;            // hard-coded true — non-negotiable
  };
  content_policy: {
    perceptual_uniqueness_required: true;
    caption_lexical_distance_min: number; // Jaccard similarity threshold
    cross_account_atomization_required: true;
    audio_replacement_required_for_reposts: true;
  };
  risk_tolerance: {
    daily_action_budget: number;
    max_consecutive_actions_per_minute: number;
    max_consecutive_actions_per_hour: number;
  };
  frozen_at: string;                      // ISO timestamp — contract locked at creation
}

export interface Profile {
  id: string;
  name: string;
  platform: Platform;
  handle?: string;
  proxy_id?: string;
  status: ProfileStatus;
  warmup_phase: WarmupPhase;
  created_at: string;
  last_active_at?: string;
  geo_country: string;
  geo_city: string;
  os_family: string;
  personality: PersonalityVector;
  fingerprint: FingerprintConfig;
  persona_contract?: PersonaContract;     // Trust Framework §5
  profile_dir: string;
  account_age_days: number;
}

export interface CreateProfileInput {
  name: string;
  platform: Platform;
  handle?: string;
  proxy_id?: string;
  geo_country: string;
  geo_city: string;
  os_family: 'windows' | 'macos' | 'linux' | 'android' | 'ios';
}
