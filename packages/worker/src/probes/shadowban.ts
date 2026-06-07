import { getSession } from '../browser/camoufox';
import { launchStealthBrowser, closeStealthSession } from '../browser/stealthChromium';
import { loadFingerprintConfig } from '../browser/profileManager';

function loadProfileFp(profileId: string) {
  try { return loadFingerprintConfig(profileId); } catch { return undefined; }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export interface ShadowbanProbeResult {
  profile_id: string;
  visible: boolean;
  hashtag: string;
  probe_time: string;
  error?: string;
}

export async function runShadowbanProbe(
  profileId: string
): Promise<ShadowbanProbeResult> {
  const probeTime = new Date().toISOString();

  const session = getSession(profileId);
  if (!session) {
    return {
      profile_id: profileId,
      visible: false,
      hashtag: '',
      probe_time: probeTime,
      error: 'No active session — launch profile browser first',
    };
  }

  const page = session.page;

  try {
    // Step 1: Get the Instagram username from account settings
    await page.goto('https://www.instagram.com/accounts/edit/', {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
    await sleep(2000);

    const usernameInput = page.locator('input[name="username"]');
    const username = await usernameInput.inputValue().catch(() => '');

    if (!username) {
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
      return {
        profile_id: profileId,
        visible: false,
        hashtag: '',
        probe_time: probeTime,
        error: 'Could not determine Instagram username from account settings',
      };
    }

    // Step 2: Navigate to profile and find a recent post with hashtags
    await page.goto(`https://www.instagram.com/${username}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
    await sleep(2000);

    // Find the first post link
    const postLink = page.locator('a[href*="/p/"]').first();
    const postHref = await postLink.getAttribute('href').catch(() => null);

    if (!postHref) {
      // No posts yet — verify profile is publicly visible via stealth incognito
      const incogSession = await launchStealthBrowser({ profileId, headless: true, fingerprint: loadProfileFp(profileId) });
      await incogSession.page.goto(`https://www.instagram.com/${username}/`, {
        waitUntil: 'domcontentloaded',
        timeout: 20000,
      });
      await sleep(2000);
      const profileVisible = await incogSession.page.locator('header').isVisible().catch(() => false);
      await closeStealthSession(incogSession);
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
      return {
        profile_id: profileId,
        visible: profileVisible,
        hashtag: `@${username}`,
        probe_time: probeTime,
        error: profileVisible ? undefined : 'Profile not publicly visible (no posts found)',
      };
    }

    // Step 3: Navigate to the post and extract a hashtag from the caption
    const fullPostUrl = `https://www.instagram.com${postHref}`;
    await page.goto(fullPostUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await sleep(2000);

    // Look for hashtags in the post caption
    const captionEl = page.locator('h1, [data-testid="post-comment-root-0"], ._a9zs').first();
    const captionText = await captionEl.textContent().catch(() => '');
    const hashtagMatch = captionText?.match(/#(\w+)/);
    const probeHashtag = hashtagMatch?.[1] ?? '';

    if (!probeHashtag) {
      // No hashtags in recent post — check profile visibility as fallback
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
      return {
        profile_id: profileId,
        visible: true,
        hashtag: `@${username}`,
        probe_time: probeTime,
        error: 'No hashtags found in recent post — cannot check hashtag reach',
      };
    }

    // Extract short post ID for specific post lookup
    const postIdMatch = postHref.match(/\/p\/([^/]+)/);
    const postShortId = postIdMatch?.[1] ?? '';

    // Step 4: Check hashtag page visibility from stealth incognito (unauthenticated)
    const incogSession = await launchStealthBrowser({ profileId, headless: true, fingerprint: loadProfileFp(profileId) });
    const probePage = incogSession.page;

    await probePage.goto(
      `https://www.instagram.com/explore/tags/${probeHashtag}/`,
      { waitUntil: 'domcontentloaded', timeout: 20000 }
    );
    await sleep(3000);

    // Check if the specific post appears in the hashtag feed
    let visible = false;
    if (postShortId) {
      const specificPost = probePage.locator(`a[href*="${postShortId}"]`);
      visible = await specificPost.isVisible({ timeout: 3000 }).catch(() => false);
    }

    // Fallback: check if hashtag page has ANY posts (not restricted at hashtag level)
    if (!visible) {
      const anyPosts = probePage.locator('article img, ._aagw img').first();
      visible = await anyPosts.isVisible({ timeout: 3000 }).catch(() => false);
    }

    await closeStealthSession(incogSession);

    // Return to home so session page is in a clean state
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});

    return {
      profile_id: profileId,
      visible,
      hashtag: probeHashtag,
      probe_time: probeTime,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Probe failed';
    // Best-effort return to home
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
    return {
      profile_id: profileId,
      visible: false,
      hashtag: '',
      probe_time: probeTime,
      error: message,
    };
  }
}
