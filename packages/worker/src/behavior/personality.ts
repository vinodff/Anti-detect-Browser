import type { PersonalityVector, EngagementStyle } from '@ghoststack/shared';
import crypto from 'node:crypto';

// Seeded RNG using xorshift32 — deterministic per profile so personality
// stays consistent across worker restarts. Non-deterministic personality
// is itself a fingerprint signal: same "user" should always type at
// roughly the same speed, scroll at the same velocity, etc.
export function makeRng(seedStr: string | undefined): () => number {
  if (!seedStr) return Math.random;
  // Convert string seed to 32-bit int via SHA-256 (first 4 bytes)
  const hash = crypto.createHash('sha256').update(seedStr).digest();
  let state = hash.readUInt32BE(0) | 0;
  if (state === 0) state = 1; // xorshift32 fails on zero state
  return (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 0xffffffff) / 0xffffffff;
  };
}

// Per-profile RNG cache — same profileId always returns the SAME generator
// instance, so call sequences stay deterministic. Mouse/scroll/keyboard pull
// `getProfileRng(profileId)` instead of raw Math.random.
const _profileRngs = new Map<string, () => number>();
export function getProfileRng(profileId: string | undefined): () => number {
  if (!profileId) return Math.random;
  let r = _profileRngs.get(profileId);
  if (!r) {
    r = makeRng(profileId);
    _profileRngs.set(profileId, r);
  }
  return r;
}

function gaussianRandom(rng: () => number, mean: number, std: number): number {
  const u1 = rng() || 0.0001;
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return mean + z * std;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function weightedChoice<T>(rng: () => number, choices: T[], weights: number[]): T {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < choices.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return choices[i]!;
  }
  return choices[choices.length - 1]!;
}

export function samplePersonality(profileId?: string): PersonalityVector {
  const rng = makeRng(profileId);
  const _gauss = (m: number, s: number): number => gaussianRandom(rng, m, s);
  const engagementStyle = weightedChoice<EngagementStyle>(
    rng,
    ['lurker', 'chatty', 'power_user'],
    [0.4, 0.35, 0.25]
  );

  // Peak activity window — evening-biased
  const peakStart = clamp(Math.floor(_gauss(20, 1.5)), 17, 23);
  const peakHours = [
    ((peakStart - 1 + 24) % 24),
    peakStart % 24,
    ((peakStart + 1) % 24),
  ];

  const quietStart = clamp(Math.floor(_gauss(2, 1)), 0, 6);
  const quietHours = Array.from({ length: 5 }, (_, i) => ((quietStart + i) % 24));

  // Hashtag count distribution — realistic spread
  const baseCount = clamp(Math.floor(_gauss(8, 4)), 3, 20);
  const hashtagDist = Array.from({ length: 5 }, () =>
    clamp(Math.floor(_gauss(baseCount, 3)), 1, 30)
  ).sort((a, b) => a - b);

  return {
    typing_speed_wpm: clamp(Math.round(_gauss(45, 12)), 20, 90),
    typing_error_rate: clamp(
      Math.exp(_gauss(-3.5, 0.5)), // lognormal
      0.005,
      0.08
    ),
    scroll_velocity_p50_pxs: clamp(Math.round(_gauss(1100, 300)), 400, 2500),
    scroll_dwell_p50_ms: clamp(Math.round(_gauss(1800, 600)), 600, 8000),
    session_length_p50_min: clamp(Math.round(_gauss(14, 5)), 5, 45),
    peak_hours: peakHours,
    quiet_hours: quietHours,
    engagement_style: engagementStyle,
    emoji_use_rate: clamp(_gauss(0.35, 0.15), 0, 0.9),
    hashtag_count_distribution: hashtagDist,
  };
}

export function isActiveTime(personality: PersonalityVector, timezone: string): boolean {
  const now = new Date();
  const localHour = parseInt(
    new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: timezone })
      .format(now)
  );
  return !personality.quiet_hours.includes(localHour);
}
