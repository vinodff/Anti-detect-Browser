import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';

// Adjacent keys on a QWERTY keyboard for typo simulation
const ADJACENT_KEYS: Record<string, string[]> = {
  q: ['w', 'a'], w: ['q', 'e', 's'], e: ['w', 'r', 'd'], r: ['e', 't', 'f'],
  t: ['r', 'y', 'g'], y: ['t', 'u', 'h'], u: ['y', 'i', 'j'], i: ['u', 'o', 'k'],
  o: ['i', 'p', 'l'], p: ['o', 'l'], a: ['q', 's', 'z'], s: ['a', 'd', 'w', 'x'],
  d: ['s', 'f', 'e', 'c'], f: ['d', 'g', 'r', 'v'], g: ['f', 'h', 't', 'b'],
  h: ['g', 'j', 'y', 'n'], j: ['h', 'k', 'u', 'm'], k: ['j', 'l', 'i'],
  l: ['k', 'o', 'p'], z: ['a', 'x'], x: ['z', 'c', 's'], c: ['x', 'v', 'd'],
  v: ['c', 'b', 'f'], b: ['v', 'n', 'g'], n: ['b', 'm', 'h'], m: ['n', 'j'],
};

function gaussianRandom(mean: number, std: number): number {
  const u1 = Math.random();
  const u2 = Math.random();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return mean + z * std;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function charDelay(char: string, wpm: number): number {
  // Average ms per character at given WPM (5 chars/word)
  const avgMs = 60000 / (wpm * 5);
  // Uppercase and special chars take slightly longer
  const multiplier = /[A-Z!@#$%^&*()_+=]/.test(char) ? 1.3 : 1.0;
  return gaussianRandom(avgMs * multiplier, avgMs * 0.3);
}

function shouldMakeTypo(errorRate: number): boolean {
  return Math.random() < errorRate;
}

function getAdjacentKey(char: string): string {
  const lc = char.toLowerCase();
  const neighbors = ADJACENT_KEYS[lc];
  if (!neighbors || neighbors.length === 0) return char;
  return neighbors[Math.floor(Math.random() * neighbors.length)] ?? char;
}

export async function typeText(
  page: Page,
  text: string,
  personality: PersonalityVector
): Promise<void> {
  let charsSinceThinkingPause = 0;
  const thinkingPauseEvery = Math.floor(gaussianRandom(20, 6));

  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    const delay = charDelay(char, personality.typing_speed_wpm);

    // Occasional thinking pause
    charsSinceThinkingPause++;
    if (charsSinceThinkingPause >= thinkingPauseEvery) {
      await sleep(gaussianRandom(800, 400));
      charsSinceThinkingPause = 0;
    }

    // Typo simulation
    if (shouldMakeTypo(personality.typing_error_rate) && /[a-zA-Z]/.test(char)) {
      const wrongKey = getAdjacentKey(char);
      await page.keyboard.type(wrongKey, { delay: delay });
      await sleep(gaussianRandom(300, 100)); // notice the mistake
      await page.keyboard.press('Backspace');
      await sleep(gaussianRandom(150, 50));
    }

    // Handle newlines
    if (char === '\n') {
      await page.keyboard.press('Enter');
    } else {
      await page.keyboard.type(char, { delay: delay });
    }
  }
}

export async function pressKey(
  page: Page,
  key: string,
  holdMs?: number
): Promise<void> {
  await page.keyboard.down(key);
  if (holdMs) await sleep(holdMs);
  await page.keyboard.up(key);
}
