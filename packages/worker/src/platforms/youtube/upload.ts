import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';
import { typeText } from '../../behavior/keyboard';
import { clickElement } from '../../behavior/mouse';
import fs from 'node:fs';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export interface UploadResult {
  success: boolean;
  videoId?: string;
  challenge?: string;
}

async function addYouTubeEndScreen(
  page: Page,
  videoId: string,
  _personality: PersonalityVector
): Promise<void> {
  // Navigate to the video editor's end screen tab
  await page.goto(`https://studio.youtube.com/video/${videoId}/edit`, {
    waitUntil: 'networkidle',
    timeout: 30000,
  });
  await sleep(2000);

  // Click the "End screen" tab in the left sidebar
  const endScreenTab = page
    .locator('ytve-left-nav-item:has-text("End screen")')
    .or(page.locator('a[href*="end_screen"]'))
    .or(page.locator('[tab-id="end_screen"]'))
    .first();

  if (!await endScreenTab.isVisible({ timeout: 8000 }).catch(() => false)) return;
  await endScreenTab.click();
  await sleep(2000);

  // Add element button
  const addElementBtn = page
    .locator('ytcp-button:has-text("Add element")')
    .or(page.locator('button:has-text("Add element")'))
    .first();
  if (!await addElementBtn.isVisible({ timeout: 6000 }).catch(() => false)) return;
  await addElementBtn.click();
  await sleep(1000);

  // Select "Subscribe" element
  const subscribeOption = page
    .locator('[label="Subscribe"]')
    .or(page.locator('ytve-end-screen-element-selector-item:has-text("Subscribe")'))
    .first();
  if (await subscribeOption.isVisible({ timeout: 4000 }).catch(() => false)) {
    await subscribeOption.click();
    await sleep(800);
  }

  // Add a second element — "Best for viewer" video recommendation
  if (await addElementBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await addElementBtn.click();
    await sleep(800);
    const bestForViewer = page
      .locator('[label="Best for viewer"]')
      .or(page.locator('ytve-end-screen-element-selector-item:has-text("Best for viewer")'))
      .first();
    if (await bestForViewer.isVisible({ timeout: 4000 }).catch(() => false)) {
      await bestForViewer.click();
      await sleep(800);
    }
  }

  // Save
  const saveBtn = page
    .locator('ytcp-button[id="save-button"]')
    .or(page.locator('button:has-text("Save")'))
    .first();
  if (await saveBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await saveBtn.click();
    await sleep(2000);
  }
}

export async function uploadYouTubeVideo(
  page: Page,
  videoData: {
    videoPath: string;
    title: string;
    description: string;
    tags: string[];
    isShort?: boolean;
    addEndScreen?: boolean;
  },
  personality: PersonalityVector
): Promise<UploadResult> {
  // Verify file exists before attempting upload
  if (!fs.existsSync(videoData.videoPath)) {
    return { success: false };
  }

  // Navigate to YouTube Studio
  await page.goto('https://studio.youtube.com', {
    waitUntil: 'networkidle',
    timeout: 30000,
  });
  await sleep(2000);

  // Click Upload / Create button — humanized
  try {
    await clickElement(page, 'ytcp-button[id="upload-button"], button:has-text("Upload videos"), #upload-icon');
  } catch {
    const uploadBtn = page
      .locator('ytcp-button[id="upload-button"]')
      .or(page.locator('button:has-text("Upload videos")'))
      .or(page.locator('#upload-icon'));
    await uploadBtn.click();
  }
  await sleep(1500);

  // File input
  const fileInput = page.locator('input[type="file"]').first();
  await fileInput.setInputFiles(videoData.videoPath);
  await sleep(3000);

  // Title
  const titleInput = page.locator('#textbox[aria-label*="title" i]').or(
    page.locator('ytcp-form-input-container:has-text("Title") #textbox')
  ).first();

  if (await titleInput.isVisible({ timeout: 10000 }).catch(() => false)) {
    await titleInput.click({ clickCount: 3 }); // select all existing text
    await sleep(300);
    await typeText(page, videoData.title, personality);
  }
  await sleep(800);

  // Description
  const descInput = page.locator('#description-textarea #textbox').or(
    page.locator('ytcp-form-input-container[id="description-textarea"] #textbox')
  ).first();
  if (await descInput.isVisible().catch(() => false)) {
    await descInput.click();
    await sleep(300);
    await typeText(page, videoData.description, personality);
  }
  await sleep(800);

  // Tags (click "More options" if needed)
  const moreOptions = page.locator('ytcp-button:has-text("More options")');
  if (await moreOptions.isVisible({ timeout: 3000 }).catch(() => false)) {
    await moreOptions.click();
    await sleep(1000);
  }
  const tagsInput = page.locator('input[aria-label*="tags" i]').or(
    page.locator('ytcp-form-input-container[id="tags"] input')
  ).first();
  if (await tagsInput.isVisible({ timeout: 3000 }).catch(() => false)) {
    await tagsInput.click();
    for (const tag of videoData.tags.slice(0, 500 / 5)) {
      await typeText(page, tag, personality);
      await page.keyboard.press('Enter');
      await sleep(300);
    }
  }

  // "Not made for kids" radio
  const notForKids = page.locator('[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]').or(
    page.locator('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]')
  );
  if (await notForKids.isVisible({ timeout: 3000 }).catch(() => false)) {
    await notForKids.click();
  }
  await sleep(500);

  // Next through steps (Video elements, Checks, Visibility)
  for (let step = 0; step < 3; step++) {
    const nextBtn = page.locator('ytcp-button[id="next-button"]').or(
      page.locator('button:has-text("Next")')
    ).first();
    if (await nextBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await nextBtn.click();
      await sleep(2000);
    }
  }

  // Poll for upload completion — waitForSelector with :not() attribute selectors
  // is unreliable in Shadow DOM; poll the progress attribute directly instead
  const uploadDeadline = Date.now() + 10 * 60 * 1000; // 10 min max
  while (Date.now() < uploadDeadline) {
    const progressEl = page.locator('ytcp-video-upload-progress').first();
    const isVisible = await progressEl.isVisible().catch(() => false);
    if (!isVisible) break; // Element gone = upload complete
    const progress = await progressEl.getAttribute('progress').catch(() => null);
    if (progress === '100' || progress === null) break;
    await sleep(5000);
  }

  // Set visibility to Public
  const visibilityBtn = page.locator('ytcp-text-dropdown-trigger[id="privacy"]');
  if (await visibilityBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await visibilityBtn.click();
    await sleep(800);
    const publicOption = page.locator('tp-yt-paper-item:has-text("Public")').first();
    await publicOption.click();
    await sleep(500);
  }

  // Publish / Save button
  const publishBtn = page.locator('ytcp-button[id="done-button"]').or(
    page.locator('button:has-text("Publish")').or(page.locator('button:has-text("Save")'))
  ).first();
  await publishBtn.click();
  await sleep(4000);

  // Extract video ID from URL
  const finalUrl = page.url();
  const videoIdMatch = finalUrl.match(/video\/([a-zA-Z0-9_-]{11})/);
  const videoId = videoIdMatch?.[1];

  // Close dialog if it appears
  const closeBtn = page.locator('ytcp-button[id="close-button"]').first();
  if (await closeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await closeBtn.click();
  }

  // Add end screen elements (subscribe + best-for-viewer recommendation)
  if (videoId && videoData.addEndScreen && !videoData.isShort) {
    await addYouTubeEndScreen(page, videoId, personality).catch(() => {});
  }

  return { success: true, videoId };
}
