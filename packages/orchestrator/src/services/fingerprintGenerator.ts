import * as crypto from 'node:crypto';
import type { FingerprintConfig, PersonalityVector } from '@ghoststack/shared';

type OsFamily = 'windows' | 'macos' | 'linux' | 'android' | 'ios';

interface UserAgentTemplate {
  os: OsFamily;
  ua: string;
  platform: string;
}

const USER_AGENTS: UserAgentTemplate[] = [
  // ── Windows Chrome ──────────────────────────────────────────────────────────
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.93 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.116 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.7049.85 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36' },
  // ── Windows Edge ────────────────────────────────────────────────────────────
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36 Edg/136.0.0.0' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0' },
  // ── Windows Firefox ─────────────────────────────────────────────────────────
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:124.0) Gecko/20100101 Firefox/124.0' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0' },
  // ── macOS Chrome ────────────────────────────────────────────────────────────
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.93 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36' },
  // ── macOS Safari ────────────────────────────────────────────────────────────
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Safari/605.1.15' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15' },
  // ── macOS Firefox ───────────────────────────────────────────────────────────
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:124.0) Gecko/20100101 Firefox/124.0' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:125.0) Gecko/20100101 Firefox/125.0' },
  // ── Linux Chrome / Firefox ──────────────────────────────────────────────────
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' },
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36' },
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Linux x86_64; rv:124.0) Gecko/20100101 Firefox/124.0' },
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0' },
  // ── Android Chrome ──────────────────────────────────────────────────────────
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; Redmi Note 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; CPH2609) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; 23049PCD8G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; 22111317I) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.7049.85 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 12; moto g82 5G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  // ── iOS Safari ──────────────────────────────────────────────────────────────
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_7_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPad',
    ua: 'Mozilla/5.0 (iPad; CPU OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' },
  // ── Windows Chrome — more build numbers ─────────────────────────────────────
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.48 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.59 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.72 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.7049.42 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.7049.52 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.35 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.88 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.6943.98 Safari/537.36' },
  // ── Windows Edge — more versions ────────────────────────────────────────────
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.116 Safari/537.36 Edg/136.0.3240.92' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.88 Safari/537.36 Edg/134.0.3124.95' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.6943.98 Safari/537.36 Edg/133.0.3065.92' },
  // ── Windows Firefox ─────────────────────────────────────────────────────────
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:123.0) Gecko/20100101 Firefox/123.0' },
  // ── macOS — more OS versions ─────────────────────────────────────────────────
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_6_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_6_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Safari/605.1.15' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5; rv:127.0) Gecko/20100101 Firefox/127.0' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36' },
  { os: 'macos', platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.93 Safari/537.36' },
  // ── Android — Samsung Galaxy S series ────────────────────────────────────────
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; SM-S926B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; SM-A156B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; SM-A536B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  // ── Android — Google Pixel ───────────────────────────────────────────────────
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 6a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  // ── Android — Xiaomi / Redmi / POCO ─────────────────────────────────────────
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; 2311DRK48G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; 2209116AG) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; 22101320G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; 23078RKD5G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.7049.85 Mobile Safari/537.36' },
  // ── Android — OnePlus / OPPO / Vivo ─────────────────────────────────────────
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; CPH2581) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; CPH2487) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; V2309A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; CPH2557) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  // ── Android — Motorola ──────────────────────────────────────────────────────
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; moto g84 5G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 13; moto g54 5G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.72 Mobile Safari/537.36' },
  // ── iOS — iPhone 15 series ───────────────────────────────────────────────────
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1' },
  // ── iOS — iPhone 14 series ───────────────────────────────────────────────────
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_7_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1' },
  // ── iOS — Chrome on iPhone ───────────────────────────────────────────────────
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/136.0.7103.91 Mobile/15E148 Safari/604.1' },
  { os: 'ios', platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/135.0.7049.83 Mobile/15E148 Safari/604.1' },
  // ── iPad ─────────────────────────────────────────────────────────────────────
  { os: 'ios', platform: 'iPad',
    ua: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
  // ── Linux — Ubuntu / Debian ──────────────────────────────────────────────────
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.72 Safari/537.36' },
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.88 Safari/537.36' },
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0' },
  { os: 'linux', platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0' },
  // ── Windows Chrome — additional entries to reach 100+ ───────────────────────
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.6834.160 Safari/537.36' },
  { os: 'windows', platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.205 Safari/537.36' },
  { os: 'android', platform: 'Linux armv8l',
    ua: 'Mozilla/5.0 (Linux; Android 14; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.6478.122 Mobile Safari/537.36' },
];

interface GpuSpec {
  vendor: string;
  renderer: string;
  os: OsFamily[];
}

const GPU_SPECS: GpuSpec[] = [
  // Windows GPUs
  {
    vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  {
    vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  {
    vendor: 'Google Inc. (Intel)',
    renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  {
    vendor: 'Google Inc. (AMD)',
    renderer: 'ANGLE (AMD, AMD Radeon RX 580 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  {
    vendor: 'Google Inc. (AMD)',
    renderer: 'ANGLE (AMD, AMD Radeon RX 6600 XT Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  // Windows — newer GPUs
  {
    vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  {
    vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  {
    vendor: 'Google Inc. (Intel)',
    renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  {
    vendor: 'Google Inc. (AMD)',
    renderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)',
    os: ['windows'],
  },
  // macOS GPUs — Intel Macs use AMD or Intel; Apple Silicon uses Apple GPU
  {
    vendor: 'Apple',
    renderer: 'Apple M1',
    os: ['macos'],
  },
  {
    vendor: 'Apple',
    renderer: 'Apple M2',
    os: ['macos'],
  },
  // macOS M3
  {
    vendor: 'Apple',
    renderer: 'Apple M3',
    os: ['macos'],
  },
  {
    vendor: 'Intel Inc.',
    renderer: 'Intel Iris Pro OpenGL Engine',
    os: ['macos'],
  },
  {
    vendor: 'ATI Technologies Inc.',
    renderer: 'AMD Radeon Pro 5500M OpenGL Engine',
    os: ['macos'],
  },
  // Linux GPUs
  {
    vendor: 'Mesa/X.org',
    renderer: 'Mesa Intel(R) UHD Graphics 620 (KBL GT2)',
    os: ['linux'],
  },
  {
    vendor: 'X.Org',
    renderer: 'AMD Radeon RX 580 (POLARIS10, DRM 3.42.0, 5.15.0-76-generic, LLVM 14.0.0)',
    os: ['linux'],
  },
  // Android GPUs
  {
    vendor: 'Qualcomm',
    renderer: 'Adreno (TM) 619',
    os: ['android'],
  },
  {
    vendor: 'Qualcomm',
    renderer: 'Adreno (TM) 660',
    os: ['android'],
  },
  {
    vendor: 'ARM',
    renderer: 'Mali-G77 MC9',
    os: ['android'],
  },
  // Android — newer Qualcomm & Samsung
  {
    vendor: 'Qualcomm',
    renderer: 'Adreno (TM) 740',
    os: ['android'],
  },
  {
    vendor: 'Samsung',
    renderer: 'Xclipse 940',
    os: ['android'],
  },
  // iOS GPUs
  {
    vendor: 'Apple',
    renderer: 'Apple A16 GPU',
    os: ['ios'],
  },
  {
    vendor: 'Apple',
    renderer: 'Apple A15 GPU',
    os: ['ios'],
  },
];

interface ScreenResolution {
  width: number;
  height: number;
  weight: number;
}

const SCREEN_RESOLUTIONS: ScreenResolution[] = [
  { width: 1920, height: 1080, weight: 40 },
  { width: 1366, height: 768, weight: 20 },
  { width: 1440, height: 900, weight: 10 },
  { width: 2560, height: 1440, weight: 8 },
  { width: 1280, height: 800, weight: 7 },
  { width: 3840, height: 2160, weight: 4 },
  { width: 1600, height: 900, weight: 5 },
  { width: 1024, height: 768, weight: 3 },
  { width: 2560, height: 1600, weight: 3 },
  { width: 2560, height: 1080, weight: 3 },   // ultrawide
  { width: 1920, height: 1200, weight: 4 },   // 16:10 professional
  { width: 2880, height: 1800, weight: 3 },   // MacBook Pro retina
];

const MOBILE_RESOLUTIONS: ScreenResolution[] = [
  { width: 393, height: 852, weight: 30 },   // iPhone 14 Pro
  { width: 390, height: 844, weight: 25 },   // iPhone 12/13
  { width: 414, height: 896, weight: 20 },   // iPhone 11
  { width: 360, height: 800, weight: 15 },   // Android common
  { width: 412, height: 915, weight: 10 },   // Pixel 6
  { width: 375, height: 667, weight: 8 },    // iPhone SE / older iPhones
  { width: 430, height: 932, weight: 15 },   // iPhone 15 Pro Max
];

const COUNTRY_TIMEZONE: Record<string, string> = {
  IN: 'Asia/Kolkata',
  US: 'America/New_York',
  GB: 'Europe/London',
  DE: 'Europe/Berlin',
  FR: 'Europe/Paris',
  JP: 'Asia/Tokyo',
  AU: 'Australia/Sydney',
  CA: 'America/Toronto',
  BR: 'America/Sao_Paulo',
  SG: 'Asia/Singapore',
  AE: 'Asia/Dubai',
  NG: 'Africa/Lagos',
  ZA: 'Africa/Johannesburg',
  MX: 'America/Mexico_City',
  AR: 'America/Argentina/Buenos_Aires',
  PK: 'Asia/Karachi',
  BD: 'Asia/Dhaka',
  ID: 'Asia/Jakarta',
  PH: 'Asia/Manila',
  NL: 'Europe/Amsterdam',
};

const CITY_TIMEZONE: Record<string, string> = {
  'new york': 'America/New_York',
  'los angeles': 'America/Los_Angeles',
  chicago: 'America/Chicago',
  'san francisco': 'America/Los_Angeles',
  london: 'Europe/London',
  paris: 'Europe/Paris',
  berlin: 'Europe/Berlin',
  tokyo: 'Asia/Tokyo',
  sydney: 'Australia/Sydney',
  mumbai: 'Asia/Kolkata',
  delhi: 'Asia/Kolkata',
  hyderabad: 'Asia/Kolkata',
  bangalore: 'Asia/Kolkata',
  vijayawada: 'Asia/Kolkata',
  chennai: 'Asia/Kolkata',
  singapore: 'Asia/Singapore',
  dubai: 'Asia/Dubai',
  toronto: 'America/Toronto',
  vancouver: 'America/Vancouver',
};

const COUNTRY_LOCALE: Record<string, string> = {
  IN: 'en-IN',
  US: 'en-US',
  GB: 'en-GB',
  DE: 'de-DE',
  FR: 'fr-FR',
  JP: 'ja-JP',
  AU: 'en-AU',
  CA: 'en-CA',
  BR: 'pt-BR',
  SG: 'en-SG',
  AE: 'ar-AE',
  NG: 'en-NG',
  ZA: 'en-ZA',
  MX: 'es-MX',
  AR: 'es-AR',
  PK: 'ur-PK',
  BD: 'bn-BD',
  ID: 'id-ID',
  PH: 'en-PH',
  NL: 'nl-NL',
};

const FONTS_BY_OS: Record<OsFamily, string[]> = {
  windows: [
    'Arial',
    'Arial Black',
    'Book Antiqua',
    'Calibri',
    'Cambria',
    'Century Gothic',
    'Comic Sans MS',
    'Consolas',
    'Courier New',
    'Franklin Gothic Medium',
    'Garamond',
    'Georgia',
    'Haettenschweiler',
    'Impact',
    'Lucida Console',
    'Marlett',
    'Microsoft Sans Serif',
    'Palatino Linotype',
    'Segoe UI',
    'Segoe UI Emoji',
    'Segoe UI Historic',
    'Tahoma',
    'Times New Roman',
    'Trebuchet MS',
    'Verdana',
    'Wingdings',
  ],
  macos: [
    'American Typewriter',
    'Andale Mono',
    'Apple Chancery',
    'Arial',
    'Baskerville',
    'Big Caslon',
    'Copperplate',
    'Courier New',
    'Didot',
    'Futura',
    'Georgia',
    'Gill Sans',
    'Helvetica Neue',
    'Impact',
    'Lucida Grande',
    'Monaco',
    'Optima',
    'Palatino',
    'San Francisco',
    'Times New Roman',
    'Trebuchet MS',
    'Verdana',
  ],
  linux: [
    'Arial',
    'Cantarell',
    'Courier New',
    'DejaVu Sans',
    'DejaVu Serif',
    'FreeMono',
    'FreeSans',
    'FreeSerif',
    'Liberation Mono',
    'Liberation Sans',
    'Liberation Serif',
    'Noto Color Emoji',
    'Open Sans',
    'Times New Roman',
    'Ubuntu',
    'Ubuntu Mono',
    'Verdana',
  ],
  android: [
    'Droid Sans',
    'Droid Serif',
    'Monospace',
    'Noto Color Emoji',
    'Noto Sans',
    'Noto Sans Arabic',
    'Noto Sans Hebrew',
    'Noto Serif',
    'Roboto',
    'Sans-serif',
    'Serif',
  ],
  ios: [
    'American Typewriter',
    'Arial',
    'Baskerville',
    'Copperplate',
    'Courier New',
    'Futura',
    'Georgia',
    'Gill Sans',
    'Helvetica Neue',
    'Optima',
    'Palatino',
    'San Francisco',
    'Times New Roman',
    'Trebuchet MS',
    'Verdana',
  ],
};

// Use crypto.randomInt-backed RNG instead of Math.random. V8's Math.random is
// xorshift128+ — deterministic within a process tick. Two profiles created in
// the same event-loop iteration drew correlated values for UA / GPU / screen /
// fonts — produced fingerprint clusters across the portfolio. crypto.randomInt
// uses the OS CSPRNG and shares no state across calls.
function cryptoRandom(): number {
  // Map crypto.randomInt(0, 2^32) to [0, 1) — matches Math.random's range.
  return crypto.randomInt(0, 0x1_0000_0000) / 0x1_0000_0000;
}

function weightedRandom<T extends { weight: number }>(items: T[]): T {
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  let rand = cryptoRandom() * totalWeight;
  for (const item of items) {
    rand -= item.weight;
    if (rand <= 0) return item;
  }
  return items[items.length - 1]!;
}

function pickRandom<T>(arr: T[]): T {
  return arr[crypto.randomInt(0, arr.length)]!;
}

function randomUint32(): number {
  return crypto.randomInt(0, 0xffffffff);
}

function validateGpuOsCompatibility(
  gpuSpec: GpuSpec,
  os: OsFamily
): boolean {
  return gpuSpec.os.includes(os);
}

export interface GenerateFingerprintInput {
  os_family: OsFamily;
  geo_country: string;
  geo_city: string;
}

export function generateFingerprint(input: GenerateFingerprintInput): FingerprintConfig {
  const { os_family, geo_country, geo_city } = input;

  // Merge built-in pool with any cached refresh entries (non-blocking, sync read)
  let _mergedUAs = USER_AGENTS;
  try {
    const _cacheRaw = require('node:fs').readFileSync(
      require('node:path').join(process.cwd(), '.ua-pool-cache.json'), 'utf-8'
    ) as string;
    const _cache = JSON.parse(_cacheRaw) as { entries: typeof USER_AGENTS };
    if (Array.isArray(_cache.entries) && _cache.entries.length > 0) {
      _mergedUAs = [...USER_AGENTS, ..._cache.entries];
    }
  } catch { /* cache miss — use built-in pool */ }
  const _allUAs = _mergedUAs;

  // Select a matching user agent
  const matchingUAs = _allUAs.filter((ua) => ua.os === os_family);
  const selectedUA = matchingUAs.length > 0 ? pickRandom(matchingUAs) : USER_AGENTS[0]!;

  const isMobile = os_family === 'android' || os_family === 'ios';
  const isIos = os_family === 'ios';

  // Hardware concurrency — must be platform-coherent. The previous code drew
  // from one shared pool, so an iOS profile could report 12 cores (your real
  // host's count) when no real iPhone has more than 6.
  // - iPhone (A15 Bionic onward): 6 logical cores
  // - Android: 4 or 8 (most current devices)
  // - Desktop: 4/8/12/16
  let hardwareConcurrency: number;
  if (isIos) {
    hardwareConcurrency = 6;
  } else if (os_family === 'android') {
    hardwareConcurrency = weightedRandom([
      { value: 4, weight: 35 },
      { value: 8, weight: 65 },
    ]).value;
  } else {
    hardwareConcurrency = weightedRandom([
      { value: 4,  weight: 30 },
      { value: 8,  weight: 45 },
      { value: 12, weight: 15 },
      { value: 16, weight: 10 },
    ]).value;
  }

  // Device memory — Navigator.deviceMemory is clamped to {0.25,0.5,1,2,4,8}.
  // iOS reports values via Sec-CH-Device-Memory; the API exists but real iOS
  // Safari returns the clamped max of 8 (rarely lower). iPhone reality:
  //   iPhone 15 Pro: 8 GB, iPhone 15: 6 GB, iPhone 14: 6 GB
  // The browser-API value is clamped, so 4 or 8 are the only honest answers.
  let deviceMemory: number;
  if (isIos) {
    deviceMemory = cryptoRandom() > 0.5 ? 8 : 4;
  } else if (os_family === 'android') {
    deviceMemory = weightedRandom([
      { value: 2, weight: 15 },
      { value: 4, weight: 40 },
      { value: 8, weight: 45 },
    ]).value;
  } else {
    deviceMemory = weightedRandom([
      { value: 4, weight: 30 },
      { value: 8, weight: 70 },
    ]).value;
  }

  // Screen resolution
  const resolutions = isMobile ? MOBILE_RESOLUTIONS : SCREEN_RESOLUTIONS;
  const resolution = weightedRandom(resolutions);
  const screenWidth = resolution.width;
  const screenHeight = resolution.height;

  // Color depth — desktop browsers report 24, iOS Safari reports 24, Android 24
  const colorDepth = 24;

  // Pixel ratio — must match real device-class values:
  //   iPhone 14/15/15 Pro: 3.0 (super-retina)
  //   iPhone SE / older:   2.0
  //   Android flagship:    3.0–3.5
  //   Android mid-range:   2.0–2.75
  //   Desktop:             1.0 (or 1.25/1.5/2.0 for HiDPI)
  let pixelRatio: number;
  if (isIos) {
    pixelRatio = cryptoRandom() > 0.2 ? 3 : 2;
  } else if (os_family === 'android') {
    pixelRatio = cryptoRandom() > 0.5 ? 3 : 2.75;
  } else {
    pixelRatio = cryptoRandom() > 0.7 ? 2 : 1;
  }

  // GPU — must be compatible with the OS. For iOS we override to an Apple GPU
  // string regardless of what GPU_SPECS contains, because leaking the operator's
  // Intel/AMD/NVIDIA renderer string on an iOS profile is the single biggest
  // tell. Real iOS Safari reports "Apple GPU" via WEBGL_debug_renderer_info.
  let webglVendor: string;
  let webglRenderer: string;
  if (isIos) {
    webglVendor = 'Apple Inc.';
    webglRenderer = 'Apple GPU';
  } else {
    const compatibleGPUs = GPU_SPECS.filter((g) => validateGpuOsCompatibility(g, os_family));
    const selectedGPU = compatibleGPUs.length > 0
      ? pickRandom(compatibleGPUs)
      : { vendor: 'Intel', renderer: 'Intel HD Graphics' };
    webglVendor = selectedGPU.vendor;
    webglRenderer = selectedGPU.renderer;
  }

  // Timezone: try city first, then country, then default to UTC
  const cityKey = geo_city.toLowerCase();
  const timezone =
    CITY_TIMEZONE[cityKey] ??
    COUNTRY_TIMEZONE[geo_country.toUpperCase()] ??
    'UTC';

  // Locale: country-based
  const locale =
    COUNTRY_LOCALE[geo_country.toUpperCase()] ?? 'en-US';

  // Noise seeds
  const canvasNoiseSeed = randomUint32();
  const audioNoiseSeed = randomUint32();

  // Fonts — OS appropriate, with randomized subset so each profile differs slightly
  const allFonts = FONTS_BY_OS[os_family] ?? FONTS_BY_OS['windows'];
  const skipCount = Math.floor(cryptoRandom() * 3); // 0, 1, or 2 to skip
  const shuffled = [...allFonts].sort(() => cryptoRandom() - 0.5);
  const fonts = shuffled.slice(skipCount).sort(); // skip 0-2 fonts, re-sort alphabetically

  // Languages: primary locale + English fallback
  const primaryLang = locale;
  const languages: string[] = [primaryLang];
  if (!primaryLang.startsWith('en')) {
    languages.push('en-US', 'en');
  } else {
    languages.push('en');
  }

  return {
    userAgent: selectedUA.ua,
    platform: selectedUA.platform,
    hardwareConcurrency,
    deviceMemory,
    languages,
    screenWidth,
    screenHeight,
    colorDepth,
    pixelRatio,
    webglVendor,
    webglRenderer,
    timezone,
    locale: primaryLang,
    canvasNoiseSeed,
    audioNoiseSeed,
    fonts,
  };
}

export function generatePersonality(_geoCountry: string): PersonalityVector {
  // Typing speed: normal distribution around 45 WPM
  const typingSpeedWpm = Math.round(25 + cryptoRandom() * 60); // 25–85 WPM

  // Error rate: 1–8%
  const typingErrorRate = parseFloat((0.01 + cryptoRandom() * 0.07).toFixed(3));

  // Scroll velocity: 600–2400 px/s
  const scrollVelocityP50Pxs = Math.round(600 + cryptoRandom() * 1800);

  // Scroll dwell: 800–8000ms
  const scrollDwellP50Ms = Math.round(800 + cryptoRandom() * 7200);

  // Session length: 5–45 minutes
  const sessionLengthP50Min = Math.round(5 + cryptoRandom() * 40);

  // Peak hours: 2–3 hours that are "most active"
  const peakStart = Math.floor(cryptoRandom() * 20) + 2; // 2–21
  const peakHours = [peakStart % 24, (peakStart + 1) % 24, (peakStart + 2) % 24];

  // Quiet hours: typically overnight
  const quietStart = Math.floor(cryptoRandom() * 4) + 1; // 1–4 AM
  const quietHours = [quietStart % 24, (quietStart + 1) % 24, (quietStart + 2) % 24, (quietStart + 3) % 24];

  const engagementStyles: Array<'lurker' | 'chatty' | 'power_user'> = ['lurker', 'chatty', 'power_user'];
  const engagementWeights = [0.4, 0.35, 0.25]; // lurkers are most common
  const rand = cryptoRandom();
  let engagementStyle: 'lurker' | 'chatty' | 'power_user' = 'lurker';
  let cumulative = 0;
  for (let i = 0; i < engagementStyles.length; i++) {
    cumulative += engagementWeights[i]!;
    if (rand <= cumulative) {
      engagementStyle = engagementStyles[i]!;
      break;
    }
  }

  // Emoji use rate: 0–0.8
  const emojiUseRate = parseFloat((cryptoRandom() * 0.8).toFixed(2));

  // Hashtag count distribution: 5 sample counts
  const hashtagBase = Math.floor(cryptoRandom() * 10) + 2;
  const hashtagCountDistribution = [
    hashtagBase,
    hashtagBase + Math.floor(cryptoRandom() * 4),
    hashtagBase + Math.floor(cryptoRandom() * 7),
    hashtagBase + Math.floor(cryptoRandom() * 10),
    Math.min(30, hashtagBase + Math.floor(cryptoRandom() * 15)),
  ].sort((a, b) => a - b);

  return {
    typing_speed_wpm: typingSpeedWpm,
    typing_error_rate: typingErrorRate,
    scroll_velocity_p50_pxs: scrollVelocityP50Pxs,
    scroll_dwell_p50_ms: scrollDwellP50Ms,
    session_length_p50_min: sessionLengthP50Min,
    peak_hours: peakHours,
    quiet_hours: quietHours,
    engagement_style: engagementStyle,
    emoji_use_rate: emojiUseRate,
    hashtag_count_distribution: hashtagCountDistribution,
  };
}
