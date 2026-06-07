import type { Page } from 'playwright';
import type { Profile, PersonalityVector } from '@ghoststack/shared';
import { WARMUP_PHASES } from '@ghoststack/shared';
import { scrollFeed, watchVideo } from '../behavior/scroll';
import { typeText } from '../behavior/keyboard';
import { navigateViaSearch } from '../browser/stealthChromium';
import { simulateTabSwitch, saccadeMove } from '../browser/behavioralEngine';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function randomPick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

// Niche search terms by geo — keeps search history looking organic
const NICHE_TERMS_BY_COUNTRY: Record<string, string[]> = {
  IN: ['best biryani recipe', 'cricket highlights', 'desi memes', 'bollywood songs', 'street food india', 'rangoli designs', 'mehndi designs', 'chai recipe'],
  US: ['coffee shop aesthetic', 'gym workout', 'healthy recipes', 'travel vlog', 'productivity tips', 'morning routine'],
  GB: ['afternoon tea', 'football highlights', 'london food', 'british baking'],
  DEFAULT: ['photography tips', 'fitness motivation', 'food recipes', 'travel photography', 'music videos'],
};

function getNicheTerms(geoCountry: string): string[] {
  return NICHE_TERMS_BY_COUNTRY[geoCountry] ?? NICHE_TERMS_BY_COUNTRY['DEFAULT']!;
}

// Short DM openers that look organic for warming up
const DM_OPENERS = [
  'Hey, love your content! 🙌',
  'Your posts are so inspiring!',
  'Great work! Keep it up',
  'This is amazing content!',
  'Really enjoy your page 😊',
];

// Watch Instagram Stories in the story bar (tap through 5-15 stories)
async function watchInstagramStories(page: Page, personality: PersonalityVector): Promise<void> {
  try {
    const storyBar = page.locator('div[role="menu"] button, canvas[aria-label*="story" i]').first();
    const firstStory = page.locator('[aria-label*="story" i]').first();
    const storyEl = (await storyBar.isVisible({ timeout: 3000 }).catch(() => false))
      ? storyBar
      : firstStory;

    if (!await storyEl.isVisible({ timeout: 4000 }).catch(() => false)) return;
    await storyEl.click();
    await sleep(randomBetween(1500, 3000));

    const storyCount = Math.floor(randomBetween(5, 15));
    for (let i = 0; i < storyCount; i++) {
      // Watch the story for a realistic duration (3-12 seconds)
      const watchMs = randomBetween(3000, 12000) * (personality.scroll_dwell_p50_ms / 1800);
      await sleep(Math.min(watchMs, 12000));

      // Tap right to advance
      const nextBtn = page.locator('[aria-label="Next"]').or(page.locator('button[aria-label*="next" i]')).first();
      if (await nextBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await nextBtn.click();
      } else {
        // Click right side of viewport
        const vp = page.viewportSize();
        if (vp) await page.mouse.click(vp.width * 0.75, vp.height * 0.5);
      }
      await sleep(randomBetween(500, 1500));

      // 10% chance of reacting to a story
      if (Math.random() < 0.1) {
        const heartBtn = page.locator('[aria-label*="heart" i], [aria-label*="like" i]').first();
        if (await heartBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await heartBtn.click();
          await sleep(randomBetween(500, 1000));
        }
      }
    }

    // Close story viewer
    await page.keyboard.press('Escape');
    await sleep(randomBetween(1000, 2000));
  } catch {
    // Non-fatal
  }
}

// Search for a niche term organically
async function searchNicheTerm(page: Page, geoCountry: string, personality: PersonalityVector): Promise<void> {
  try {
    const searchBtn = page.locator('[aria-label="Search"]').first();
    if (!await searchBtn.isVisible({ timeout: 3000 }).catch(() => false)) return;
    await searchBtn.click();
    await sleep(randomBetween(800, 1500));

    const searchInput = page.locator('input[aria-label*="search" i], input[placeholder*="search" i]').first();
    if (!await searchInput.isVisible({ timeout: 3000 }).catch(() => false)) return;

    const term = randomPick(getNicheTerms(geoCountry));
    await typeText(page, term, personality);
    await sleep(randomBetween(1500, 3000));

    // Click first result
    const firstResult = page.locator('[role="listbox"] a, [role="option"]').first();
    if (await firstResult.isVisible({ timeout: 3000 }).catch(() => false)) {
      await firstResult.click();
      await sleep(randomBetween(3000, 7000));
      await scrollFeed(page, randomBetween(8000, 20000), personality);
    }

    // Go back home
    const homeBtn = page.locator('[aria-label="Home"]').first();
    if (await homeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await homeBtn.click();
    } else {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 });
    }
    await sleep(randomBetween(1000, 2000));
  } catch {
    // Non-fatal
  }
}

// Open create dialog, type a caption, then discard — simulates abandoned draft
async function saveDraftInteraction(page: Page, personality: PersonalityVector): Promise<void> {
  try {
    const createBtn = page.locator('[aria-label="New post"]').or(page.locator('svg[aria-label="New post"]')).first();
    if (!await createBtn.isVisible({ timeout: 3000 }).catch(() => false)) return;
    await createBtn.click();
    await sleep(randomBetween(1500, 3000));

    // If there's a caption input visible, type some text then discard
    const captionInput = page.locator('textarea[aria-label*="caption" i], textarea[placeholder*="caption" i]').first();
    if (await captionInput.isVisible({ timeout: 3000 }).catch(() => false)) {
      const draftText = randomPick(['Working on something special...', 'Almost ready to share!', 'Behind the scenes 🎬', 'Stay tuned! ✨']);
      await typeText(page, draftText, personality);
      await sleep(randomBetween(3000, 6000));
    }

    // Discard
    await page.keyboard.press('Escape');
    await sleep(randomBetween(500, 1500));

    // Confirm discard if prompted
    const discardBtn = page.locator('button:has-text("Discard"), button:has-text("Leave")').first();
    if (await discardBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await discardBtn.click();
    }
    await sleep(randomBetween(1000, 2000));
  } catch {
    // Non-fatal
  }
}

// Follow a niche account from the Explore page (first result only)
async function followNicheAccount(page: Page, personality: PersonalityVector, _geoCountry: string): Promise<void> {
  try {
    // Go to explore
    const exploreBtn = page.locator('[aria-label="Explore"]').first();
    if (!await exploreBtn.isVisible({ timeout: 3000 }).catch(() => false)) return;
    await exploreBtn.click();
    await sleep(randomBetween(2000, 4000));

    // Scroll briefly to look natural
    await scrollFeed(page, randomBetween(5000, 15000), personality);

    // Try to find a Follow button on the page (Reels/Suggested section)
    const followBtns = page.locator('button:has-text("Follow"):not(:has-text("Following"))');
    const count = await followBtns.count().catch(() => 0);
    if (count > 0) {
      const idx = Math.floor(Math.random() * Math.min(count, 3));
      await followBtns.nth(idx).click();
      await sleep(randomBetween(2000, 4000));
    }

    // Go back home
    const homeBtn = page.locator('[aria-label="Home"]').first();
    if (await homeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await homeBtn.click();
    } else {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 });
    }
    await sleep(randomBetween(1000, 2000));
  } catch {
    // Non-fatal
  }
}

// Send a short friendly DM to a suggested account
async function sendShortDM(page: Page, personality: PersonalityVector, geoCountry: string = 'DEFAULT'): Promise<void> {
  try {
    // Navigate to DMs
    const dmBtn = page.locator('[aria-label="Direct"], [aria-label="Messenger"]').first();
    if (!await dmBtn.isVisible({ timeout: 3000 }).catch(() => false)) return;
    await dmBtn.click();
    await sleep(randomBetween(1500, 3000));

    // Click "New Message" or compose
    const newMsgBtn = page.locator('[aria-label="New message"], button:has-text("Send message")').first();
    if (!await newMsgBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 });
      return;
    }
    await newMsgBtn.click();
    await sleep(randomBetween(1000, 2000));

    // Search for a recipient in the search box
    const recipientInput = page.locator('input[placeholder*="Search" i], input[name="queryBox"]').first();
    if (!await recipientInput.isVisible({ timeout: 3000 }).catch(() => false)) {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 });
      return;
    }

    // Use a randomized niche term so DM searches aren't predictably the same
    const dmTerm = randomPick(getNicheTerms(geoCountry));
    await typeText(page, dmTerm, personality);
    await sleep(randomBetween(1500, 2500));

    // Pick first suggestion
    const suggestion = page.locator('[role="option"], [role="listbox"] a').first();
    if (!await suggestion.isVisible({ timeout: 3000 }).catch(() => false)) {
      await page.keyboard.press('Escape');
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 });
      return;
    }
    await suggestion.click();
    await sleep(randomBetween(800, 1500));

    // Confirm / Next
    const nextBtn = page.locator('button:has-text("Next"), button:has-text("Chat")').first();
    if (await nextBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await nextBtn.click();
      await sleep(randomBetween(1000, 2000));
    }

    // Type the DM
    const msgInput = page.locator('[aria-label*="message" i][role="textbox"], textarea[placeholder*="message" i]').first();
    if (await msgInput.isVisible({ timeout: 4000 }).catch(() => false)) {
      const dm = randomPick(DM_OPENERS);
      await typeText(page, dm, personality);
      await sleep(randomBetween(1000, 2500));
      await page.keyboard.press('Enter');
      await sleep(randomBetween(1000, 2000));
    }

    // Return home
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await sleep(randomBetween(1000, 2000));
  } catch {
    // Non-fatal
  }
}

// Organic short comments for warmup. Kept generic + positive so they fit any
// post. Comments are the HIGHEST-risk warmup action (spam filters watch them
// closely), so they fire rarely and only in later phases.
const ORGANIC_COMMENTS = [
  'Love this! 🔥', 'So good 👏', 'Amazing 😍', 'This is great!',
  'Nice one 🙌', 'Incredible 👌', 'Beautiful 😊', 'Awesome content!',
  'Wow 😮', 'Love it ❤️', 'Great shot!', 'Keep it up 💪',
];

// ── Instagram: open a feed post, view it, like, sometimes comment, go back ───
async function openAndViewFeedPost(
  page: Page,
  personality: PersonalityVector,
  opts: { canLike: boolean; canComment: boolean }
): Promise<void> {
  try {
    // Feed posts link to /p/<shortcode>/. Pick one in the current viewport area.
    const postLinks = page.locator('a[href*="/p/"]');
    const count = await postLinks.count().catch(() => 0);
    if (count === 0) return;
    const idx = Math.floor(Math.random() * Math.min(count, 6));
    await postLinks.nth(idx).click().catch(() => {});
    await sleep(randomBetween(2000, 4000)); // post modal opens, user reads

    // Read the post: dwell + occasional small scroll inside the modal
    const readMs = randomBetween(4000, 14000) * (personality.scroll_dwell_p50_ms / 4000);
    const readStart = Date.now();
    while (Date.now() - readStart < Math.min(readMs, 16000)) {
      if (Math.random() < 0.4) {
        await page.mouse.wheel(0, randomBetween(80, 250));
      }
      await sleep(randomBetween(1500, 3500));
    }

    // 40% read the comments under the post
    if (Math.random() < 0.4) await readComments(page, personality);

    // Like (double-nothing — use the like button, not double-tap, to avoid mis-likes)
    if (opts.canLike && Math.random() < 0.5) {
      const likeBtn = page.locator('article svg[aria-label="Like"], svg[aria-label="Like"]').first();
      if (await likeBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
        await likeBtn.click().catch(() => {});
        await sleep(randomBetween(1200, 3000));
      }
    }

    // Comment (rare, later phases only)
    if (opts.canComment && Math.random() < 0.18) {
      const commentBox = page.locator(
        'textarea[aria-label*="comment" i], textarea[placeholder*="comment" i], form textarea'
      ).first();
      if (await commentBox.isVisible({ timeout: 1500 }).catch(() => false)) {
        await commentBox.click().catch(() => {});
        await sleep(randomBetween(600, 1400));
        await typeText(page, randomPick(ORGANIC_COMMENTS), personality);
        await sleep(randomBetween(800, 1800));
        // Submit via the Post button if present, else Enter
        const postBtn = page.locator('div[role="button"]:has-text("Post"), button:has-text("Post")').first();
        if (await postBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await postBtn.click().catch(() => {});
        } else {
          await page.keyboard.press('Enter').catch(() => {});
        }
        await sleep(randomBetween(1500, 3000));
      }
    }

    // Close the post (Escape closes the modal; if it was a full page, go back)
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(randomBetween(800, 2000));
    if (page.url().includes('/p/')) {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
      await sleep(randomBetween(1000, 2000));
    }
  } catch { /* non-fatal */ }
}

// ── Instagram: browse Reels — watch several, like some, scroll to next ───────
async function browseReels(
  page: Page,
  personality: PersonalityVector,
  opts: { canLike: boolean; count: number }
): Promise<void> {
  try {
    // Enter Reels via nav, fall back to the /reels/ URL
    const reelsNav = page.locator('a[href="/reels/"], [aria-label="Reels"]').first();
    if (await reelsNav.isVisible({ timeout: 3000 }).catch(() => false)) {
      await reelsNav.click().catch(() => {});
    } else {
      await page.goto('https://www.instagram.com/reels/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    }
    await sleep(randomBetween(2500, 4500));

    for (let i = 0; i < opts.count; i++) {
      // Watch this reel for a realistic stretch (reels are short; people loop them)
      const watchMs = randomBetween(5000, 22000) * (personality.scroll_dwell_p50_ms / 4000);
      await watchVideo(page, Math.min(watchMs, 25000));

      // 30% like the reel
      if (opts.canLike && Math.random() < 0.3) {
        const likeBtn = page.locator('svg[aria-label="Like"]').first();
        if (await likeBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
          await likeBtn.click().catch(() => {});
          await sleep(randomBetween(1000, 2200));
        }
      }

      // Scroll to next reel — ArrowDown is the IG reel-advance key; fall back to wheel
      if (Math.random() < 0.7) {
        await page.keyboard.press('ArrowDown').catch(() => {});
      } else {
        await page.mouse.wheel(0, randomBetween(600, 1000));
      }
      await sleep(randomBetween(1200, 2800));
    }

    // Back to home
    const homeBtn = page.locator('[aria-label="Home"]').first();
    if (await homeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await homeBtn.click().catch(() => {});
    } else {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    }
    await sleep(randomBetween(1500, 3000));
  } catch { /* non-fatal */ }
}

// ── YouTube: open a video, watch, like, sometimes comment, go back ───────────
async function watchYouTubeVideo(
  page: Page,
  personality: PersonalityVector,
  opts: { canLike: boolean; canComment: boolean }
): Promise<void> {
  try {
    // Click a video thumbnail from the home grid
    const thumb = page.locator('a#thumbnail[href*="/watch"], ytd-rich-item-renderer a[href*="/watch"]').first();
    if (!await thumb.isVisible({ timeout: 4000 }).catch(() => false)) return;
    await thumb.click().catch(() => {});
    await sleep(randomBetween(3000, 6000)); // player loads, ad maybe

    // 30% expand the description shortly after the video starts
    if (Math.random() < 0.3) await expandYouTubeDescription(page);

    // Watch in 2-3 segments with scrub/pause between them — real viewers
    // rarely watch a fixed uninterrupted block. Total ~20s-2.5min.
    const segments = Math.floor(randomBetween(2, 4));
    for (let s = 0; s < segments; s++) {
      await watchVideo(page, randomBetween(12000, 45000));
      if (Math.random() < 0.55) await scrubYouTubeVideo(page);
    }

    // 40% like
    if (opts.canLike && Math.random() < 0.4) {
      const likeBtn = page.locator('button[aria-label*="like this video" i], ytd-toggle-button-renderer #segmented-like-button button').first();
      if (await likeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await likeBtn.click().catch(() => {});
        await sleep(randomBetween(1200, 2500));
      }
    }

    // Scroll to comments and READ them (slow scroll), then maybe comment
    await page.mouse.wheel(0, randomBetween(500, 900));
    await sleep(randomBetween(1500, 3000));
    if (Math.random() < 0.6) await readComments(page, personality);
    if (opts.canComment && Math.random() < 0.12) {
      const commentBox = page.locator('#placeholder-area, ytd-comment-simplebox-renderer #simplebox-placeholder').first();
      if (await commentBox.isVisible({ timeout: 2000 }).catch(() => false)) {
        await commentBox.click().catch(() => {});
        await sleep(randomBetween(800, 1600));
        const editable = page.locator('#contenteditable-root, div[contenteditable="true"]').first();
        if (await editable.isVisible({ timeout: 2000 }).catch(() => false)) {
          await typeText(page, randomPick(ORGANIC_COMMENTS), personality);
          await sleep(randomBetween(900, 1800));
          const submit = page.locator('#submit-button button, button[aria-label*="Comment" i]').first();
          if (await submit.isVisible({ timeout: 1500 }).catch(() => false)) {
            await submit.click().catch(() => {});
            await sleep(randomBetween(1500, 3000));
          }
        }
      }
    }

    // Go back to home
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(randomBetween(1500, 3000));
  } catch { /* non-fatal */ }
}

// ── YouTube: browse Shorts — watch several, swipe to next, like some ─────────
async function browseYouTubeShorts(
  page: Page,
  personality: PersonalityVector,
  opts: { canLike: boolean; count: number }
): Promise<void> {
  try {
    await page.goto('https://www.youtube.com/shorts', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(randomBetween(2500, 4500));

    for (let i = 0; i < opts.count; i++) {
      const watchMs = randomBetween(6000, 25000) * (personality.scroll_dwell_p50_ms / 4000);
      await watchVideo(page, Math.min(watchMs, 28000));

      if (opts.canLike && Math.random() < 0.3) {
        const likeBtn = page.locator('#like-button button, button[aria-label*="like" i]').first();
        if (await likeBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
          await likeBtn.click().catch(() => {});
          await sleep(randomBetween(1000, 2200));
        }
      }

      // Swipe to next short — ArrowDown advances Shorts
      await page.keyboard.press('ArrowDown').catch(() => {});
      await sleep(randomBetween(1200, 2800));
    }

    await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(randomBetween(1500, 3000));
  } catch { /* non-fatal */ }
}

// ── Advanced human behaviors ─────────────────────────────────────────────────

// User gets distracted: a long pause with small idle mouse movement, a tab-away,
// or a re-read scroll. Real sessions are full of these "doing nothing" gaps —
// a session with zero idle time is itself a bot signal.
async function idleDistraction(page: Page, _personality: PersonalityVector): Promise<void> {
  const r = Math.random();
  try {
    if (r < 0.4) {
      // Look-away pause: 4-20s, with 1-3 tiny mouse twitches
      const pauses = Math.floor(randomBetween(1, 4));
      for (let i = 0; i < pauses; i++) {
        const vp = page.viewportSize() ?? { width: 1280, height: 800 };
        await page.mouse.move(
          vp.width * (0.3 + Math.random() * 0.4),
          vp.height * (0.3 + Math.random() * 0.4),
        ).catch(() => {});
        await sleep(randomBetween(1500, 6000));
      }
    } else if (r < 0.7) {
      // Tab away (user checks another tab / phone) — fires visibilitychange
      await simulateTabSwitch(page);
    } else {
      // Re-read: scroll up a bit, dwell, scroll back down
      await page.mouse.wheel(0, -randomBetween(250, 600)).catch(() => {});
      await sleep(randomBetween(2000, 5000));
      await page.mouse.wheel(0, randomBetween(250, 600)).catch(() => {});
      await sleep(randomBetween(800, 2000));
    }
  } catch { /* non-fatal */ }
}

// Wander the mouse along a few waypoints — humans don't hold the mouse still.
async function mouseWander(page: Page): Promise<void> {
  try {
    const vp = page.viewportSize() ?? { width: 1280, height: 800 };
    const hops = Math.floor(randomBetween(2, 5));
    for (let i = 0; i < hops; i++) {
      await saccadeMove(page, vp.width * (0.15 + Math.random() * 0.7), vp.height * (0.15 + Math.random() * 0.7));
      await sleep(randomBetween(400, 1600));
    }
  } catch { /* non-fatal */ }
}

// Read a comments section: slow incremental scrolling with dwell, occasional up.
async function readComments(page: Page, personality: PersonalityVector): Promise<void> {
  try {
    const rounds = Math.floor(randomBetween(3, 8));
    for (let i = 0; i < rounds; i++) {
      await page.mouse.wheel(0, randomBetween(150, 400)).catch(() => {});
      await sleep(randomBetween(1500, 4000) * (personality.scroll_dwell_p50_ms / 4000));
      if (Math.random() < 0.25) {
        await page.mouse.wheel(0, -randomBetween(100, 250)).catch(() => {});
        await sleep(randomBetween(1000, 2500));
      }
    }
  } catch { /* non-fatal */ }
}

// Scrub / control a YouTube video like a human: seek, pause/resume, occasional
// playback-speed or quality poke. Uses YouTube's keyboard shortcuts.
async function scrubYouTubeVideo(page: Page): Promise<void> {
  try {
    const r = Math.random();
    if (r < 0.35) {
      // Seek forward/back with j (-10s) / l (+10s) a couple times
      const seeks = Math.floor(randomBetween(1, 4));
      for (let i = 0; i < seeks; i++) {
        await page.keyboard.press(Math.random() < 0.5 ? 'l' : 'j').catch(() => {});
        await sleep(randomBetween(2000, 6000));
      }
    } else if (r < 0.6) {
      // Pause (k / Space), look away, resume
      await page.keyboard.press('k').catch(() => {});
      await sleep(randomBetween(2000, 8000));
      await page.keyboard.press('k').catch(() => {});
    } else if (r < 0.75) {
      // Jump to a percentage with number keys (YouTube: 1-9 => 10%-90%)
      await page.keyboard.press(String(Math.floor(randomBetween(1, 8)))).catch(() => {});
      await sleep(randomBetween(3000, 8000));
    }
    // 25%: do nothing extra (just keep watching)
  } catch { /* non-fatal */ }
}

// Expand the YouTube description ("...more") — a common real interaction.
async function expandYouTubeDescription(page: Page): Promise<void> {
  try {
    const more = page.locator('tp-yt-paper-button#expand, #description #expand, yt-formatted-string:has-text("...more")').first();
    if (await more.isVisible({ timeout: 1500 }).catch(() => false)) {
      await more.click().catch(() => {});
      await sleep(randomBetween(1500, 4000));
    }
  } catch { /* non-fatal */ }
}

// Weighted random pick from [item, weight] pairs.
function pickWeighted<T>(pairs: Array<[T, number]>): T {
  const total = pairs.reduce((a, [, w]) => a + w, 0);
  let r = Math.random() * total;
  for (const [item, w] of pairs) {
    r -= w;
    if (r <= 0) return item;
  }
  return pairs[pairs.length - 1]![0];
}

interface SessionOpts {
  durationMs: number;
  canLike: boolean;
  canComment: boolean;
  canFollow: boolean;
  canDraft: boolean;
  canDM: boolean;
}

// Time-budgeted human session: loops varied actions (with idle gaps and
// fatigue) until the requested duration elapses. This is what makes the
// session look like a real N-minute browse rather than a fixed script.
async function runHumanSession(
  page: Page,
  profile: Profile,
  platform: 'instagram' | 'youtube',
  personality: PersonalityVector,
  opts: SessionOpts
): Promise<void> {
  const start = Date.now();
  const budget = opts.durationMs;
  // Fatigue: actions get slower / dwell longer as the session goes on.
  const fatigue = (): number => 1 + 0.6 * ((Date.now() - start) / budget);

  // Settle in with an initial feed scroll
  await scrollFeed(page, Math.min(randomBetween(8000, 18000) * fatigue(), budget * 0.15), personality);

  while (Date.now() - start < budget) {
    const remaining = budget - (Date.now() - start);
    if (remaining < 9000) break; // not enough time for a meaningful action

    // 18% chance of an idle/distraction gap between actions
    if (Math.random() < 0.18) {
      await idleDistraction(page, personality);
      continue;
    }
    // 12% chance of a pure mouse wander (presence without action)
    if (Math.random() < 0.12) {
      await mouseWander(page);
      continue;
    }

    if (platform === 'instagram') {
      const action = pickWeighted<'scroll' | 'post' | 'reels' | 'stories' | 'search' | 'follow' | 'draft' | 'dm'>([
        ['scroll', 24], ['post', 22], ['reels', 22], ['stories', 10],
        ['search', 9], ['follow', opts.canFollow ? 6 : 0], ['draft', opts.canDraft ? 5 : 0],
        // DM is the rarest warmup action (one of the highest-risk) — only late phases
        ['dm', opts.canDM ? 2 : 0],
      ]);
      switch (action) {
        case 'scroll': await scrollFeed(page, randomBetween(6000, 16000) * fatigue(), personality); break;
        case 'post':   await openAndViewFeedPost(page, personality, { canLike: opts.canLike, canComment: opts.canComment }); break;
        case 'reels':  await browseReels(page, personality, { canLike: opts.canLike, count: Math.floor(randomBetween(2, 5)) }); break;
        case 'stories':await watchInstagramStories(page, personality); break;
        case 'search': await searchNicheTerm(page, profile.geo_country, personality); break;
        case 'follow': await followNicheAccount(page, personality, profile.geo_country); break;
        case 'draft':  await saveDraftInteraction(page, personality); break;
        case 'dm':     await sendShortDM(page, personality, profile.geo_country); break;
      }
    } else {
      const action = pickWeighted<'scroll' | 'video' | 'shorts' | 'search'>([
        ['scroll', 20], ['video', 35], ['shorts', 25], ['search', 20],
      ]);
      switch (action) {
        case 'scroll': await scrollFeed(page, randomBetween(6000, 16000) * fatigue(), personality); break;
        case 'video':  await watchYouTubeVideo(page, personality, { canLike: opts.canLike, canComment: opts.canComment }); break;
        case 'shorts': await browseYouTubeShorts(page, personality, { canLike: opts.canLike, count: Math.floor(randomBetween(2, 5)) }); break;
        case 'search': {
          try {
            const searchInput = page.locator('input#search, input[name="search_query"]').first();
            if (await searchInput.isVisible({ timeout: 3000 }).catch(() => false)) {
              await searchInput.click();
              await sleep(randomBetween(500, 1200));
              await typeText(page, randomPick(getNicheTerms(profile.geo_country)), personality);
              await page.keyboard.press('Enter');
              await sleep(randomBetween(2000, 4000));
              await scrollFeed(page, randomBetween(6000, 14000), personality);
            }
          } catch { /* non-fatal */ }
          break;
        }
      }
    }

    // Inter-action pause grows with fatigue
    await sleep(randomBetween(1500, 4500) * fatigue());
  }
}

export async function executeWarmupPhase(
  page: Page,
  profile: Profile,
  platform: 'instagram' | 'youtube',
  personality: PersonalityVector,
  opts?: { durationMs?: number }
): Promise<void> {
  const phaseConfig = WARMUP_PHASES[profile.warmup_phase];
  if (!phaseConfig) throw new Error(`Unknown warmup phase: ${profile.warmup_phase}`);

  // Session duration: caller-requested (the UI/timer) clamped to a sane range,
  // else default to the phase's max_session_min. We add ±20% human jitter so
  // two sessions of "the same" length are never identical — a fixed duration
  // is itself a weak bot signal.
  const phaseMaxMs = phaseConfig.max_session_min * 60 * 1000;
  const requestedMs = opts?.durationMs ?? phaseMaxMs;
  const clampedMs = Math.max(2 * 60 * 1000, Math.min(requestedMs, 90 * 60 * 1000));
  const durationMs = Math.floor(clampedMs * randomBetween(0.85, 1.15));

  // Phantom #2: enter platform via Google search so the referrer chain and
  // arrival pattern match what real users do.
  const searchQuery =
    platform === 'instagram'
      ? randomPick(['instagram login', 'instagram explore', 'instagram trending'])
      : randomPick(['youtube trending', 'youtube music', 'youtube']);
  const targetHost = platform === 'instagram' ? 'instagram.com' : 'youtube.com';
  const homeUrl =
    platform === 'instagram' ? 'https://www.instagram.com/' : 'https://www.youtube.com/';

  await navigateViaSearch(page, searchQuery, targetHost, homeUrl);
  await sleep(randomBetween(2000, 4000));

  // Phase gates what's allowed; the time-budgeted loop decides what to do when.
  const canComment = profile.warmup_phase === 'day8_14' || profile.warmup_phase === 'ready';
  const sessionOpts: SessionOpts = {
    durationMs,
    canLike: phaseConfig.can_like,
    canComment,
    canFollow: !!phaseConfig.can_follow,
    canDraft: profile.warmup_phase === 'day4_7' || profile.warmup_phase === 'day8_14' || profile.warmup_phase === 'ready',
    // DMs only from day8_14 onward (highest-risk warmup action)
    canDM: profile.warmup_phase === 'day8_14' || profile.warmup_phase === 'ready',
  };

  // day1 is intentionally view-only (no likes/follows/comments) regardless of
  // weighting — the loop respects the gates above.
  await runHumanSession(page, profile, platform, personality, sessionOpts);
}
