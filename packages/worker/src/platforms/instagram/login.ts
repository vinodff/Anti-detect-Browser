import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';
import { typeText } from '../../behavior/keyboard';
import { clickElement } from '../../behavior/mouse';
import crypto from 'node:crypto';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function generateTOTP(secret: string): string {
  // RFC 6238 TOTP — Base32 decode then HMAC-SHA1.
  // Strict alphabet: any non-Base32 character (typo, whitespace, "0" instead
  // of "O", '1' instead of 'I') is now rejected. The previous `continue`
  // silently swallowed bad chars and produced a wrong but plausible code,
  // surfacing as mysterious "challenge_required" errors that no one could
  // reproduce because the secret string was almost-right.
  const base32Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleanSecret = secret.replace(/\s|=+$/g, '').toUpperCase();
  if (!/^[A-Z2-7]+$/.test(cleanSecret)) {
    throw new Error(`Invalid Base32 TOTP secret: contains non-Base32 characters`);
  }
  if (cleanSecret.length < 16) {
    throw new Error(`TOTP secret too short (${cleanSecret.length} chars; need at least 16)`);
  }
  let bits = '';
  for (const char of cleanSecret) {
    const idx = base32Chars.indexOf(char);
    bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = Buffer.alloc(Math.floor(bits.length / 8));
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  const epoch = Math.floor(Date.now() / 1000 / 30);
  const counter = Buffer.alloc(8);
  counter.writeBigInt64BE(BigInt(epoch));
  const hmac = crypto.createHmac('sha1', bytes).update(counter).digest();
  const offset = (hmac[hmac.length - 1]! & 0x0f);
  const otp =
    (((hmac[offset]! & 0x7f) << 24) |
      ((hmac[offset + 1]! & 0xff) << 16) |
      ((hmac[offset + 2]! & 0xff) << 8) |
      (hmac[offset + 3]! & 0xff)) %
    1000000;
  return otp.toString().padStart(6, '0');
}

export interface LoginResult {
  success: boolean;
  challenge?: 'captcha' | '2fa' | 'checkpoint' | 'suspicious_login' | 'wrong_account';
  actual_handle?: string;
}

// Read Instagram's currently-active username out of the JS that ships with
// every IG page. Used to verify the post-login session belongs to the right
// account — without this, a stale cookie for a different account silently
// causes posts to go to the wrong place.
//
// Exported so post-action paths (feedPost, reel, stories) can call the same
// check before clicking Share.
export async function readActiveInstagramHandle(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = window as any;
    // Recent IG bundles expose viewer info on multiple keys; try them in order.
    const candidates = [
      w?._sharedData?.config?.viewer?.username,
      w?.__additionalDataLoaded?.user?.username,
      w?.__INITIAL_DATA__?.viewer?.username,
    ];
    for (const c of candidates) if (typeof c === 'string' && c) return c;
    // Fallback: the topbar avatar link's href is /<handle>/
    const a = document.querySelector('a[href^="/"][role="link"] img');
    if (a) {
      const link = a.closest('a') as HTMLAnchorElement | null;
      const m = link?.pathname.match(/^\/([^/]+)\/?$/);
      if (m) return m[1];
    }
    return null;
  }).catch(() => null);
}

export async function instagramLogin(
  page: Page,
  credentials: { email: string; password: string; totp_secret?: string; expectedHandle?: string },
  personality: PersonalityVector
): Promise<LoginResult> {
  await page.goto('https://www.instagram.com/accounts/login/', {
    waitUntil: 'networkidle',
    timeout: 30000,
  });
  await sleep(2000 + Math.random() * 1500);

  // Type username
  await clickElement(page, 'input[name="username"]');
  await sleep(400 + Math.random() * 300);
  await typeText(page, credentials.email, personality);
  await sleep(300 + Math.random() * 400);

  // Tab to password
  await page.keyboard.press('Tab');
  await sleep(200 + Math.random() * 300);
  await typeText(page, credentials.password, personality);
  await sleep(500 + Math.random() * 600);

  // Click login button
  await clickElement(page, 'button[type="submit"]');
  await sleep(3000);

  // Wait for navigation
  try {
    await page.waitForLoadState('networkidle', { timeout: 15000 });
  } catch {
    // timeout is acceptable — check state manually
  }

  const url = page.url();

  // Detect checkpoint / challenge
  if (url.includes('/challenge/') || url.includes('/checkpoint/')) {
    return { success: false, challenge: 'checkpoint' };
  }

  // Detect suspicious login modal
  const suspiciousModal = page.locator('text=Was It You').or(
    page.locator('text=We noticed an unusual login')
  );
  if (await suspiciousModal.isVisible().catch(() => false)) {
    return { success: false, challenge: 'suspicious_login' };
  }

  // Detect CAPTCHA
  const captcha = page.locator('iframe[src*="recaptcha"]').or(
    page.locator('.g-recaptcha')
  );
  if (await captcha.isVisible().catch(() => false)) {
    return { success: false, challenge: 'captcha' };
  }

  // Detect 2FA input — Instagram uses several different selectors across UI versions
  const twoFAInput = page.locator('input[name="verificationCode"]')
    .or(page.locator('input[aria-label*="Security code" i]'))
    .or(page.locator('input[aria-label*="6-digit code" i]'))
    .or(page.locator('input[aria-label*="confirmation code" i]'))
    .or(page.locator('input[autocomplete="one-time-code"]'))
    .or(page.locator('input[placeholder*="code" i]').first());
  if (await twoFAInput.isVisible().catch(() => false)) {
    if (credentials.totp_secret) {
      const code = generateTOTP(credentials.totp_secret);
      await twoFAInput.click();
      await typeText(page, code, personality);
      await clickElement(page, 'button[type="submit"]');
      await sleep(3000);
      const afterUrl = page.url();
      if (afterUrl.includes('/challenge/')) {
        return { success: false, challenge: 'checkpoint' };
      }
      return { success: true };
    }
    return { success: false, challenge: '2fa' };
  }

  // Check if we made it to the feed, then verify the LOGGED-IN account matches
  // what the caller expected. Returning success solely because URL contains
  // "instagram.com" is what let stale cookies for a different account silently
  // post to the wrong profile.
  const feed = page.locator('nav').or(page.locator('[role="main"]'));
  const onFeed = await feed.isVisible().catch(() => false);
  const looksLoggedIn = onFeed || (url.includes('instagram.com') && !url.includes('/login'));
  if (looksLoggedIn) {
    await sleep(1500);
    const actualHandle = await readActiveInstagramHandle(page);
    if (credentials.expectedHandle && actualHandle && actualHandle.toLowerCase() !== credentials.expectedHandle.toLowerCase()) {
      return { success: false, challenge: 'wrong_account', actual_handle: actualHandle };
    }
    return { success: true, actual_handle: actualHandle ?? undefined };
  }

  return { success: false };
}
