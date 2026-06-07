import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';
import { FEED_SCROLL_DWELL } from '@ghoststack/shared';

function gaussianRandom(mean: number, std: number): number {
  const u1 = Math.random();
  const u2 = Math.random();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return mean + z * std;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function sampleDwellTime(): number {
  // Empirical feed dwell: p25=1.2s, p50=4s, p75=11s — log-normal distribution
  const r = Math.random();
  if (r < 0.25) return gaussianRandom(FEED_SCROLL_DWELL.p25, 400);
  if (r < 0.75) return gaussianRandom(FEED_SCROLL_DWELL.p50, 1500);
  return gaussianRandom(FEED_SCROLL_DWELL.p75, 3000);
}

export async function scrollFeed(
  page: Page,
  durationMs: number,
  personality: PersonalityVector
): Promise<void> {
  const start = Date.now();
  let totalScrolled = 0;

  while (Date.now() - start < durationMs) {
    // Scroll delta: based on personality scroll velocity, with randomness
    const pixelsPerSecond = gaussianRandom(
      personality.scroll_velocity_p50_pxs,
      personality.scroll_velocity_p50_pxs * 0.3
    );
    const delta = Math.max(80, Math.floor(pixelsPerSecond * 0.2 + gaussianRandom(0, 40)));

    await page.evaluate((d) => window.scrollBy({ top: d, behavior: 'smooth' }), delta);
    totalScrolled += delta;

    // Dwell time on current content
    const dwell = sampleDwellTime();
    await sleep(Math.min(dwell, durationMs - (Date.now() - start)));

    // 20% chance of scrolling back up slightly (re-reading)
    if (Math.random() < 0.2) {
      const upDelta = Math.floor(gaussianRandom(200, 80));
      await page.evaluate((d) => window.scrollBy({ top: -d, behavior: 'smooth' }), upDelta);
      await sleep(gaussianRandom(1500, 500));
    }

    // 15% chance of hovering over an element (simulating reading intent)
    if (Math.random() < 0.15) {
      const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
      await page.mouse.move(
        Math.floor(viewport.width * 0.3 + Math.random() * viewport.width * 0.4),
        Math.floor(viewport.height * 0.3 + Math.random() * viewport.height * 0.4)
      );
      await sleep(gaussianRandom(800, 300));
    }

    if (Date.now() - start >= durationMs) break;
  }
}

export async function watchVideo(page: Page, durationMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < durationMs) {
    // Occasional micro-mouse-move to show presence
    if (Math.random() < 0.3) {
      const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
      await page.mouse.move(
        Math.floor(viewport.width * 0.2 + Math.random() * viewport.width * 0.6),
        Math.floor(viewport.height * 0.2 + Math.random() * viewport.height * 0.6)
      );
    }
    const remaining = durationMs - (Date.now() - start);
    await sleep(Math.min(3000 + Math.random() * 5000, remaining));
  }
}
