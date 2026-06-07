import type { Page } from 'playwright';
import type { PersonalityVector } from '@ghoststack/shared';
import { typeText } from '../../behavior/keyboard';
import { clickElement } from '../../behavior/mouse';
import crypto from 'node:crypto';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function generateTOTP(secret: string): string {
  // Strict Base32 — see instagram/login.ts:generateTOTP for rationale.
  const base32Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleanSecret = secret.replace(/\s|=+$/g, '').toUpperCase();
  if (!/^[A-Z2-7]+$/.test(cleanSecret)) {
    throw new Error('Invalid Base32 TOTP secret: contains non-Base32 characters');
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

export interface YouTubeLoginResult {
  success: boolean;
  challenge?: 'captcha' | '2fa' | 'phone_verify' | 'suspicious' | 'unknown';
}

export async function youtubeLogin(
  page: Page,
  credentials: { email: string; password: string; totp_secret?: string },
  personality: PersonalityVector
): Promise<YouTubeLoginResult> {
  await page.goto('https://accounts.google.com/signin/v2/identifier?service=youtube', {
    waitUntil: 'networkidle',
    timeout: 30000,
  });
  await sleep(2000 + Math.random() * 1000);

  // Email step
  await clickElement(page, 'input[type="email"]');
  await sleep(400 + Math.random() * 300);
  await typeText(page, credentials.email, personality);
  await sleep(600 + Math.random() * 400);

  try {
    await clickElement(page, '#identifierNext, button:has-text("Next")');
  } catch {
    const nextBtn = page.locator('#identifierNext').or(page.locator('button:has-text("Next")'));
    await nextBtn.click();
  }
  await sleep(2500);

  // Password step
  const passwordField = page.locator('input[type="password"]');
  if (!(await passwordField.isVisible({ timeout: 8000 }).catch(() => false))) {
    return { success: false, challenge: 'unknown' };
  }
  await clickElement(page, 'input[type="password"]');
  await sleep(400 + Math.random() * 300);
  await typeText(page, credentials.password, personality);
  await sleep(600 + Math.random() * 400);

  try {
    await clickElement(page, '#passwordNext, button:has-text("Next")');
  } catch {
    const passwordNext = page.locator('#passwordNext').or(page.locator('button:has-text("Next")'));
    await passwordNext.click();
  }
  await sleep(4000);

  const url = page.url();

  // Suspicious login prompt
  if (url.includes('/challenge') || url.includes('signin/challenge')) {
    // Try to handle 2FA
    const twoFAInput = page.locator('input[aria-label*="code" i]').first();
    if (await twoFAInput.isVisible({ timeout: 4000 }).catch(() => false)) {
      if (credentials.totp_secret) {
        const code = generateTOTP(credentials.totp_secret);
        await twoFAInput.click();
        await typeText(page, code, personality);
        const verifyBtn = page.locator('button:has-text("Next")').or(
          page.locator('button:has-text("Verify")')
        );
        await verifyBtn.click();
        await sleep(4000);
        if (page.url().includes('google.com/myaccount') || page.url().includes('youtube.com')) {
          return { success: true };
        }
        return { success: false, challenge: 'phone_verify' };
      }
      return { success: false, challenge: '2fa' };
    }
    return { success: false, challenge: 'suspicious' };
  }

  // CAPTCHA check
  const captcha = page.locator('iframe[src*="recaptcha"]');
  if (await captcha.isVisible({ timeout: 2000 }).catch(() => false)) {
    return { success: false, challenge: 'captcha' };
  }

  // Success — navigate to YouTube Studio
  if (url.includes('myaccount.google.com') || url.includes('google.com')) {
    await page.goto('https://studio.youtube.com', { waitUntil: 'networkidle', timeout: 20000 });
    return { success: true };
  }

  return { success: false, challenge: 'unknown' };
}
