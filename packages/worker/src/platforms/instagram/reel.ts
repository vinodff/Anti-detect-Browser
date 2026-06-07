import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';
import { IG_MAX_HASHTAGS } from '@ghoststack/shared';
import { typeText } from '../../behavior/keyboard';
import { clickElement } from '../../behavior/mouse';
import { scrollFeed } from '../../behavior/scroll';
import fs from 'node:fs';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export interface ReelResult {
  success: boolean;
  postUrl?: string;
  challenge?: 'captcha' | 'checkpoint' | 'spam_detected' | 'unknown';
}

export async function postInstagramReel(
  page: Page,
  postData: {
    mediaPath: string;
    caption: string;
    hashtags: string[];
  },
  personality: PersonalityVector
): Promise<ReelResult> {
  if (!fs.existsSync(postData.mediaPath)) {
    return { success: false, challenge: 'unknown' };
  }

  // Pre-posting feed browse (1–3 min) — slightly shorter than feed post
  await scrollFeed(page, 60000 + Math.random() * 120000, personality);

  // Navigate to Reels creation — Instagram uses the standard Create flow
  // then user selects "Reel" from the format picker
  await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await sleep(2000);

  // Click the Create button (+ icon in the nav)
  const createBtn = page
    .locator('[aria-label="New post"]')
    .or(page.locator('svg[aria-label="New post"]'))
    .or(page.locator('a[href="/create/style/"]'));

  try {
    await createBtn.first().click();
  } catch {
    // Fallback: navigate directly
    await page.goto('https://www.instagram.com/create/style/', { waitUntil: 'domcontentloaded' });
  }
  await sleep(1500);

  // Select "Reel" format if the format picker appears
  const reelTab = page.locator('text=Reel').or(page.locator('[aria-label="Reel"]')).first();
  if (await reelTab.isVisible({ timeout: 3000 }).catch(() => false)) {
    await reelTab.click();
    await sleep(1000);
  }

  // File input — select video
  const fileInput = page.locator('input[type="file"]').first();
  await fileInput.setInputFiles(postData.mediaPath);

  // Wait for video to upload and process (Reels take longer than images)
  const deadline = Date.now() + 3 * 60 * 1000; // 3 min max
  const nextBtn = page.locator('button:has-text("Next")').or(page.locator('[aria-label="Next"]')).first();
  while (Date.now() < deadline) {
    if (await nextBtn.isVisible({ timeout: 2000 }).catch(() => false)) break;
    await sleep(2000);
  }

  // Check for upload error
  const errorMsg = page.locator('text=Could not upload').or(page.locator('text=File not supported'));
  if (await errorMsg.isVisible({ timeout: 2000 }).catch(() => false)) {
    return { success: false, challenge: 'unknown' };
  }

  // Next (preview / trim step)
  if (await nextBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await nextBtn.click();
    await sleep(1500);
  }

  // Next (details / caption step)
  if (await nextBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await nextBtn.click();
    await sleep(1500);
  }

  // Caption step
  const captionArea = page
    .locator('div[aria-label="Write a caption..."]')
    .or(page.locator('textarea[aria-label="Write a caption..."]'));

  if (await captionArea.isVisible({ timeout: 5000 }).catch(() => false)) {
    await captionArea.click();
    await sleep(500);
    const hashtags = postData.hashtags.slice(0, IG_MAX_HASHTAGS).join(' ');
    const fullCaption = postData.caption
      ? `${postData.caption}\n.\n.\n${hashtags}`
      : hashtags;
    await typeText(page, fullCaption, personality);
    await sleep(800 + Math.random() * 600);
  }

  // Share button — humanized click
  try {
    await clickElement(page, 'button:has-text("Share"), [type="button"]:has-text("Share")');
  } catch {
    const shareBtn = page.locator('button:has-text("Share")').or(page.locator('[type="button"]:has-text("Share")'));
    await shareBtn.first().click();
  }
  await sleep(5000); // Reels take longer to process

  // Check for challenge
  const checkpoint = page.locator('text=checkpoint').or(page.locator('text=unusual activity'));
  if (await checkpoint.isVisible({ timeout: 3000 }).catch(() => false)) {
    return { success: false, challenge: 'checkpoint' };
  }

  // Verify posted
  const successIndicator = page
    .locator('text=Your reel has been shared')
    .or(page.locator('text=Reel shared'));
  if (await successIndicator.isVisible({ timeout: 10000 }).catch(() => false)) {
    await sleep(2000);
    await scrollFeed(page, 90000, personality);
    return { success: true };
  }

  // Check URL (back on feed = success)
  if (page.url().startsWith('https://www.instagram.com') && !page.url().includes('/create/')) {
    await scrollFeed(page, 60000, personality);
    return { success: true };
  }

  return { success: false, challenge: 'unknown' };
}
