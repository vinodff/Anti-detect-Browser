import type { Page } from 'playwright';
import type { Profile } from '@ghoststack/shared';
import { SESSION_WARMUP_MIN } from '@ghoststack/shared';
import { scrollFeed, watchVideo } from './scroll';
import { clickElement } from './mouse';
import type { BrowserSession } from '../browser/camoufox';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function gaussianRandom(mean: number, std: number): number {
  const u1 = Math.random();
  const u2 = Math.random();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return mean + z * std;
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

async function tryLike(page: Page): Promise<void> {
  const likeSelectors = [
    'svg[aria-label="Like"]',
    '[aria-label="Like"]',
    'button[aria-label*="like" i]',
  ];
  for (const sel of likeSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible().catch(() => false)) {
      await clickElement(page, sel);
      await sleep(gaussianRandom(800, 300));
      return;
    }
  }
}

export async function runWarmupSession(
  page: Page,
  profile: Profile,
  platform: 'instagram' | 'youtube'
): Promise<void> {
  const homeUrl = platform === 'instagram'
    ? 'https://www.instagram.com/'
    : 'https://www.youtube.com/';

  // Navigate to platform
  await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(gaussianRandom(2500, 800)); // human reaction after page load

  // Pre-action feed scroll (3–8 min range from constants)
  const preBrowseMs =
    randomBetween(SESSION_WARMUP_MIN.min, SESSION_WARMUP_MIN.max) * 60 * 1000;
  await scrollFeed(page, preBrowseMs, profile.personality);

  // Conditional actions based on warmup phase
  const phase = profile.warmup_phase;

  if (['day2_3', 'day4_7', 'day8_14', 'ready'].includes(phase)) {
    // Like 0–3 posts
    const likeCount = Math.floor(randomBetween(0, 3));
    for (let i = 0; i < likeCount; i++) {
      await tryLike(page);
      await sleep(gaussianRandom(5000, 2000));
    }
  }

  // Watch 1–2 short videos
  if (platform === 'youtube') {
    const shortCount = Math.floor(randomBetween(1, 3));
    for (let i = 0; i < shortCount; i++) {
      await watchVideo(page, gaussianRandom(12000, 4000));
      await sleep(gaussianRandom(2000, 600));
    }
  }

  // 30% chance of visiting a random profile to simulate organic browsing
  if (Math.random() < 0.3 && platform === 'instagram') {
    try {
      // Click a random account from the current feed
      const accountLinks = page.locator('a[href^="/"][href$="/"]').filter({ hasNot: page.locator('[href="/"]') });
      const count = await accountLinks.count().catch(() => 0);
      if (count > 0) {
        const idx = Math.floor(Math.random() * Math.min(count, 5));
        const link = accountLinks.nth(idx);
        const href = await link.getAttribute('href').catch(() => null);
        if (href && href !== '/' && !href.includes('/explore') && !href.includes('/reel')) {
          await page.goto(`https://www.instagram.com${href}`, {
            waitUntil: 'domcontentloaded',
            timeout: 15000,
          });
          await sleep(gaussianRandom(8000, 3000));
          // Scroll through a few posts
          await scrollFeed(page, gaussianRandom(15000, 5000), profile.personality);
          // Navigate back to home
          await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
          await sleep(gaussianRandom(2000, 600));
        }
      }
    } catch {
      // Non-fatal: profile visit is best-effort
    }
  }
}

export async function runBehaviorSession(
  session: BrowserSession,
  profile: Profile,
  action: () => Promise<void>
): Promise<void> {
  // Pre-action warmup
  await runWarmupSession(session.page, profile, profile.platform);

  // Execute the actual action
  await action();

  // Post-action browse (2–4 more minutes)
  const postBrowseMs = randomBetween(2, 4) * 60 * 1000;
  await scrollFeed(session.page, postBrowseMs, profile.personality);
}
