import type { PersonaArchetype, PersonaContract, Platform } from '@ghoststack/shared';

// Trust Framework §5 — Persona Contract generator.
// Each archetype is a coherent character template. The generator picks an
// archetype, samples within its allowed parameters, and freezes the result.
// The contract cannot be edited after creation — only the persona dies, not
// the contract.

interface ArchetypeTemplate {
  niche_pool: string[];
  voice: {
    tone: PersonaContract['voice']['tone'];
    emoji_lexicon: string[];
    forbidden_topics: string[];
  };
  cadence_range: {
    posts_per_week: [number, number];
    reels_share: [number, number];
  };
  risk_profile: 'conservative' | 'moderate' | 'active';
}

const ARCHETYPES: Record<PersonaArchetype, ArchetypeTemplate> = {
  food_creator: {
    niche_pool: ['south_indian_cooking', 'street_food', 'healthy_recipes', 'biryani_specialist', 'vegan_cooking', 'baking', 'desi_fusion'],
    voice: {
      tone: 'warm_casual',
      emoji_lexicon: ['🌶', '🍛', '🥥', '✨', '🥘', '🍲', '🔥', '😋'],
      forbidden_topics: ['politics', 'religion', 'celebrity_gossip', 'health_advice'],
    },
    cadence_range: { posts_per_week: [3, 5], reels_share: [0.4, 0.7] },
    risk_profile: 'moderate',
  },
  fitness_motivator: {
    niche_pool: ['home_workouts', 'yoga', 'weight_training', 'running', 'hiit', 'flexibility'],
    voice: {
      tone: 'inspirational',
      emoji_lexicon: ['💪', '🔥', '🏋', '✨', '🎯', '💯'],
      forbidden_topics: ['politics', 'medical_advice', 'extreme_diets', 'religion'],
    },
    cadence_range: { posts_per_week: [4, 6], reels_share: [0.5, 0.8] },
    risk_profile: 'active',
  },
  travel_storyteller: {
    niche_pool: ['budget_travel', 'india_destinations', 'solo_travel', 'food_tourism', 'hidden_gems', 'mountain_treks'],
    voice: {
      tone: 'warm_casual',
      emoji_lexicon: ['✈', '🌍', '📸', '🎒', '🏔', '🌅', '✨'],
      forbidden_topics: ['politics', 'religion', 'partisan_geography'],
    },
    cadence_range: { posts_per_week: [2, 4], reels_share: [0.5, 0.8] },
    risk_profile: 'conservative',
  },
  tech_reviewer: {
    niche_pool: ['phone_reviews', 'gadget_unboxing', 'productivity_apps', 'pc_builds', 'ai_tools'],
    voice: {
      tone: 'professional',
      emoji_lexicon: ['📱', '💻', '⚡', '🔥', '✨', '🎮'],
      forbidden_topics: ['politics', 'religion', 'celebrity_gossip', 'crypto_pumping'],
    },
    cadence_range: { posts_per_week: [3, 5], reels_share: [0.3, 0.6] },
    risk_profile: 'moderate',
  },
  fashion_curator: {
    niche_pool: ['streetwear', 'ethnic_wear', 'sustainable_fashion', 'budget_fashion', 'mens_style'],
    voice: {
      tone: 'playful',
      emoji_lexicon: ['👗', '✨', '💫', '🔥', '👜', '💖'],
      forbidden_topics: ['politics', 'religion', 'body_shaming', 'celebrity_gossip'],
    },
    cadence_range: { posts_per_week: [4, 7], reels_share: [0.6, 0.9] },
    risk_profile: 'active',
  },
  music_enthusiast: {
    niche_pool: ['indie_music', 'bollywood_hits', 'lofi_beats', 'classical_fusion', 'music_theory', 'live_covers'],
    voice: {
      tone: 'warm_casual',
      emoji_lexicon: ['🎵', '🎶', '🎸', '🎤', '🔊', '✨'],
      forbidden_topics: ['politics', 'religion', 'piracy_promotion', 'artist_gossip'],
    },
    cadence_range: { posts_per_week: [3, 5], reels_share: [0.7, 0.95] },
    risk_profile: 'moderate',
  },
  comedy_creator: {
    niche_pool: ['observational', 'desi_humor', 'workplace_comedy', 'family_skits', 'self_deprecating'],
    voice: {
      tone: 'playful',
      emoji_lexicon: ['😂', '🤣', '😅', '💀', '🙃', '✨'],
      forbidden_topics: ['politics', 'religion', 'race_jokes', 'punching_down'],
    },
    cadence_range: { posts_per_week: [3, 6], reels_share: [0.85, 1.0] },
    risk_profile: 'active',
  },
  beauty_creator: {
    niche_pool: ['skincare_routines', 'makeup_tutorials', 'natural_remedies', 'hair_care', 'budget_beauty'],
    voice: {
      tone: 'warm_casual',
      emoji_lexicon: ['💄', '✨', '💖', '🌸', '💫', '🥥'],
      forbidden_topics: ['politics', 'religion', 'medical_advice', 'colorism'],
    },
    cadence_range: { posts_per_week: [4, 6], reels_share: [0.6, 0.85] },
    risk_profile: 'moderate',
  },
  photography_creator: {
    niche_pool: ['street_photography', 'portrait', 'landscape', 'phone_photography', 'editing_tips'],
    voice: {
      tone: 'professional',
      emoji_lexicon: ['📷', '📸', '🌅', '✨', '🎞', '🖼'],
      forbidden_topics: ['politics', 'religion', 'celebrity_gossip'],
    },
    cadence_range: { posts_per_week: [3, 5], reels_share: [0.3, 0.5] },
    risk_profile: 'conservative',
  },
  lifestyle_vlogger: {
    niche_pool: ['daily_vlogs', 'productivity', 'home_decor', 'wellness', 'minimalism'],
    voice: {
      tone: 'warm_casual',
      emoji_lexicon: ['☀', '🌿', '✨', '💫', '🌸', '🍃'],
      forbidden_topics: ['politics', 'religion', 'medical_advice', 'celebrity_gossip'],
    },
    cadence_range: { posts_per_week: [3, 5], reels_share: [0.5, 0.7] },
    risk_profile: 'moderate',
  },
  educational_creator: {
    niche_pool: ['science_explainers', 'history_facts', 'language_learning', 'study_tips', 'career_advice'],
    voice: {
      tone: 'professional',
      emoji_lexicon: ['📚', '🎓', '💡', '🔬', '✨', '🧠'],
      forbidden_topics: ['politics', 'religion', 'medical_advice', 'misinformation'],
    },
    cadence_range: { posts_per_week: [3, 5], reels_share: [0.5, 0.7] },
    risk_profile: 'conservative',
  },
  gaming_creator: {
    niche_pool: ['mobile_gaming', 'pc_gaming', 'game_reviews', 'esports_commentary', 'speedruns'],
    voice: {
      tone: 'playful',
      emoji_lexicon: ['🎮', '🕹', '🔥', '⚡', '💀', '🏆'],
      forbidden_topics: ['politics', 'religion', 'toxic_behavior', 'doxxing'],
    },
    cadence_range: { posts_per_week: [4, 7], reels_share: [0.6, 0.9] },
    risk_profile: 'active',
  },
};

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

function randBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

// Choose an archetype that balances the portfolio. Caller passes existing
// archetypes so we can avoid clustering (Trust Framework §9 — no two
// accounts should share the same archetype if avoidable).
export function selectArchetypeForPortfolio(
  platform: Platform,
  existingArchetypes: PersonaArchetype[]
): PersonaArchetype {
  const all = Object.keys(ARCHETYPES) as PersonaArchetype[];
  // Filter for platform fit (gaming/tech work better on YouTube; beauty/fashion on IG)
  const platformFit: Record<Platform, PersonaArchetype[]> = {
    instagram: ['food_creator', 'fashion_curator', 'beauty_creator', 'photography_creator', 'lifestyle_vlogger', 'fitness_motivator', 'travel_storyteller'],
    youtube: ['tech_reviewer', 'gaming_creator', 'educational_creator', 'comedy_creator', 'music_enthusiast', 'fitness_motivator', 'travel_storyteller'],
  };
  const preferred = platformFit[platform] ?? all;
  // Pick the first archetype from preferred that isn't already in the portfolio
  const unused = preferred.filter((a) => !existingArchetypes.includes(a));
  if (unused.length > 0) return pickRandom(unused);
  // All archetypes used — pick any platform-appropriate one
  return pickRandom(preferred);
}

export function generatePersonaContract(options: {
  archetype: PersonaArchetype;
  geoCountry: string;
  platform: Platform;
}): PersonaContract {
  const template = ARCHETYPES[options.archetype];

  // Pick 1 primary niche + 1-2 secondary
  const primary = pickRandom(template.niche_pool);
  const secondaryPool = template.niche_pool.filter((n) => n !== primary);
  const secondaryCount = Math.floor(randBetween(1, 3));
  const secondary: string[] = [];
  for (let i = 0; i < secondaryCount && i < secondaryPool.length; i++) {
    const pick = pickRandom(secondaryPool.filter((n) => !secondary.includes(n)));
    if (pick) secondary.push(pick);
  }

  // Language by geo
  const langMap: Record<string, string[]> = {
    IN: pickRandom([['en', 'hi'], ['en', 'te'], ['en', 'ta'], ['en', 'kn'], ['en']]),
    US: ['en'],
    GB: ['en'],
    ID: ['id', 'en'],
    BR: ['pt'],
  } as Record<string, string[]>;
  const languages: string[] = (langMap[options.geoCountry] as string[] | undefined) ?? ['en'];
  const codeSwitchRate = languages.length > 1 ? randBetween(0.15, 0.45) : 0;

  // Cadence sampling within archetype's range
  const postsPerWeek = Math.round(randBetween(template.cadence_range.posts_per_week[0], template.cadence_range.posts_per_week[1]));
  const reelsShare = Math.round(randBetween(template.cadence_range.reels_share[0], template.cadence_range.reels_share[1]) * 100) / 100;

  // Peak hours: evening-biased for IN, varied otherwise
  const peakCenter = Math.floor(randBetween(19, 22)); // 7-10pm
  const peakHours = [
    (peakCenter - 1 + 24) % 24,
    peakCenter % 24,
    (peakCenter + 1) % 24,
  ];
  // Blackout = sleep window
  const blackoutStart = Math.floor(randBetween(1, 3));
  const blackoutHours = Array.from({ length: 5 }, (_, i) => (blackoutStart + i) % 24);

  // Off day — usually weekend, sometimes mid-week
  const offDay = Math.random() < 0.7
    ? (pickRandom([0, 6]) as 0 | 6)            // Sun or Sat
    : (pickRandom([1, 2, 3, 4]) as 1 | 2 | 3 | 4);

  // Risk tolerance by archetype's risk_profile
  const riskBudgets = {
    conservative: { daily_action_budget: 15, max_per_min: 1, max_per_hour: 8 },
    moderate: { daily_action_budget: 25, max_per_min: 2, max_per_hour: 12 },
    active: { daily_action_budget: 40, max_per_min: 3, max_per_hour: 18 },
  };
  const risk = riskBudgets[template.risk_profile];

  // Graph policy follows the risk profile
  const followsBase = template.risk_profile === 'active' ? 3 : template.risk_profile === 'moderate' ? 2 : 1;

  return {
    archetype: options.archetype,
    niche_primary: primary,
    niche_secondary: secondary,
    voice: {
      tone: template.voice.tone,
      languages,
      code_switch_rate: Math.round(codeSwitchRate * 100) / 100,
      emoji_lexicon: template.voice.emoji_lexicon,
      forbidden_topics: template.voice.forbidden_topics,
    },
    cadence: {
      posts_per_week: postsPerWeek,
      reels_share: reelsShare,
      stories_per_day_min: 1,
      stories_per_day_max: template.risk_profile === 'active' ? 4 : 3,
      peak_post_hours: peakHours,
      blackout_hours: blackoutHours,
      weekly_off_day: offDay,
    },
    graph_policy: {
      follow_to_follower_ratio_max: 1.5,
      follows_per_day_min: 0,
      follows_per_day_max: followsBase + 2,
      unfollows_per_day_min: 0,
      unfollows_per_day_max: 2,
      portfolio_isolation: true,
    },
    content_policy: {
      perceptual_uniqueness_required: true,
      caption_lexical_distance_min: 0.6,
      cross_account_atomization_required: true,
      audio_replacement_required_for_reposts: true,
    },
    risk_tolerance: {
      daily_action_budget: risk.daily_action_budget,
      max_consecutive_actions_per_minute: risk.max_per_min,
      max_consecutive_actions_per_hour: risk.max_per_hour,
    },
    frozen_at: new Date().toISOString(),
  };
}

// Enforcement: validate a proposed action against the contract.
// Returns { allowed: false, reason } if it violates the persona.
export interface ContractValidationResult {
  allowed: boolean;
  reason?: string;
  warnings: string[];
}

export function validatePostAgainstContract(
  contract: PersonaContract,
  proposed: {
    post_type: 'feed' | 'reel' | 'story' | 'short' | 'video';
    caption?: string;
    scheduled_at: string;
    weekly_posts_already: number;
  }
): ContractValidationResult {
  const warnings: string[] = [];

  // 1. Forbidden topics in caption (literal keyword check; ethical layer #5 does LLM check)
  if (proposed.caption) {
    const lowered = proposed.caption.toLowerCase();
    const hitTopic = contract.voice.forbidden_topics.find((topic) => {
      const keywords: Record<string, string[]> = {
        politics: ['modi', 'rahul', 'bjp', 'congress', 'election', 'vote'],
        religion: ['hindu', 'muslim', 'christian', 'temple', 'mosque', 'church'],
        celebrity_gossip: ['kardashian', 'affair', 'breakup', 'rumor'],
        medical_advice: ['cure', 'medicine', 'doctor said', 'prescription'],
        crypto_pumping: ['to the moon', 'buy now', '100x', 'pump'],
      };
      const kw = keywords[topic] ?? [topic.toLowerCase()];
      return kw.some((k) => lowered.includes(k));
    });
    if (hitTopic) {
      return {
        allowed: false,
        reason: `Caption mentions "${hitTopic}" — forbidden topic for this persona's archetype.`,
        warnings,
      };
    }
  }

  // 2. Cadence — weekly post cap
  if (proposed.weekly_posts_already >= contract.cadence.posts_per_week) {
    return {
      allowed: false,
      reason: `Weekly post cap reached (${proposed.weekly_posts_already}/${contract.cadence.posts_per_week}). This persona posts at a sustainable rhythm.`,
      warnings,
    };
  }

  // 3. Blackout hours check — converts UTC to IST (UTC+5:30) with minute-accurate math
  const scheduledDate = new Date(proposed.scheduled_at);
  const totalMinutes = scheduledDate.getUTCHours() * 60 + scheduledDate.getUTCMinutes() + 5 * 60 + 30;
  const localHour = Math.floor(totalMinutes / 60) % 24;
  if (contract.cadence.blackout_hours.includes(localHour)) {
    warnings.push(`Scheduled during blackout hour ${localHour}:00 — will be shifted by circadian enforcer.`);
  }

  // 4. Off-day check
  const localDay = scheduledDate.getUTCDay(); // 0=Sun
  if (localDay === contract.cadence.weekly_off_day) {
    warnings.push(`Scheduled on persona's off-day — consider rescheduling for authenticity.`);
  }

  // 5. Reel/feed ratio drift — only warning, not block
  // (caller can decide whether to enforce)

  return { allowed: true, warnings };
}
