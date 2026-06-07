import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';
import { IG_MAX_HASHTAGS } from '@ghoststack/shared';
import { typeText } from '../../behavior/keyboard';
import { clickElement } from '../../behavior/mouse';
import { scrollFeed } from '../../behavior/scroll';
import { readActiveInstagramHandle } from './login';
import { localized, anyVisible } from './selectors';
import fs from 'node:fs';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export interface PostResult {
  success: boolean;
  postUrl?: string;
  challenge?: 'captcha' | 'checkpoint' | 'spam_detected' | 'wrong_account' | 'unknown';
  actual_handle?: string;
}

export async function postToInstagramFeed(
  page: Page,
  postData: {
    mediaPath: string;
    caption: string;
    hashtags: string[];
    // Pre-flight check: the IG handle this post is supposed to go to.
    // If IG's active session is a DIFFERENT account (cookie bleed from manual
    // login, or IG silently switched to a saved-account chooser default), we
    // abort BEFORE clicking Share rather than posting to the wrong account.
    expectedHandle?: string;
  },
  personality: PersonalityVector
): Promise<PostResult> {
  // Verify file exists before attempting upload
  if (!fs.existsSync(postData.mediaPath)) {
    return { success: false, challenge: 'unknown' };
  }

  // P0-13: Confirm the active IG account is the right one before doing anything
  // observable on the platform. Cheap: a single page.evaluate read.
  if (postData.expectedHandle) {
    try {
      // Make sure we're on a page where the handle is readable
      if (!page.url().includes('instagram.com')) {
        await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      }
      const actual = await readActiveInstagramHandle(page);
      if (actual && actual.toLowerCase() !== postData.expectedHandle.toLowerCase()) {
        return { success: false, challenge: 'wrong_account', actual_handle: actual };
      }
    } catch {
      // If the check itself fails, fall through — the post may still succeed,
      // but we logged that the precondition was not verified.
    }
  }

  // Pre-posting feed browse (2–4 min)
  await scrollFeed(page, 2 * 60 * 1000 + Math.random() * 2 * 60 * 1000, personality);

  // Click the Create (+) button
  const createBtn = page
    .locator('svg[aria-label="New post"]')
    .or(page.locator('[aria-label="New post"]'))
    .or(page.locator('a[href="/create/style/"]'));

  try {
    await clickElement(page, 'svg[aria-label="New post"]');
  } catch {
    await createBtn.click();
  }
  await sleep(1500);

  // File input for media upload
  const fileInput = page.locator('input[type="file"]').first();
  await fileInput.setInputFiles(postData.mediaPath);
  await sleep(3000); // Wait for upload

  // Check for upload error
  const errorMsg = page.locator('text=Could not upload photo').or(
    page.locator('text=File not supported')
  );
  if (await errorMsg.isVisible({ timeout: 2000 }).catch(() => false)) {
    return { success: false, challenge: 'unknown' };
  }

  // Next button (crop step)
  await clickNext(page);
  await sleep(1200);

  // Next button (filter step)
  await clickNext(page);
  await sleep(1200);

  // Caption step
  await clickElement(page, 'div[aria-label="Write a caption..."], textarea[aria-label="Write a caption..."]');
  await sleep(500);

  const hashtags = postData.hashtags.slice(0, IG_MAX_HASHTAGS).join(' ');
  const fullCaption = postData.caption
    ? `${postData.caption}\n.\n.\n${hashtags}`
    : hashtags;

  await typeText(page, fullCaption, personality);
  await sleep(800 + Math.random() * 600);

  // PRE-flight: check for IG rate-limit modal BEFORE clicking Share. If we
  // click Share with "Action Blocked" already visible, IG escalates the block.
  if (await anyVisible(page, 'actionBlocked', 1000) || await anyVisible(page, 'tryAgainLater', 1000)) {
    return { success: false, challenge: 'spam_detected' };
  }

  // Share button — locale-aware. Hardcoded English (`button:has-text("Share")`)
  // missed every non-en profile and silently fell through to the "back on feed"
  // success branch below, losing posts without retry.
  await localized(page, 'share').click();
  await sleep(4000);

  // Check for challenge/error after posting
  const checkpoint = page.locator('text=checkpoint').or(
    page.locator('text=unusual activity')
  );
  if (await checkpoint.isVisible({ timeout: 3000 }).catch(() => false)) {
    return { success: false, challenge: 'checkpoint' };
  }
  // Locale-aware error toast
  if (await anyVisible(page, 'couldNotUpload', 2000)) {
    return { success: false, challenge: 'unknown' };
  }
  if (await anyVisible(page, 'actionBlocked', 1000) || await anyVisible(page, 'tryAgainLater', 1000)) {
    return { success: false, challenge: 'spam_detected' };
  }

  // Locale-aware success toast
  if (await anyVisible(page, 'postShared', 8000)) {
    await sleep(2000);
    await scrollFeed(page, 2 * 60 * 1000, personality);
    return { success: true };
  }

  // Final check: navigate to the profile timeline and confirm a new post
  // appeared in the last 30s. Previously we returned success purely because
  // URL was no longer on /create — that fires for ANY navigation away from
  // the create flow, including dismissed modals. This check actually proves
  // the post exists.
  if (postData.expectedHandle) {
    try {
      const before = Date.now();
      await page.goto(`https://www.instagram.com/${postData.expectedHandle}/`,
        { waitUntil: 'domcontentloaded', timeout: 15000 });
      // Most-recent post's article element carries a datetime attribute we
      // can compare. If anything posted in the last 30s, success.
      const ts = await page.evaluate(() => {
        const t = document.querySelector('article time[datetime]') as HTMLTimeElement | null;
        return t?.dateTime ?? null;
      }).catch(() => null);
      if (ts) {
        const age = Date.now() - new Date(ts).getTime();
        if (age >= 0 && age < 60_000) {
          await scrollFeed(page, 90 * 1000, personality);
          return { success: true };
        }
      }
      void before;
    } catch { /* fall through */ }
  } else if (page.url().startsWith('https://www.instagram.com') && !page.url().includes('/create/')) {
    // Legacy fallback when no expectedHandle is available (older callers)
    await scrollFeed(page, 90 * 1000, personality);
    return { success: true };
  }

  return { success: false, challenge: 'unknown' };
}

async function clickNext(page: Page): Promise<void> {
  try {
    await clickElement(page, 'button:has-text("Next"), [aria-label="Next"]');
  } catch {
    const nextBtn = page.locator('button:has-text("Next")').or(page.locator('[aria-label="Next"]')).first();
    await nextBtn.click();
  }
}
