import type { Page } from 'playwright';

interface Point {
  x: number;
  y: number;
}

// Per-profile RNG fix (P1-46):
//   The behavioral engine USED to call raw Math.random() everywhere. V8's
//   Math.random shares state across all concurrent Promise chains, so two
//   profiles running in parallel got CORRELATED mouse curves in the same
//   second — Bezier control points, jitter, step counts were all drawn from
//   the same xorshift128+ stream. Bot-detectors like PerimeterX cluster on
//   exactly that correlation. Now every helper accepts an optional `rng`
//   that callers thread from `getProfileRng(profile.id)`; default stays
//   Math.random so older call sites keep compiling.
type Rng = () => number;
const defaultRng: Rng = Math.random;

// Cubic Bezier: B(t) = (1-t)^3*P0 + 3(1-t)^2*t*P1 + 3(1-t)*t^2*P2 + t^3*P3
function cubicBezier(t: number, p0: Point, p1: Point, p2: Point, p3: Point): Point {
  const mt = 1 - t;
  return {
    x: mt ** 3 * p0.x + 3 * mt ** 2 * t * p1.x + 3 * mt * t ** 2 * p2.x + t ** 3 * p3.x,
    y: mt ** 3 * p0.y + 3 * mt ** 2 * t * p1.y + 3 * mt * t ** 2 * p2.y + t ** 3 * p3.y,
  };
}

function gaussianRandom(rng: Rng, mean: number, std: number): number {
  // Box-Muller transform
  const u1 = rng() || 0.0001;
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return mean + z * std;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export async function moveMouse(
  page: Page,
  from: Point,
  to: Point,
  options?: { durationMs?: number; rng?: Rng }
): Promise<void> {
  const rng = options?.rng ?? defaultRng;
  const duration = options?.durationMs ?? gaussianRandom(rng, 900, 200);
  const steps = Math.floor(gaussianRandom(rng, 28, 6));
  const safeSteps = clamp(steps, 15, 50);

  // Random control points offset from midpoint
  const midX = (from.x + to.x) / 2;
  const midY = (from.y + to.y) / 2;
  const p1: Point = {
    x: midX + gaussianRandom(rng, 0, 80),
    y: midY + gaussianRandom(rng, 0, 80),
  };
  const p2: Point = {
    x: midX + gaussianRandom(rng, 0, 80),
    y: midY + gaussianRandom(rng, 0, 80),
  };

  const delayPerStep = duration / safeSteps;

  for (let i = 0; i <= safeSteps; i++) {
    const t = i / safeSteps;
    const point = cubicBezier(t, from, p1, p2, to);

    const jitterX = gaussianRandom(rng, 0, 1.2);
    const jitterY = gaussianRandom(rng, 0, 1.2);

    await page.mouse.move(
      Math.round(point.x + jitterX),
      Math.round(point.y + jitterY)
    );

    const easing = Math.sin(t * Math.PI);
    const stepDelay = delayPerStep * (0.5 + easing * 0.5);
    await sleep(Math.max(5, stepDelay + gaussianRandom(rng, 0, stepDelay * 0.2)));
  }
}

export async function clickElement(
  page: Page,
  selector: string,
  options?: { humanize?: boolean; rng?: Rng }
): Promise<void> {
  const rng = options?.rng ?? defaultRng;
  const element = await page.locator(selector).first();
  const box = await element.boundingBox();
  if (!box) {
    await element.click();
    return;
  }

  if (options?.humanize !== false) {
    const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
    const from: Point = {
      x: gaussianRandom(rng, viewport.width / 2, viewport.width * 0.2),
      y: gaussianRandom(rng, viewport.height / 2, viewport.height * 0.2),
    };
    const to: Point = {
      x: box.x + gaussianRandom(rng, box.width / 2, box.width * 0.2),
      y: box.y + gaussianRandom(rng, box.height / 2, box.height * 0.2),
    };
    await moveMouse(page, from, to, { rng });
    await sleep(gaussianRandom(rng, 60, 30));
  }

  await element.click();
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}
