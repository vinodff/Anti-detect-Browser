import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';
import { clickElement } from '../../behavior/mouse';
import fs from 'node:fs';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export async function postStory(
  page: Page,
  mediaPath: string,
  _personality: PersonalityVector
): Promise<{ success: boolean; challenge?: string }> {
  // Verify file exists before attempting upload
  if (!fs.existsSync(mediaPath)) {
    return { success: false, challenge: 'unknown' };
  }

  // Navigate to story creation via URL
  await page.goto('https://www.instagram.com/stories/create/', {
    waitUntil: 'domcontentloaded',
    timeout: 20000,
  });
  await sleep(2000);

  // File upload
  const fileInput = page.locator('input[type="file"]').first();
  await fileInput.setInputFiles(mediaPath);

  // Poll for upload readiness (share button becoming active)
  const shareBtn = page
    .locator('button:has-text("Share to story")')
    .or(page.locator('button:has-text("Your story")'))
    .or(page.locator('[aria-label="Share to story"]'));

  const deadline = Date.now() + 60000; // 60s max for upload
  while (Date.now() < deadline) {
    if (await shareBtn.isVisible({ timeout: 1000 }).catch(() => false)) break;
    await sleep(1500);
  }

  if (await shareBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    try {
      await clickElement(page, 'button:has-text("Share to story"), button:has-text("Your story"), [aria-label="Share to story"]');
    } catch {
      await shareBtn.click();
    }
    await sleep(3000);

    // Verify success: story creation modal should close / page navigates away
    const stillOnCreate = page.url().includes('/stories/create');
    if (!stillOnCreate) {
      return { success: true };
    }

    // Check for error message
    const errorMsg = page.locator('text=Something went wrong').or(
      page.locator('text=Unable to share')
    );
    if (await errorMsg.isVisible({ timeout: 2000 }).catch(() => false)) {
      return { success: false, challenge: 'unknown' };
    }

    return { success: true };
  }

  // Fallback: try the bloks-based story button
  const yourStory = page.locator('[data-bloks-name*="story"]').first();
  if (await yourStory.isVisible({ timeout: 3000 }).catch(() => false)) {
    try {
      await clickElement(page, '[data-bloks-name*="story"]');
    } catch {
      await yourStory.click();
    }
    await sleep(3000);
    return { success: true };
  }

  return { success: false, challenge: 'unknown' };
}
