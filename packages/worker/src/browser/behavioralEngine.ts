import type { Page } from 'playwright';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Cubic Bézier interpolation for natural mouse curves
function bezier(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

// Ease-in-out timing function (slow start, fast middle, slow end)
function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/**
 * Move mouse from current position to (tx, ty) along a natural Bézier arc.
 * Mimics human wrist movement: slight overshoot, tremor, variable speed.
 */
export async function humanMouseMove(
  page: Page,
  tx: number,
  ty: number,
  opts?: { fromX?: number; fromY?: number; steps?: number }
): Promise<void> {
  const steps = opts?.steps ?? (20 + Math.floor(Math.random() * 20));
  const x0 = opts?.fromX ?? tx - 50 - Math.random() * 200;
  const y0 = opts?.fromY ?? ty - 30 - Math.random() * 100;

  // Random control points create a natural arc (not straight line)
  const cp1x = x0 + (tx - x0) * 0.2 + (Math.random() - 0.5) * 100;
  const cp1y = y0 + (ty - y0) * 0.1 + (Math.random() - 0.5) * 80;
  const cp2x = x0 + (tx - x0) * 0.8 + (Math.random() - 0.5) * 100;
  const cp2y = y0 + (ty - y0) * 0.9 + (Math.random() - 0.5) * 80;

  for (let i = 1; i <= steps; i++) {
    const raw = i / steps;
    const t = easeInOut(raw);
    const px = bezier(t, x0, cp1x, cp2x, tx);
    const py = bezier(t, y0, cp1y, cp2y, ty);

    // Hand tremor: tiny random offset (±0.4px)
    const jx = px + (Math.random() - 0.5) * 0.8;
    const jy = py + (Math.random() - 0.5) * 0.8;

    await page.mouse.move(jx, jy);

    // Speed varies: fast in middle, slow at start/end
    const speedCurve = 0.3 + Math.sin(raw * Math.PI) * 0.7;
    await sleep((6 + Math.random() * 6) / speedCurve);
  }
}

/**
 * Saccadic eye movement — fast ballistic jump to target + post-saccadic fixation tremor.
 * Real eyes move in fast jumps (saccades) between fixation points, not only smooth arcs.
 * DataDome's behavioral ML specifically checks for absence of saccadic patterns.
 * Use for 15–25% of movements during reading; the rest remain smooth Bézier.
 */
export async function saccadeMove(
  page: Page,
  tx: number,
  ty: number
): Promise<void> {
  // Saccades are very fast — 1-2 steps, 15-40ms total (vs 400-800ms for smooth arcs)
  const steps = 1 + Math.floor(Math.random() * 2);
  for (let i = 0; i < steps; i++) {
    const overshoot = i === 0 && steps > 1 ? (Math.random() - 0.5) * 4 : 0;
    await page.mouse.move(tx + overshoot, ty + overshoot);
    await sleep(10 + Math.random() * 20);
  }
  // Post-saccadic fixation micro-tremor (characteristic of human vision stabilization)
  for (let i = 0; i < 2 + Math.floor(Math.random() * 2); i++) {
    await page.mouse.move(
      tx + (Math.random() - 0.5) * 0.7,
      ty + (Math.random() - 0.5) * 0.7
    );
    await sleep(25 + Math.random() * 45);
  }
}

/**
 * Simulate a brief tab switch — fires visibilitychange to hidden, waits 1–4 s, then restores.
 * Real users switch tabs constantly; sessions that never fire visibilitychange are flagged
 * by PerimeterX and DataDome as non-interactive automation.
 * Non-fatal: all errors are swallowed.
 */
export async function simulateTabSwitch(page: Page): Promise<void> {
  try {
    await page.evaluate(() => {
      try {
        Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
        Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      } catch {}
    });
    await sleep(1000 + Math.random() * 3000);
    await page.evaluate(() => {
      try {
        Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
        Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      } catch {}
    });
    await sleep(150 + Math.random() * 250);
  } catch {
    // Non-fatal
  }
}

/**
 * Scroll with momentum — accelerates then decelerates, like a real wheel flick.
 */
export async function humanScroll(page: Page, deltaY: number, personality?: { scroll_velocity_p50_pxs?: number; scroll_dwell_p50_ms?: number }): Promise<void> {
  const sign = Math.sign(deltaY);
  const total = Math.abs(deltaY);
  const steps = 6 + Math.floor(Math.random() * 6);

  for (let i = 0; i < steps; i++) {
    const progress = i / steps;
    // Bell curve: peaks at middle, low at edges
    const momentum = Math.sin(progress * Math.PI);
    const chunk = (total / steps) * (0.4 + momentum * 0.6);
    await page.mouse.wheel(0, sign * chunk);
    const dwellBase = personality?.scroll_dwell_p50_ms ?? 70;
    await sleep(dwellBase * 0.6 + Math.random() * dwellBase * 0.8);
  }
}

/**
 * Simulate reading a section of the page: idle micro-movements + occasional scroll.
 * Called internally by warmupPage.
 */
async function simulateReading(page: Page, durationMs: number): Promise<void> {
  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  let x = vp.width * 0.25 + Math.random() * vp.width * 0.5;
  let y = vp.height * 0.2 + Math.random() * vp.height * 0.4;
  const deadline = Date.now() + durationMs;

  while (Date.now() < deadline) {
    // Drift in reading direction (left→right, slightly down)
    const dx = (Math.random() - 0.3) * 25;
    const dy = Math.random() * 12;
    const nx = Math.max(40, Math.min(vp.width - 40, x + dx));
    const ny = Math.max(40, Math.min(vp.height - 40, y + dy));

    // Mix saccadic jumps (20%) with smooth Bézier drifts (80%) — real reading uses both
    if (Math.random() < 0.20) {
      await saccadeMove(page, nx, ny);
    } else {
      await humanMouseMove(page, nx, ny, { fromX: x, fromY: y, steps: 4 });
    }
    x = nx;
    y = ny;

    // Read pause (300ms–2.5s)
    await sleep(300 + Math.random() * 2200);

    // 25% chance of a scroll while reading
    if (Math.random() < 0.25) {
      await humanScroll(page, 60 + Math.random() * 150);
    }
  }
}

/**
 * Page warmup — runs automatically after every profile launch.
 *
 * Generates 4–10 seconds of organic behavioral signals before the operator
 * takes over. This seeds the site's behavioral scoring model with real
 * mouse entropy, scroll momentum, and dwell-time variance — the exact
 * signals that DataDome, PerimeterX, and Kasada collect on first load.
 *
 * Non-fatal: all errors are swallowed so a warmup failure never breaks a session.
 */
export async function warmupPage(page: Page, personality?: { typing_speed_wpm?: number; scroll_velocity_p50_pxs?: number; scroll_dwell_p50_ms?: number; session_length_p50_min?: number; engagement_style?: string; quiet_hours?: number[] }): Promise<void> {
  try {
    // Skip warmup if called during a quiet hour (reduces action patterns outside normal hours)
    const _hour = new Date().getHours();
    const _isQuiet = personality?.quiet_hours !== undefined
      ? personality.quiet_hours.includes(_hour)
      : false;
    if (_isQuiet) return; // Don't generate behavioral signals during sleep hours

    const vp = page.viewportSize() ?? { width: 1280, height: 800 };

    // Move mouse off the (0,0) origin — automation always starts there
    const startX = vp.width * 0.35 + Math.random() * vp.width * 0.3;
    const startY = vp.height * 0.25 + Math.random() * vp.height * 0.25;
    await page.mouse.move(startX, startY);
    await sleep(150 + Math.random() * 200);

    // Simulate reading time driven by session_length_p50_min when available
    const readMs = personality?.session_length_p50_min
      ? Math.min(personality.session_length_p50_min * 1000 * 0.15, 9000) + Math.random() * 3000
      : 4000 + Math.random() * 5000;
    await simulateReading(page, readMs);

    // 15% chance of simulating a tab switch during the reading phase.
    // Sessions that never fire visibilitychange are flagged as non-interactive automation.
    if (Math.random() < 0.15 && !_isQuiet) {
      await simulateTabSwitch(page);
    }

    // Scroll down to show engagement (not a static tab)
    // power_user engagement scrolls 30% further
    const baseScrollDist = 180 + Math.random() * 320;
    const scrollDist = personality?.engagement_style === 'power_user'
      ? baseScrollDist * 1.3
      : baseScrollDist;
    await humanScroll(page, scrollDist, personality);
    await sleep(600 + Math.random() * 800);

    // Partial scroll back up (readers often re-read)
    if (Math.random() > 0.4) {
      await humanScroll(page, -(scrollDist * (0.3 + Math.random() * 0.4)), personality);
      await sleep(400 + Math.random() * 600);
    }
  } catch {
    // Non-fatal — warmup failure must never crash a session
  }
}

/**
 * Type text into the currently focused element with realistic WPM pacing,
 * per-character timing variance, and occasional typo+backspace correction.
 *
 * @param page     Playwright page
 * @param text     Text to type (final result — errors are invisible to caller)
 * @param opts.wpm Typing speed in words-per-minute (default: profile p50 or 55 WPM)
 * @param opts.errorRate Probability of a mistype per character (default: 0.04)
 */
export async function humanType(
  page: Page,
  text: string,
  opts?: { wpm?: number; errorRate?: number; personality?: { typing_speed_wpm?: number } }
): Promise<void> {
  const wpm = opts?.wpm ?? opts?.personality?.typing_speed_wpm ?? 45 + Math.random() * 25; // 45-70 WPM
  const errorRate = opts?.errorRate ?? 0.03 + Math.random() * 0.03; // 3-6%
  const msPerChar = (60_000 / (wpm * 5));                    // avg ms per character

  // Adjacent keys on QWERTY — used to generate realistic typos
  const ADJACENT: Record<string, string> = {
    a:'sqwz', b:'vghn', c:'xdfv', d:'serfcx', e:'wrsdf', f:'drtgvc', g:'ftyhbv',
    h:'gyujnb', i:'ujklo', j:'huikm', k:'jiol', l:'kop', m:'jkn', n:'bhjm',
    o:'iklp', p:'ol', q:'wa', r:'edft', s:'aqwedxz', t:'rfgy', u:'yhji',
    v:'cfgb', w:'qase', x:'zsdc', y:'tghu', z:'asx',
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    // Natural speed variance: burst in the middle, hesitate at word boundaries
    const isWordBoundary = ch === ' ' || ch === '\n' || ch === ',';
    const burstFactor = 0.7 + Math.sin((i / text.length) * Math.PI) * 0.3;
    const boundaryPause = isWordBoundary ? 1.4 : 1.0;
    const baseDelay = msPerChar / burstFactor * boundaryPause;
    const delay = baseDelay * (0.6 + Math.random() * 0.8); // ±40% variance

    // Random mistype then backspace
    if (Math.random() < errorRate && ch.toLowerCase() in ADJACENT && ch !== ' ') {
      const neighbors = ADJACENT[ch.toLowerCase()]!;
      const wrongChar = neighbors[Math.floor(Math.random() * neighbors.length)]!;
      await page.keyboard.type(wrongChar);
      await sleep(80 + Math.random() * 120);   // brief pause before noticing error
      await page.keyboard.press('Backspace');
      await sleep(60 + Math.random() * 80);    // correction pause
    }

    await page.keyboard.type(ch);
    await sleep(delay);

    // Occasional longer pause (thinking, re-reading) — 2% per char
    if (Math.random() < 0.02) {
      await sleep(400 + Math.random() * 1200);
    }
  }
}
