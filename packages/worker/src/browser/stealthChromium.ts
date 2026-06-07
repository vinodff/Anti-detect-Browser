import { type Browser, type BrowserContext, type Page, chromium as vanillaChromium } from 'playwright';
import type { FingerprintConfig } from '@ghoststack/shared';
import { buildStealthExtension, cleanupStealthExtension } from './stealthExtension';
// Phantom #8: playwright-extra wraps Playwright's chromium with a plugin
// system. The stealth plugin adds ~17 evasions battle-tested against major
// antibot services on top of our handcrafted spoofs.
// eslint-disable-next-line @typescript-eslint/no-var-requires
import { chromium as extraChromium } from 'playwright-extra';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

// Configure stealth plugin once at module load.
// We disable a few evasions that overlap with our handcrafted init script
// to avoid double-setting the same descriptors (which logs warnings).
const stealth = StealthPlugin();
// We handle these ourselves in STEALTH_INIT_SCRIPT
stealth.enabledEvasions.delete('user-agent-override'); // we set UA in context options
extraChromium.use(stealth);

export interface StealthSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  usedRealChrome: boolean;
  _extDir?: string; // internal: temp extension dir to clean up on close
}

// Detect real Chrome binary on the host. Real Chrome's TLS, JA4, and binary
// signature match what ~70% of internet traffic actually looks like.
// Bundled Chromium has subtle differences platforms now use to flag automation.
function findRealChrome(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          `${process.env['ProgramFiles']}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env['LOCALAPPDATA']}\\Google\\Chrome\\Application\\chrome.exe`,
        ]
      : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/snap/bin/chromium'];

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

// Real Chrome args that match what user-launched Chrome sends.
// Notably we DO NOT use `--headless=new` here; we use `--headless=new` only on
// CI/server. For headed-or-virtual-display environments, prefer `headless: false`.
// Build args at launch time so we can use locale and platform-conditional flags.
// CRITICAL: do NOT include --no-sandbox on Windows — real Chrome always
// runs with the renderer sandbox; Google's anti-takeover system flags
// RendererSandbox=disabled. Only Linux-as-root needs --no-sandbox.
// All --disable-features values flow through this list. Chrome takes only the
// LAST --disable-features flag when the same flag is passed multiple times —
// not the union. Earlier versions of this file emitted three separate
// --disable-features flags (here, plus the gaia-isolation set, plus a proxy
// path UseDnsHttpsSvcb), so only the proxy path's list was honored and
// SigninInterceptBubble was silently re-enabled.
const STEALTH_DISABLE_FEATURES = [
  // From the original "stealth defaults" set
  'IsolateOrigins', 'site-per-process', 'Translate',
  // Profile isolation — prevent Chrome's built-in gaia sign-in propagation
  'SigninInterceptBubble', 'ChromeSigninUserChoice', 'GaiaInfoOnSigninIntercept',
];

function buildStealthArgs(locale: string): string[] {
  const args: string[] = [
    '--disable-blink-features=AutomationControlled',
    '--disable-site-isolation-trials',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-infobars',
    // NOT adding --disable-extensions: real users have extensions; disabling
    // it is itself a bot signal AND blocks our stealth extension injection.
    '--disable-notifications',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-component-update',
    `--disable-features=${STEALTH_DISABLE_FEATURES.join(',')}`,
    `--lang=${locale}`,
    '--enable-features=NetworkService,NetworkServiceInProcess,Http2GreaseSettings,TLS13EarlyData',
    '--ssl-version-min=tls1.2',
    '--force-color-profile=srgb',
    // Prevent LAN IPs from appearing in ICE candidates when no proxy is set.
    // Overridden to disable_non_proxied_udp when a proxy is active (see proxy args below).
    '--force-webrtc-ip-handling-policy=default_public_interface_only',

    // ── Profile isolation flags ───────────────────────────────────────────────
    // --password-store=basic: Force Chrome to store credentials in the profile's
    //   own SQLite file instead of Windows Credential Manager.
    '--password-store=basic',
    // --disable-sync: Prevent Chrome from syncing this profile to a Google account.
    '--disable-sync',
    // --use-mock-keychain: macOS — in-process mock keychain scoped to the user data dir.
    '--use-mock-keychain',
  ];
  // Linux-as-root requires --no-sandbox; never on Windows/macOS where the
  // sandbox is essential and its absence is a bot signal.
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    args.push('--no-sandbox', '--disable-dev-shm-usage');
  }
  return args;
}

// Switches Chromium adds automatically when launched via CDP that platforms
// detect. We tell Playwright to not pass these.
const IGNORE_DEFAULT_ARGS = [
  '--enable-automation',           // exposes navigator.webdriver=true and "Chrome is being controlled" infobar
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-extensions',          // real users have extensions; disabling it is itself a bot signal
  '--disable-hang-monitor',        // automation-specific; real Chrome keeps the hang monitor active
  '--disable-prompt-on-repost',    // automation-specific; real Chrome prompts on repost
  // NOTE: --disable-sync, --password-store=basic, --use-mock-keychain are NOT
  // ignored here — we add them explicitly in buildStealthArgs to enforce per-profile
  // credential isolation. Removing them from Playwright's defaults AND not re-adding
  // them would let Chrome share credentials via OS keychain, causing session bleed.
  '--metrics-recording-only',      // only automation tools set this flag
  '--no-service-autorun',          // automation-specific; not set by real Chrome
];

// Detect the actually-installed Chrome major version once at module load.
// The previous fallback hardcoded Chrome 148, while client-hint defaults
// were Chrome 136 and the real TLS handshake matched whatever the host had
// installed (typically Chrome 130-something). That 3-way mismatch is a hard
// signal for DataDome/Cloudflare. Now all three layers agree.
function detectRealChromeMajor(): number {
  const exe = findRealChrome();
  if (!exe) return 136; // safe fallback when no Chrome is installed
  try {
    const { execSync } = require('node:child_process') as typeof import('node:child_process');
    let out: string;
    if (process.platform === 'win32') {
      // Windows: query the file version directly, never run chrome.exe --version
      // (which spawns a real browser and exits non-zero on some installs).
      const ps = `(Get-Item ${JSON.stringify(exe)}).VersionInfo.ProductVersion`;
      out = execSync(`powershell.exe -NoProfile -Command "${ps}"`, { timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    } else {
      out = execSync(`${JSON.stringify(exe)} --version`, { timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    }
    const m = out.match(/(\d+)\.\d+\.\d+/);
    return m ? parseInt(m[1]!, 10) : 136;
  } catch {
    return 136;
  }
}
const REAL_CHROME_MAJOR = detectRealChromeMajor();

// Fallback UA used when no profile fingerprint is provided (e.g. probes).
// Uses the actually-installed Chrome major so UA + Sec-CH-UA + TLS agree.
const STEALTH_UA =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${REAL_CHROME_MAJOR}.0.0.0 Safari/537.36`;

// Coerce ANY profile fingerprint into a coherent DESKTOP CHROME identity.
//
// Why this exists:
//   Google sign-in (accounts.google.com) runs deep engine-vs-UA consistency
//   checks. An iOS Safari UA on Chrome's Blink/V8 engine is the single most
//   detectable spoof — Safari uses WebKit/JavaScriptCore, Chrome uses Blink/V8.
//   Presenting an iPhone UA through real desktop Chrome triggers the
//   "This browser or app may not be secure" wall every time.
//
//   The manual-login browser IS genuinely desktop Chrome on Windows, so the
//   most believable identity is exactly that. We keep the per-profile bits that
//   make profiles DISTINCT (canvas/audio noise seeds, timezone, locale) so 3
//   Google logins from 3 profiles aren't device-linkable, but we force UA,
//   platform, hardware, and GPU to coherent desktop Windows values.
//
// Result: UA + Sec-CH-UA + TLS + JS engine all agree on "Chrome <major> on
// Windows" → Google login passes, profiles stay distinct.
export function coerceToDesktopFingerprint(
  fp?: Partial<FingerprintConfig> | null
): FingerprintConfig {
  const src = (fp ?? {}) as Partial<FingerprintConfig>;
  // Stable per-profile desktop GPU pick (from the canvas seed so it never drifts)
  const seed = (src.canvasNoiseSeed ?? 0) >>> 0;
  const desktopGPUs: Array<{ vendor: string; renderer: string }> = [
    { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
    { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
    { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
    { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  ];
  // If the source GPU is already a desktop/Windows ANGLE string, keep it for
  // consistency with any prior session; otherwise (e.g. "Apple GPU") replace it.
  const srcRenderer = src.webglRenderer ?? '';
  const isDesktopGpu = /ANGLE|Direct3D|Intel|NVIDIA|AMD|Radeon|GeForce/i.test(srcRenderer);
  const gpu = isDesktopGpu
    ? { vendor: src.webglVendor!, renderer: src.webglRenderer! }
    : desktopGPUs[seed % desktopGPUs.length]!;

  // Hardware concurrency: keep a plausible desktop value derived from seed.
  const coreOptions = [4, 8, 12, 16];
  const hwConcurrency =
    src.hardwareConcurrency && src.hardwareConcurrency >= 4 && src.hardwareConcurrency <= 16 && src.platform === 'Win32'
      ? src.hardwareConcurrency
      : coreOptions[seed % coreOptions.length]!;

  // Common desktop resolutions
  const resPick = [
    { w: 1920, h: 1080 },
    { w: 1536, h: 864 },
    { w: 1366, h: 768 },
    { w: 2560, h: 1440 },
  ][seed % 4]!;

  return {
    userAgent: STEALTH_UA,                 // desktop Chrome, real installed major
    platform: 'Win32',
    hardwareConcurrency: hwConcurrency,
    deviceMemory: 8,
    languages: src.languages ?? ['en-US', 'en'],
    screenWidth: resPick.w,
    screenHeight: resPick.h,
    colorDepth: 24,
    pixelRatio: 1,
    webglVendor: gpu.vendor,
    webglRenderer: gpu.renderer,
    timezone: src.timezone ?? 'America/New_York',   // geo coherence preserved
    locale: src.locale ?? 'en-US',
    canvasNoiseSeed: src.canvasNoiseSeed ?? Math.floor(Math.random() * 0xffffffff),
    audioNoiseSeed: src.audioNoiseSeed ?? Math.floor(Math.random() * 0xffffffff),
    // Always a Windows desktop font list — an iOS profile's Apple fonts would
    // contradict the Win32 platform we're presenting to Google.
    fonts: (src.fonts && src.fonts.length > 0 && src.platform === 'Win32')
      ? src.fonts
      : [
          'Arial', 'Arial Black', 'Calibri', 'Cambria', 'Comic Sans MS',
          'Consolas', 'Courier New', 'Georgia', 'Impact', 'Lucida Console',
          'Microsoft Sans Serif', 'Segoe UI', 'Tahoma', 'Times New Roman',
          'Trebuchet MS', 'Verdana',
        ],
  };
}

// The desktop UA the coercion uses — exported so the manual-login route can
// pin --user-agent to EXACTLY this string, keeping the network header and the
// JS navigator.userAgent identical (a mismatch is itself a detection signal).
export function getDesktopUA(): string {
  return STEALTH_UA;
}

// Build Sec-CH-UA headers that match the given User-Agent.
// Rules:
//   - iOS browsers (CriOS, iPhone/iPad without "Chrome/") → no CH-UA (WebKit doesn't send them)
//   - Android Chrome → mobile=?1, platform=Android
//   - Desktop Chrome/Chromium → mobile=?0, platform derived from UA
function buildClientHints(ua: string, locale: string): Record<string, string> {
  const isIos = /iPhone|iPad/.test(ua) && !/Android/.test(ua);
  if (isIos) {
    // iOS Chrome (CriOS) and Safari don't send Client Hints
    return {
      'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
      'accept-language': `${locale},${locale.split('-')[0]};q=0.9`,
    };
  }

  const isAndroid = /Android/.test(ua);
  const isMobile = isAndroid || /Mobile/.test(ua);

  // Extract Chrome version from UA. Default to the actually-installed Chrome
  // major so UA + Sec-CH-UA + TLS handshake all agree even when the caller
  // passed a non-Chrome UA. The .0.0.0 patch tail mimics Chrome's stable
  // version-padding behaviour.
  const chromeMatch = ua.match(/Chrome\/([\d.]+)/);
  const chromeVersion = chromeMatch ? chromeMatch[1].split('.')[0] : String(REAL_CHROME_MAJOR);
  const fullVersion = chromeMatch ? chromeMatch[1] : `${REAL_CHROME_MAJOR}.0.0.0`;

  const platform = isAndroid ? 'Android'
    : ua.includes('Macintosh') ? 'macOS'
    : ua.includes('Linux') ? 'Linux'
    : 'Windows';

  const platformVersion = isAndroid ? '' : platform === 'Windows' ? '15.0.0' : '14.0.0';

  // GREASE brand token rotates based on Chrome major version (Chromium source: user_agent_utils.cc)
  const { greaseBrand, greaseVersion } = computeGreaseBrand(parseInt(chromeVersion, 10) || REAL_CHROME_MAJOR);

  // Base headers every Chrome variant sends.
  const headers: Record<string, string> = {
    'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
    'accept-language': `${locale},${locale.split('-')[0]};q=0.9`,
    'sec-ch-ua': `"${greaseBrand}";v="${greaseVersion}", "Chromium";v="${chromeVersion}", "Google Chrome";v="${chromeVersion}"`,
    'sec-ch-ua-mobile': isMobile ? '?1' : '?0',
    'sec-ch-ua-platform': `"${platform}"`,
  };

  if (isAndroid) {
    // Real Android Chrome does NOT send sec-ch-ua-arch / -bitness / -model
    // (or sends arch="" and an empty model). Adding "arm" is a Multilogin
    // / GoLogin tell sites grep for. Real Android also omits platform-version.
    // We send only what real Android Chrome sends.
    return headers;
  }

  // Desktop Chrome: full client-hint set.
  if (platformVersion) headers['sec-ch-ua-platform-version'] = `"${platformVersion}"`;
  headers['sec-ch-ua-arch'] = '"x86"';
  headers['sec-ch-ua-bitness'] = '"64"';
  headers['sec-ch-ua-full-version'] = `"${fullVersion}"`;
  headers['sec-ch-ua-full-version-list'] = `"${greaseBrand}";v="${greaseVersion}.0.0.0", "Chromium";v="${fullVersion}", "Google Chrome";v="${fullVersion}"`;
  headers['sec-ch-ua-model'] = '""';
  return headers;
}

// Compute the GREASE brand token Chrome rotates per major version.
// Algorithm from chromium/components/embedder_support/user_agent_utils.cc:
//   greaseChars[major % len] selects the separator char;
//   greaseVersions[major % 3] selects the version number.
function computeGreaseBrand(major: number): { greaseBrand: string; greaseVersion: string } {
  // Safe subset of Chromium GREASE chars — excludes single-quote, backtick, backslash
  // to avoid JS string escaping issues when embedded in the init script template literal.
  const greaseChars = '!#$%&()*+,-./:;<=>?@[]^_{|}~';
  const greaseVersions = ['8', '99', '24'];
  const gc = greaseChars[major % greaseChars.length] ?? '!';
  const gv = greaseVersions[major % 3] ?? '99';
  return { greaseBrand: `Not${gc}A${gc}Brand`, greaseVersion: gv };
}

// Fallback client hints for probe sessions (no fingerprint)
const CLIENT_HINTS: Record<string, string> = buildClientHints(STEALTH_UA, 'en-US');

interface WebGLProfile {
  ints: Record<number, number>;
  floatArrays: Record<number, [number, number]>;
  intArrays: Record<number, [number, number]>;
  isMobile: boolean;
}

function resolveWebGLProfile(vendor: string, renderer: string): WebGLProfile {
  const v = (vendor + ' ' + renderer).toLowerCase();
  let maxTex = 16384;
  let maxAttrib = 16;
  let maxFragUniform = 1024;
  let maxVertUniform = 4096;
  let maxVarying = 32;
  let maxCombinedTex = 80;
  let aliasedLineMax: number = 1;
  let aliasedPointMax: number = 256;
  let vertTexUnits = 16;
  let isMobile = false;

  if (v.includes('nvidia')) {
    maxTex = 32768; aliasedPointMax = 1024;
  } else if (v.includes('intel')) {
    maxTex = 16384; aliasedPointMax = 1;
  } else if (v.includes('amd') || v.includes('radeon')) {
    maxTex = (v.includes('6700') || v.includes('rx 7')) ? 32768 : 16384;
    aliasedPointMax = 4095;
  } else if (v.includes('apple')) {
    maxTex = 16384; maxAttrib = 31; maxFragUniform = 4096; maxVertUniform = 4096;
    maxVarying = 60; maxCombinedTex = 128; aliasedLineMax = 511; aliasedPointMax = 511;
  } else if (v.includes('adreno') || v.includes('qualcomm')) {
    maxTex = 8192; maxFragUniform = 224; maxVertUniform = 256; maxVarying = 16;
    maxCombinedTex = 32; aliasedLineMax = 32; aliasedPointMax = 2048; isMobile = true;
  } else if (v.includes('mali') || v.includes('arm')) {
    maxTex = 8192; maxFragUniform = 224; maxVertUniform = 256; maxVarying = 16;
    maxCombinedTex = 64; aliasedLineMax = 32; aliasedPointMax = 1023; isMobile = true;
  } else if (v.includes('mesa') || v.includes('x.org')) {
    maxTex = 16384; aliasedLineMax = 7; aliasedPointMax = 255; maxCombinedTex = 96;
  }

  return {
    isMobile,
    ints: {
      3553:  maxTex,          // MAX_TEXTURE_SIZE
      34076: maxTex,          // MAX_CUBE_MAP_TEXTURE_SIZE
      34024: maxTex,          // MAX_RENDERBUFFER_SIZE
      34921: maxAttrib,       // MAX_VERTEX_ATTRIBS
      35660: vertTexUnits,    // MAX_VERTEX_TEXTURE_IMAGE_UNITS
      34930: 16,              // MAX_TEXTURE_IMAGE_UNITS
      35661: maxCombinedTex,  // MAX_COMBINED_TEXTURE_IMAGE_UNITS
      36347: maxFragUniform,  // MAX_FRAGMENT_UNIFORM_VECTORS
      36348: maxVarying,      // MAX_VARYING_VECTORS
      36349: maxVertUniform,  // MAX_VERTEX_UNIFORM_VECTORS
      3410:  8,               // RED_BITS
      3411:  8,               // GREEN_BITS
      3412:  8,               // BLUE_BITS
      3413:  8,               // ALPHA_BITS
      3414:  24,              // DEPTH_BITS
      3415:  8,               // STENCIL_BITS
      34945: isMobile ? 4 : 16, // MAX_SAMPLES (WebGL2)
    },
    floatArrays: {
      33901: [1, aliasedLineMax],  // ALIASED_LINE_WIDTH_RANGE
      33902: [1, aliasedPointMax], // ALIASED_POINT_SIZE_RANGE
    },
    intArrays: {
      3386: [maxTex, maxTex],  // MAX_VIEWPORT_DIMS
    },
  };
}

// Build a fingerprint-aware stealth init script. When fp is provided, all
// hardcoded values (UA, screen, WebGL, platform, noise seeds) are replaced
// with the profile's actual fingerprint so every Chrome session looks unique.
// Public alias for callers outside this module (manual-login route etc.)
// that need to inject the same stealth init script into raw Chrome via
// --load-extension. Keeping a separate name lets internal callers keep using
// the original symbol while external imports go through this one.
export function buildInitScriptForFingerprint(fp?: FingerprintConfig): string {
  return buildStealthInitScript(fp);
}

function buildStealthInitScript(fp?: FingerprintConfig): string {
  const ua = fp?.userAgent ?? STEALTH_UA;
  const platform = fp?.platform ?? 'Win32';

  // ── Platform coherence coercion (defense in depth) ──────────────────────────
  // The fingerprint generator now produces platform-coherent values, but profiles
  // stored in the DB BEFORE that fix have leaky combinations (iPhone UA + 12
  // cores + 16 GB + Intel Iris Xe GPU). The reality those values describe does
  // not exist — no iPhone has 12 cores, no iPhone has an Intel GPU. We coerce
  // here based on the UA so even legacy fingerprints render as coherent devices.
  // No-op for fingerprints already coherent with their UA.
  const _isIos = /iPhone|iPad/.test(ua) && !/Android/.test(ua);
  const _isAndroid = /Android/.test(ua);

  let hwConcurrency = fp?.hardwareConcurrency ?? 8;
  let deviceMemory = fp?.deviceMemory ?? 8;
  let pixelRatio = fp?.pixelRatio ?? 1;
  let webglVendor = fp?.webglVendor ?? 'Google Inc. (Intel)';
  let webglRenderer = fp?.webglRenderer ?? 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)';

  if (_isIos) {
    if (hwConcurrency > 6) hwConcurrency = 6;
    if (deviceMemory > 8) deviceMemory = 8;
    if (pixelRatio < 2) pixelRatio = 2;
    if (pixelRatio > 3) pixelRatio = 3;
    if (!/Apple/.test(webglVendor)) {
      webglVendor = 'Apple Inc.';
      webglRenderer = 'Apple GPU';
    }
  } else if (_isAndroid) {
    if (hwConcurrency > 8) hwConcurrency = 8;
    if (deviceMemory > 8) deviceMemory = 8;
    if (pixelRatio < 2) pixelRatio = 2;
    if (!/(Adreno|Mali|PowerVR|Apple)/.test(webglRenderer)) {
      // Don't know which mobile GPU — pick a safe Adreno value
      webglVendor = 'Qualcomm';
      webglRenderer = 'Adreno (TM) 740';
    }
  }

  const languages = fp?.languages ?? ['en-US', 'en'];
  const screenWidth = fp?.screenWidth ?? 1280;
  const screenHeight = fp?.screenHeight ?? 800;
  const colorDepth = fp?.colorDepth ?? 24;
  const webglProfile = resolveWebGLProfile(webglVendor, webglRenderer);
  // CRITICAL: never default to Math.random() for the noise seeds. A random seed
  // per launch means the same profile produces a different canvas/audio hash
  // on every browser restart — real users have a stable GPU hash forever, and
  // platforms like Instagram re-fingerprint on every session and flag the
  // account as "device changed" when the hash drifts. The fingerprint MUST
  // carry these seeds; here we only fall back to a stable zero (which is at
  // least consistent across restarts) and log loudly so a forgotten seed is
  // visible in worker logs rather than silently burning accounts.
  if (fp && (fp.canvasNoiseSeed === undefined || fp.audioNoiseSeed === undefined)) {
    // eslint-disable-next-line no-console
    console.warn(
      '[stealth] FingerprintConfig missing canvasNoiseSeed / audioNoiseSeed — using stable fallback (0). ' +
      'Regenerate the profile fingerprint to get real per-profile entropy.'
    );
  }
  const canvasSeed = fp?.canvasNoiseSeed ?? 0;
  const audioSeed = fp?.audioNoiseSeed ?? 0;
  const isMobile = _isIos || _isAndroid;
  const isIos = _isIos;
  const isChrome = /Chrome\//.test(ua) && !/CriOS/.test(ua);

  return `
(function () {
  // --- 1. navigator.webdriver ---
  Object.defineProperty(Navigator.prototype, 'webdriver', {
    get: () => false,
    configurable: true,
  });

  // --- 2. Remove Playwright automation markers ---
  try { delete window.__playwright; } catch (_) {}
  try { delete window.__pw_manual; } catch (_) {}

  // --- 3. Core navigator overrides ---
  // Patch BOTH prototype AND the instance to cover Chrome's layout where some
  // properties (hardwareConcurrency, deviceMemory, language) are own accessors
  // on the navigator instance itself rather than on Navigator.prototype. If the
  // instance property is configurable we override it; if not we silently skip
  // and rely on the prototype shadow.
  const navOverrides = {
    userAgent: ${JSON.stringify(ua)},
    platform: ${JSON.stringify(platform)},
    hardwareConcurrency: ${hwConcurrency},
    deviceMemory: ${deviceMemory},
    languages: ${JSON.stringify(languages)},
    language: ${JSON.stringify(languages[0] ?? 'en-US')},
    appVersion: ${JSON.stringify(ua.replace('Mozilla/', ''))},
  };
  for (const [key, value] of Object.entries(navOverrides)) {
    const desc = { get: () => value, configurable: true };
    try { Object.defineProperty(Navigator.prototype, key, desc); } catch (_) {}
    try { Object.defineProperty(navigator, key, desc); } catch (_) {}
  }

  // --- 4. navigator.plugins (5 Chrome PDF plugins) ---
  const fakePluginData = [
    { name: 'PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'Chrome PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'Chromium PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'Microsoft Edge PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'WebKit built-in PDF', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
  ];
  function buildFakePlugin(data) {
    const p = Object.create(Plugin.prototype);
    Object.defineProperty(p, 'name', { value: data.name, enumerable: true });
    Object.defineProperty(p, 'filename', { value: data.filename, enumerable: true });
    Object.defineProperty(p, 'description', { value: data.description, enumerable: true });
    Object.defineProperty(p, 'length', { value: 1, enumerable: true });
    return p;
  }
  Object.defineProperty(Navigator.prototype, 'plugins', {
    get: () => {
      const plugins = fakePluginData.map(buildFakePlugin);
      const arr = Object.create(PluginArray.prototype);
      plugins.forEach((p, i) => {
        Object.defineProperty(arr, i, { value: p, enumerable: true });
        Object.defineProperty(arr, p.name, { value: p, enumerable: false });
      });
      Object.defineProperty(arr, 'length', { value: plugins.length, enumerable: false });
      return arr;
    },
    configurable: true,
  });

  // --- 5. Screen / window geometry ---
  try {
    Object.defineProperty(screen, 'width',       { get: () => ${screenWidth},  configurable: true });
    Object.defineProperty(screen, 'height',      { get: () => ${screenHeight}, configurable: true });
    Object.defineProperty(screen, 'availWidth',  { get: () => ${screenWidth},  configurable: true });
    Object.defineProperty(screen, 'availHeight', { get: () => ${screenHeight} - 40, configurable: true });
    Object.defineProperty(screen, 'colorDepth',  { get: () => ${colorDepth}, configurable: true });
    Object.defineProperty(screen, 'pixelDepth',  { get: () => ${colorDepth}, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { get: () => ${pixelRatio}, configurable: true });
    Object.defineProperty(window, 'innerWidth',  { get: () => ${screenWidth},  configurable: true });
    Object.defineProperty(window, 'innerHeight', { get: () => ${screenHeight} - 80, configurable: true });
    Object.defineProperty(window, 'outerWidth',  { get: () => ${screenWidth},  configurable: true });
    Object.defineProperty(window, 'outerHeight', { get: () => ${screenHeight}, configurable: true });
  } catch (_) {}

  // --- 6. window.chrome (only for desktop/Android Chrome UAs) ---
  ${isChrome ? `
  if (!window.chrome) {
    Object.defineProperty(window, 'chrome', {
      writable: true, configurable: true, enumerable: true,
      value: {
        app: {
          isInstalled: false,
          InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
          RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
        },
        runtime: {
          OnInstalledReason: { INSTALL: 'install', UPDATE: 'update' },
          PlatformOs: { MAC: 'mac', WIN: 'win', ANDROID: 'android', LINUX: 'linux' },
          // Do NOT define connect / sendMessage. Real Chrome with no installed
          // extension leaves these undefined. Defining them as functions is a
          // bot tell ("user has an extension that exposes runtime but it's
          // broken"). Sites check typeof chrome.runtime.connect === 'function'.
        },
        loadTimes: function () {
          return {
            requestTime: Date.now() / 1000, startLoadTime: Date.now() / 1000,
            commitLoadTime: Date.now() / 1000, finishDocumentLoadTime: Date.now() / 1000,
            finishLoadTime: Date.now() / 1000, firstPaintTime: Date.now() / 1000,
            firstPaintAfterLoadTime: 0, navigationType: 'Other',
            wasFetchedViaSpdy: true, wasNpnNegotiated: true,
            npnNegotiatedProtocol: 'h2', wasAlternateProtocolAvailable: false, connectionInfo: 'h2',
          };
        },
        csi: function () {
          return { startE: Date.now(), onloadT: Date.now(), pageT: Date.now(), tran: 15 };
        },
      },
    });
  }` : ''}

  // --- 7. Permissions API ---
  // Per-profile permission distribution (P1-24). Every profile shipping the
  // same _permStates object is itself a fingerprint axis Multilogin publishes:
  // real users have varied permission grants (a YouTube viewer often has
  // notifications=granted; an Instagram user has clipboard-read=denied).
  // We seed each permission's state from sessionSeed so each profile has a
  // plausible but unique distribution that stays stable across launches.
  if (navigator.permissions && navigator.permissions.query) {
    const origQuery = navigator.permissions.query.bind(navigator.permissions);
    // Deterministic per-permission choice from the per-profile seed.
    function _pickState(name, weights) {
      let h = sessionSeed;
      for (let i = 0; i < name.length; i++) h = (Math.imul(h, 31) + name.charCodeAt(i)) | 0;
      const r = ((h >>> 0) % 100) / 100;
      let acc = 0;
      for (const opt of weights) {
        acc += opt[1];
        if (r < acc) return opt[0];
      }
      return weights[weights.length - 1][0];
    }
    // Realistic distributions sampled from public Chrome telemetry (Chrome status
    // reports for Permissions API). 'prompt' is the unset default — most users
    // never see the prompt for niche perms.
    const _permStates = {
      notifications:        _pickState('notifications',        [['default',0.55],['granted',0.30],['denied',0.15]]),
      'clipboard-read':     _pickState('clipboard-read',       [['prompt',0.70],['granted',0.20],['denied',0.10]]),
      'clipboard-write':    _pickState('clipboard-write',      [['prompt',0.60],['granted',0.40]]),
      camera:               _pickState('camera',               [['prompt',0.75],['granted',0.15],['denied',0.10]]),
      microphone:           _pickState('microphone',           [['prompt',0.75],['granted',0.15],['denied',0.10]]),
      geolocation:          _pickState('geolocation',          [['prompt',0.65],['granted',0.20],['denied',0.15]]),
      'background-sync':    _pickState('background-sync',      [['granted',0.95],['prompt',0.05]]),
      'persistent-storage': _pickState('persistent-storage',   [['prompt',0.80],['granted',0.20]]),
      push:                 _pickState('push',                 [['prompt',0.70],['granted',0.20],['denied',0.10]]),
      midi:                 _pickState('midi',                 [['prompt',0.90],['granted',0.10]]),
      'payment-handler':    _pickState('payment-handler',      [['prompt',0.85],['granted',0.15]]),
      'speaker-selection':  _pickState('speaker-selection',    [['prompt',0.90],['granted',0.10]]),
      nfc:                  _pickState('nfc',                  [['prompt',0.95],['granted',0.05]]),
      'display-capture':    _pickState('display-capture',      [['prompt',0.85],['granted',0.10],['denied',0.05]]),
      'window-management':  _pickState('window-management',    [['prompt',0.92],['granted',0.08]]),
      'local-fonts':        _pickState('local-fonts',          [['prompt',0.85],['granted',0.15]]),
    };
    navigator.permissions.query = function (parameters) {
      const name = parameters && parameters.name;
      if (name && name in _permStates) {
        return Promise.resolve({ state: _permStates[name], onchange: null });
      }
      return origQuery(parameters);
    };
  }

  // --- 8. Function.prototype.toString (hide our overrides) ---
  // CreepJS and Kasada both detect Proxy-wrapped toString via stack-frame
  // inspection. Replace the Proxy with a plain function whose own .toString
  // looks native. We then expose a global helper window.__hideFn(fn, name)
  // that subsequent patches use to mark themselves as "native-looking".
  const nativeToString = Function.prototype.toString;
  const _proxiedFns = new WeakMap(); // fn -> displayName
  function _spoofedToString() {
    if (_proxiedFns.has(this)) {
      const name = _proxiedFns.get(this) || this.name || '';
      return 'function ' + name + '() { [native code] }';
    }
    return nativeToString.call(this);
  }
  try {
    Object.defineProperty(Function.prototype, 'toString', {
      value: _spoofedToString,
      writable: true, configurable: true,
    });
    // Make our own toString look native too.
    _proxiedFns.set(_spoofedToString, 'toString');
  } catch (_) {}
  // Public helper so every other patch can mark itself native.
  window.__hideFn = function(fn, name) {
    try { _proxiedFns.set(fn, name || (fn && fn.name) || ''); } catch (_) {}
    return fn;
  };
  try { window.__hideFn(navigator.permissions.query, 'query'); } catch (_) {}

  // --- 9. CDC variable cleanup ---
  for (const key of Object.keys(window)) {
    if (/^cdc_/.test(key) || /^\\$cdc_/.test(key)) {
      try { delete window[key]; } catch {}
    }
  }

  // --- 10. WebGL — full parameter table, precision format, debug block ---
  const _WGL = ${JSON.stringify(webglProfile)};
  // Common WebGL2-only pcodes not in the base table. Falling through to the
  // real GPU for these leaks the operator's GPU (e.g. a profile claiming RTX
  // 4090 reports the host's Intel HD 630 for MAX_3D_TEXTURE_SIZE etc.).
  // CreepJS reads ~40 params; the original table covered ~17. Backstop the
  // rest with synthesized values derived from the claimed profile.
  const _WGL_DEFAULTS = {
    32883: _WGL.ints[3553] || 16384,                            // MAX_3D_TEXTURE_SIZE
    35071: _WGL.isMobile ? 256 : 2048,                          // MAX_ARRAY_TEXTURE_LAYERS
    34852: _WGL.isMobile ? 4 : 8,                               // MAX_DRAW_BUFFERS
    35660: 16,                                                  // MAX_VERTEX_TEXTURE_IMAGE_UNITS
    35968: _WGL.isMobile ? 4 : 8,                               // MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS
    35978: _WGL.isMobile ? 4 : 4,                               // MAX_TRANSFORM_FEEDBACK_BUFFERS
    35373: 128,                                                 // MAX_PROGRAM_TEXEL_OFFSET
    37137: _WGL.isMobile ? 32 : 128,                            // MIN_PROGRAM_TEXEL_OFFSET (signed)
    35377: 67108864,                                            // MAX_UNIFORM_BLOCK_SIZE
    35379: 16,                                                  // MAX_UNIFORM_BUFFER_BINDINGS
    37157: _WGL.isMobile ? 16 : 24,                             // MAX_COMBINED_UNIFORM_BLOCKS
    35375: _WGL.isMobile ? 12 : 12,                             // MAX_VERTEX_UNIFORM_BLOCKS
    35376: _WGL.isMobile ? 12 : 12,                             // MAX_FRAGMENT_UNIFORM_BLOCKS
    37154: _WGL.isMobile ? 4 : 4,                               // MAX_VERTEX_OUTPUT_COMPONENTS / VARYING_COMPONENTS
    35657: _WGL.isMobile ? 4 : 4,                               // MAX_FRAGMENT_INPUT_COMPONENTS
    34047: 16,                                                  // MAX_TEXTURE_MAX_ANISOTROPY_EXT
    34076: _WGL.ints[3553] || 16384,                            // MAX_CUBE_MAP_TEXTURE_SIZE
    34921: _WGL.ints[34921] || 16,                              // MAX_VERTEX_ATTRIBS
    34467: 4,                                                   // COMPRESSED_TEXTURE_FORMATS count (returns Uint32Array, handled below)
    33000: 16,                                                  // MAX_ELEMENTS_VERTICES
    33001: 16,                                                  // MAX_ELEMENTS_INDICES
    34068: 0,                                                   // TEXTURE_BINDING_CUBE_MAP
    35071: _WGL.isMobile ? 256 : 2048,                          // MAX_ARRAY_TEXTURE_LAYERS (duplicate, kept for clarity)
  };
  function _patchWebGLContext(Proto) {
    Proto.getParameter = function (p) {
      if (p === 37445) return ${JSON.stringify(webglVendor)};
      if (p === 37446) return ${JSON.stringify(webglRenderer)};
      if (p === 7936)  return ${JSON.stringify(webglVendor)};
      if (p === 7937)  return ${JSON.stringify(webglRenderer)};
      if (p === 7938)  return 'WebGL 2.0 (OpenGL ES 3.0 Chromium)';
      if (p === 35724) return 'WebGL GLSL ES 3.00 (OpenGL ES GLSL ES 3.0 Chromium)';
      if (_WGL.ints[p] !== undefined) return _WGL.ints[p];
      if (_WGL.floatArrays[p]) return new Float32Array(_WGL.floatArrays[p]);
      if (_WGL.intArrays[p]) return new Int32Array(_WGL.intArrays[p]);
      if (_WGL_DEFAULTS[p] !== undefined) return _WGL_DEFAULTS[p];
      // Never fall through to the real GPU — that leaks the operator's hardware.
      // Return 0 for unknown pcodes; matches what locked-down browsers report
      // and breaks no real-site code paths (a missing capability degrades cleanly).
      return 0;
    };
    const _getSPF = Proto.getShaderPrecisionFormat;
    if (_getSPF) {
      Proto.getShaderPrecisionFormat = function (shaderType, precType) {
        // precType: HIGH_FLOAT=36338, MEDIUM_FLOAT=36337, LOW_FLOAT=36336
        //           HIGH_INT=36341,   MEDIUM_INT=36340,   LOW_INT=36339
        const mob = _WGL.isMobile;
        if (precType === 36338) return { rangeMin: 127, rangeMax: 127, precision: 23 };
        if (precType === 36337) return { rangeMin: 127, rangeMax: 127, precision: mob ? 10 : 23 };
        if (precType === 36336) return { rangeMin: 127, rangeMax: 127, precision: mob ? 8  : 23 };
        if (precType === 36341) return { rangeMin: 31, rangeMax: 30, precision: 0 };
        if (precType === 36340) return { rangeMin: 15, rangeMax: 14, precision: 0 };
        if (precType === 36339) return { rangeMin: 8,  rangeMax: 7,  precision: 0 };
        return _getSPF.call(this, shaderType, precType);
      };
    }
    const _getExt = Proto.getExtension;
    // Return a fake debug-info extension so sites can call getParameter(ext.UNMASKED_VENDOR_WEBGL)
    // and receive our spoofed values — returning null is detectable as "webgl blocked".
    const _fakeDebugExt = { UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446 };
    Proto.getExtension = function (name) {
      if (name === 'WEBGL_debug_renderer_info') return _fakeDebugExt;
      if (name === 'WEBGL_debug_shaders') return null;
      return _getExt.call(this, name);
    };
  }
  try { _patchWebGLContext(WebGLRenderingContext.prototype); } catch (_) {}
  try { if (typeof WebGL2RenderingContext !== 'undefined') _patchWebGLContext(WebGL2RenderingContext.prototype); } catch (_) {}

  // --- 11. Canvas fingerprint noise — GPU-realistic LCG algorithm ---
  // Why LCG over Math.sin: 6× faster, integer-only (no float pattern), harder to detect.
  // Coverage: ~20% of pixels (real GPU subpixel variation rate vs 3.1% before).
  // Edge-aware: pixels at anti-aliasing edges get ±2, flat fills get ±1.
  // Channels R/G/B vary independently — mimics ClearType subpixel rendering.
  const sessionSeed = ${canvasSeed};
  // LCG constants picked per-profile so the canvas-noise output's bit pattern
  // does NOT match the Numerical Recipes signature (1664525, 1013904223) that
  // Phantom Protocol published and that CreepJS may grep for. Same profile
  // always picks the same pair (selected via sessionSeed % N) so the noise
  // stays stable across launches. All pairs are full-period 32-bit LCGs.
  const _lcgPairs = [
    [1664525, 1013904223],    // Numerical Recipes
    [1103515245, 12345],       // glibc rand
    [22695477, 1],             // Borland C
    [214013, 2531011],         // Microsoft Visual C
    [69069, 12345],            // Marsaglia
    [1140671485, 12820163],    // Borland Delphi
    [747796405, 2891336453],   // PCG variant
    [1812433253, 1],           // Knuth MMIX 32-bit
  ];
  const _lcgPair = _lcgPairs[(sessionSeed >>> 0) % _lcgPairs.length];
  const _LCG_A = _lcgPair[0];
  const _LCG_C = _lcgPair[1];
  // Per-profile mixing salts for x/y too — the original used 1234567 / 7654321
  // (also published Phantom Protocol constants).
  const _LCG_X = (Math.imul(sessionSeed ^ 0xdeadbeef, 2654435761) | 1);
  const _LCG_Y = (Math.imul(sessionSeed ^ 0xc0ffee, 2654435761) | 1);
  function _lcg(s) { return (Math.imul(s, _LCG_A) + _LCG_C) | 0; }
  function _gpuNoise(data, w, h, seed) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = _lcg(_lcg(seed ^ Math.imul(x, _LCG_X)) ^ Math.imul(y, _LCG_Y));
        if ((s >>> 0) % 5 !== 0) continue;
        const idx = (y * w + x) * 4;
        const r = data[idx];
        let mag = 1;
        if (x > 0 && x < w - 1) {
          const d = data[(y * w + x - 1) * 4] - r + (r - data[(y * w + x + 1) * 4]);
          if (d * d > 400) mag = 2;
        }
        const s1 = _lcg(s), s2 = _lcg(s1), s3 = _lcg(s2);
        const dr = (s1 & 3) < 3 ? ((s1 >> 2) & 1 ? mag : -mag) : 0;
        const dg = (s2 & 3) < 3 ? ((s2 >> 2) & 1 ? mag : -mag) : 0;
        const db = (s3 & 3) < 3 ? ((s3 >> 2) & 1 ? mag : -mag) : 0;
        if (dr) { const v = data[idx]   + dr; data[idx]   = v < 0 ? 0 : v > 255 ? 255 : v; }
        if (dg) { const v = data[idx+1] + dg; data[idx+1] = v < 0 ? 0 : v > 255 ? 255 : v; }
        if (db) { const v = data[idx+2] + db; data[idx+2] = v < 0 ? 0 : v > 255 ? 255 : v; }
      }
    }
  }
  // CRITICAL: noise seed must be a deterministic function of the canvas
  // CONTENT, not a monotonic draw counter. Real GPUs return bit-identical
  // pixels for repeated getImageData on an unchanged backing store. The
  // previous counter approach made the SAME canvas read at t=0 and t=2s
  // produce different hashes — Multilogin specifically patented detecting
  // this "browser is randomizing canvas" tell.
  //
  // We sample 64 pixels from the requested region, hash them with the
  // session seed, and use that hash as the noise seed. Same pixels =
  // same noise applied = same final bytes returned.
  function _contentSeed(data, w, h, seed) {
    let h32 = seed | 0;
    const N = Math.min(64, w * h);
    if (N <= 0) return h32;
    const step = Math.max(1, Math.floor((w * h) / N));
    for (let i = 0; i < N; i++) {
      const idx = ((i * step) | 0) * 4;
      h32 = Math.imul(h32 ^ data[idx]     | 0, 2654435761) | 0;
      h32 = Math.imul(h32 ^ data[idx + 1] | 0, 2654435761) | 0;
      h32 = Math.imul(h32 ^ data[idx + 2] | 0, 2654435761) | 0;
      h32 = Math.imul(h32 ^ data[idx + 3] | 0, 2654435761) | 0;
    }
    // Also mix dimensions so 1×1 reads of identical pixels still differ
    // from 10×10 reads of the same pixel value.
    return Math.imul(h32 ^ ((w << 16) | h), 2654435761) | 0;
  }
  const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.getImageData = function (sx, sy, sw, sh) {
    const imageData = origGetImageData.call(this, sx, sy, sw, sh);
    // Seed is derived from the actual pixel data we're about to return —
    // identical inputs produce identical noise, identical outputs.
    const seed = _contentSeed(imageData.data, sw, sh, sessionSeed);
    _gpuNoise(imageData.data, sw, sh, seed);
    return imageData;
  };
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function () {
    try {
      const ctx = this.getContext('2d');
      if (ctx && this.width > 0 && this.height > 0) {
        const id = origGetImageData.call(ctx, 0, 0, this.width, this.height);
        const seed = _contentSeed(id.data, this.width, this.height, sessionSeed);
        _gpuNoise(id.data, this.width, this.height, seed);
        ctx.putImageData(id, 0, 0);
      }
    } catch {}
    return origToDataURL.apply(this, arguments);
  };
  const origToBlob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
    try {
      const ctx = this.getContext('2d');
      if (ctx && this.width > 0 && this.height > 0) {
        const id = origGetImageData.call(ctx, 0, 0, this.width, this.height);
        const seed = _contentSeed(id.data, this.width, this.height, sessionSeed);
        _gpuNoise(id.data, this.width, this.height, seed);
        ctx.putImageData(id, 0, 0);
      }
    } catch {}
    return origToBlob.call(this, callback, ...args);
  };

  // --- 21. OffscreenCanvas noise (workers bypass HTMLCanvasElement patches) ---
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const _origOffscreen = OffscreenCanvas.prototype.convertToBlob ?? OffscreenCanvas.prototype.toBlob;
      const _origGetCtx = OffscreenCanvas.prototype.getContext;
      OffscreenCanvas.prototype.getContext = function(type, opts) {
        const ctx = _origGetCtx.call(this, type, opts);
        if (ctx && (type === '2d') && ctx.getImageData) {
          const _origGID = ctx.getImageData.bind(ctx);
          ctx.getImageData = function(sx, sy, sw, sh) {
            const id = _origGID(sx, sy, sw, sh);
            _gpuNoise(id.data, sw, sh, sessionSeed);
            return id;
          };
        }
        return ctx;
      };
    }
  } catch {}

  // --- 12. AudioContext fingerprint noise ---
  // Patch getChannelData (primary vector) AND copyFromChannel (secondary vector).
  // Also intercept OfflineAudioContext completion which is the standard probe method.
  const audioSeed = ${audioSeed};
  function _audioJitter(sample, idx) {
    return sample + (((audioSeed ^ idx) >>> 0) % 3 - 1) * 1e-7;
  }
  try {
    const origGetChannelData = AudioBuffer.prototype.getChannelData;
    AudioBuffer.prototype.getChannelData = function (channel) {
      const data = origGetChannelData.call(this, channel);
      for (let i = 0; i < data.length; i += 10) {
        data[i] = _audioJitter(data[i], i);
      }
      return data;
    };
  } catch (_) {}
  try {
    const origCopyFrom = AudioBuffer.prototype.copyFromChannel;
    AudioBuffer.prototype.copyFromChannel = function (dest, channelNumber, startInChannel) {
      origCopyFrom.call(this, dest, channelNumber, startInChannel);
      for (let i = 0; i < dest.length; i += 10) {
        dest[i] = _audioJitter(dest[i], i);
      }
    };
  } catch (_) {}
  // OfflineAudioContext probe: sites render a triangle wave and fingerprint the output.
  // We jitter the completed buffer before startRendering resolves.
  try {
    const origStartRendering = OfflineAudioContext.prototype.startRendering;
    OfflineAudioContext.prototype.startRendering = function () {
      return origStartRendering.call(this).then((buffer) => {
        for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
          const data = buffer.getChannelData(ch);
          for (let i = 0; i < data.length; i += 10) {
            data[i] = _audioJitter(data[i], i ^ (ch * 997));
          }
        }
        return buffer;
      });
    };
  } catch (_) {}

  // --- 13. Source URL leak cleanup ---
  const origPrepareStackTrace = Error.prepareStackTrace;
  Error.prepareStackTrace = function (err, frames) {
    const filtered = frames.filter((f) => {
      const fileName = f.getFileName?.() ?? '';
      return !/(__puppeteer|__playwright|evaluation_script)/.test(fileName);
    });
    return origPrepareStackTrace ? origPrepareStackTrace.call(this, err, filtered) : err.stack;
  };

  // --- 14. Function.prototype.bind native marker ---
  try {
    const origBind = Function.prototype.bind;
    Function.prototype.bind = function (...args) {
      const bound = origBind.apply(this, args);
      Object.defineProperty(bound, 'toString', {
        value: () => 'function () { [native code] }',
        configurable: true,
      });
      return bound;
    };
  } catch {}

  // --- 15. iframe contentWindow.chrome propagation ---
  try {
    const origCreateElement = document.createElement.bind(document);
    document.createElement = function (tagName, options) {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'iframe') {
        el.addEventListener('load', () => {
          try {
            if (el.contentWindow && !el.contentWindow.chrome) {
              Object.defineProperty(el.contentWindow, 'chrome', {
                value: window.chrome, writable: true, configurable: true,
              });
            }
          } catch {}
        });
      }
      return el;
    };
  } catch {}

  // --- 16. WebRTC — ICE candidate filter (keep RTCPeerConnection alive) ---
  // typeof RTCPeerConnection === 'undefined' is a top-3 bot signal checked by
  // DataDome, PerimeterX, and Kasada. We keep the global alive but subclass it
  // to filter ICE candidates so no real IP escapes past the proxy.
  // Chrome flag --force-webrtc-ip-handling-policy=disable_non_proxied_udp prevents
  // non-proxied UDP at the browser level; this JS layer is defence-in-depth.
  try {
    const _origRTC = window.RTCPeerConnection;
    if (_origRTC) {
      const _filterIce = (h) => h ? function(ev) {
        if (ev && ev.candidate && ev.candidate.candidate) {
          const sdp = ev.candidate.candidate;
          // host = LAN IP, srflx = real WAN IP — both expose the operator's IP.
          // relay candidates go through a TURN server and are safe.
          if (/\bhost\b/.test(sdp) || /\bsrflx\b/.test(sdp)) return;
        }
        return h.call(this, ev);
      } : h;
      // Use class (not Proxy) — Kasada detects Proxy on RTCPeerConnection
      class RTCPeerConnection extends _origRTC {
        constructor(config, constraints) { super(config, constraints); }
        set onicecandidate(h) { super.onicecandidate = _filterIce(h); }
        get onicecandidate() { return super.onicecandidate; }
      }
      try { Object.defineProperty(window, 'RTCPeerConnection', { value: RTCPeerConnection, configurable: true }); } catch {}
      try { Object.defineProperty(window, 'webkitRTCPeerConnection', { value: RTCPeerConnection, configurable: true }); } catch {}
    }
  } catch (_) {}

  // --- 17. Battery API (hide ONLY on iOS — Safari never exposed it) ---
  // Hiding getBattery on a Windows Chrome profile is a leak (desktop Chrome
  // exposes it). Hiding it on an iOS profile is correct (iOS Safari removed
  // the Battery API entirely in 2018). Previously we hid it for ALL profiles,
  // which meant a Windows profile leaked the "Battery: not supported" anomaly
  // and an iOS profile that ran via /manual-login (no stealth injection)
  // leaked the operator's REAL battery percentage. Now: iOS hides it, others
  // proxy through to the real getBattery (returns the host's real battery,
  // which for a Windows profile is the operator's machine — fine, since real
  // Windows Chrome would report the host machine's battery anyway).
  ${isIos ? `
  try {
    const _noopBattery = { get: () => undefined, configurable: true };
    try { Object.defineProperty(Navigator.prototype, 'getBattery', _noopBattery); } catch (_) {}
    try { Object.defineProperty(navigator, 'getBattery', _noopBattery); } catch (_) {}
  } catch {}
  ` : ''}

  // --- 17b. navigator.connection / Network Information API ---
  // iOS Safari doesn't expose Navigator.prototype.connection.
  // Desktop Chrome DOES expose it (effectiveType, rtt, downlink, saveData).
  // Hide only on iOS.
  ${isIos ? `
  try {
    const _noConn = { get: () => undefined, configurable: true };
    try { Object.defineProperty(Navigator.prototype, 'connection', _noConn); } catch (_) {}
    try { Object.defineProperty(navigator, 'connection', _noConn); } catch (_) {}
  } catch {}
  ` : ''}

  // --- 17c. navigator.bluetooth (not on iOS Safari) ---
  // Web Bluetooth: iOS Safari does NOT support it. Desktop Chrome does.
  // Hide only for iOS profiles; leave desktop alone so navigator.bluetooth
  // returns the real BluetoothManager (matches real Chrome users).
  ${isIos ? `
  try {
    const _noBT = { get: () => undefined, configurable: true };
    try { Object.defineProperty(Navigator.prototype, 'bluetooth', _noBT); } catch (_) {}
    try { Object.defineProperty(navigator, 'bluetooth', _noBT); } catch (_) {}
  } catch {}
  ` : ''}

  // --- 17d. Intercept new Worker() to patch hardwareConcurrency in Workers ---
  // Worker threads have their own global (WorkerNavigator) which our main-thread
  // patches can't reach. We override the Worker constructor to prepend a patch
  // blob to any worker script. Only worth doing for hardwareConcurrency / deviceMemory
  // since those are the values sites fingerprint through workers.
  try {
    const _OrigWorker = window.Worker;
    const _wcPatch = [
      'try{Object.defineProperty(self,"hardwareConcurrency",{get:()=>' + ${hwConcurrency} + ',configurable:true});}catch(_){}',
      'try{Object.defineProperty(self,"deviceMemory",{get:()=>' + ${deviceMemory} + ',configurable:true});}catch(_){}',
    ].join('');
    window.Worker = function (url, opts) {
      // importScripts() only works in classic workers — skip interception for modules
      if (opts && opts.type === 'module') {
        return new _OrigWorker(url, opts);
      }
      try {
        const importScript = 'importScripts(' + JSON.stringify(String(url)) + ');';
        const combined = new Blob([_wcPatch + ';' + importScript], { type: 'application/javascript' });
        const blobUrl = URL.createObjectURL(combined);
        const worker = new _OrigWorker(blobUrl, opts);
        // Revoke immediately — Worker already has a reference to the blob content;
        // the URL itself is no longer needed and keeping it leaks memory.
        URL.revokeObjectURL(blobUrl);
        return worker;
      } catch (_) {
        return new _OrigWorker(url, opts);
      }
    };
    window.Worker.prototype = _OrigWorker.prototype;
  } catch {}

  // --- 18. Mobile-specific: touch support ---
  ${isMobile ? `
  try {
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5, configurable: true });
  } catch {}
  ` : `
  try {
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 0, configurable: true });
  } catch {}
  `}

  // --- 19. Timezone ---
  // Three layers MUST agree:
  //   1. Intl.DateTimeFormat().resolvedOptions().timeZone — patched here
  //   2. Date.prototype.getTimezoneOffset()                — patched here
  //   3. Playwright contextOptions.timezoneId              — set at launch
  // The previous code patched (1) and (3) but left (2) — the host machine's
  // offset leaked through, contradicting the claimed timezone. CreepJS
  // literally diffs these and flags the mismatch.
  try {
    const _profileTz = ${JSON.stringify(fp?.timezone ?? 'Asia/Kolkata')};
    const _DateTimeFormat = Intl.DateTimeFormat;
    Intl.DateTimeFormat = function(locales, options) {
      if (!options || !options.timeZone) {
        options = Object.assign({}, options, { timeZone: _profileTz });
      }
      return new _DateTimeFormat(locales, options);
    };
    Intl.DateTimeFormat.prototype = _DateTimeFormat.prototype;
    Intl.DateTimeFormat.supportedLocalesOf = _DateTimeFormat.supportedLocalesOf;

    // Compute the per-instant offset (in minutes west of UTC, matching
    // Date.prototype.getTimezoneOffset's sign convention) by formatting the
    // same instant in UTC and in _profileTz, then diffing.
    function _offsetForDate(d) {
      try {
        const utc = new _DateTimeFormat('en-US', {
          timeZone: 'UTC', hour12: false,
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).formatToParts(d);
        const loc = new _DateTimeFormat('en-US', {
          timeZone: _profileTz, hour12: false,
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).formatToParts(d);
        const get = function(parts, type) { const p = parts.find(function(x){return x.type===type;}); return p ? parseInt(p.value, 10) : 0; };
        const toMs = function(parts) {
          return Date.UTC(get(parts,'year'), get(parts,'month')-1, get(parts,'day'),
                          get(parts,'hour') % 24, get(parts,'minute'), get(parts,'second'));
        };
        return Math.round((toMs(utc) - toMs(loc)) / 60000);
      } catch { return 0; }
    }
    const _origGTO = Date.prototype.getTimezoneOffset;
    Date.prototype.getTimezoneOffset = function() {
      return _offsetForDate(this);
    };
    try { if (window.__hideFn) window.__hideFn(Date.prototype.getTimezoneOffset, 'getTimezoneOffset'); } catch (_) {}
    // Mark _origGTO as still-present so toString stays native if something reads it
    void _origGTO;
  } catch (_) {}

  // --- 20. navigator.userAgentData (User-Agent Client Hints JS API) ---
  // Chrome exposes userAgentData even when UA is spoofed to iPhone/Safari.
  // Google OAuth reads this to detect UA mismatch — must match the UA we serve.
  try {
    if ('userAgentData' in navigator) {
      ${isIos ? `
      // iPhone/Safari: WebKit does not expose userAgentData — hide it entirely
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined, configurable: true });
      ` : `
      const _isMobile = ${isMobile};
      const _chromeMatch = ${JSON.stringify(ua)}.match(/Chrome\\/(\\d+)/);
      const _major = _chromeMatch ? _chromeMatch[1] : '136';
      const _majorInt = parseInt(_major, 10) || 136;
      // GREASE brand rotates per Chrome major version (matches real Chrome behaviour).
      // Safe charset: no single-quote, backtick, or backslash to avoid JS string escaping issues.
      const _greaseChars = '!#$%&()*+,-./:;<=>?@[]^_{|}~';
      const _gc = _greaseChars[_majorInt % _greaseChars.length] || '!';
      const _gv = ['8', '99', '24'][_majorInt % 3] || '99';
      const _greaseBrand = 'Not' + _gc + 'A' + _gc + 'Brand';
      const _brands = [
        { brand: _greaseBrand, version: _gv },
        { brand: 'Chromium', version: _major },
        { brand: 'Google Chrome', version: _major },
      ];
      const _platform = _isMobile ? 'Android' : ${JSON.stringify(platform === 'Win32' ? 'Windows' : platform === 'MacIntel' ? 'macOS' : platform === 'Linux x86_64' ? 'Linux' : 'Windows')};
      const _fullVer = (_chromeMatch ? _chromeMatch[0].split('/')[1] : '136.0.7103.114') || '136.0.7103.114';
      const _uaData = {
        brands: _brands,
        mobile: _isMobile,
        platform: _platform,
        getHighEntropyValues: function(_hints) {
          return Promise.resolve({
            brands: _brands,
            mobile: _isMobile,
            platform: _platform,
            platformVersion: _isMobile ? '10' : '15.0.0',
            architecture: _isMobile ? 'arm' : 'x86',
            bitness: '64',
            fullVersionList: [
              { brand: _greaseBrand, version: _gv + '.0.0.0' },
              { brand: 'Chromium', version: _fullVer },
              { brand: 'Google Chrome', version: _fullVer },
            ],
            uaFullVersion: _fullVer,
          });
        },
        toJSON: function() { return { brands: _brands, mobile: _isMobile, platform: _platform }; },
      };
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => _uaData, configurable: true });
      `}
    }
  } catch {}

  // --- 22. Media devices — stable profile-seeded fake IDs ---
  try {
    const _mSeed = ${canvasSeed};
    function _mkDevId(n) {
      let h = (_mSeed ^ (n * 0x9e3779b9)) >>> 0;
      h = ((h ^ (h >>> 16)) * 0x45d9f3b) >>> 0;
      h = ((h ^ (h >>> 16)) * 0x45d9f3b) >>> 0;
      h = (h ^ (h >>> 16)) >>> 0;
      const a = h.toString(16).padStart(8, '0');
      const b = (h * 0x6c62272e).toString(16).padStart(8, '0');
      return (a + b + a + b + a).slice(0, 64);
    }
    const _fakeDev = [
      { kind: 'audioinput',  deviceId: _mkDevId(1), groupId: _mkDevId(10), label: '' },
      { kind: 'audiooutput', deviceId: _mkDevId(2), groupId: _mkDevId(10), label: '' },
      { kind: 'videoinput',  deviceId: _mkDevId(3), groupId: _mkDevId(20), label: '' },
    ];
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
        value: () => Promise.resolve(_fakeDev.map(d => Object.assign(Object.create(InputDeviceInfo && InputDeviceInfo.prototype || Object.prototype), d))),
        configurable: true,
        writable: true,
      });
    }
  } catch {}

  // --- 23. Speech synthesis — mask voice list ---
  try {
    if (typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices) {
      const _origVoices = speechSynthesis.getVoices.bind(speechSynthesis);
      Object.defineProperty(speechSynthesis, 'getVoices', {
        value: function() {
          const voices = _origVoices();
          if (!voices || voices.length === 0) return [];
          const locale = ${JSON.stringify(fp?.locale ?? 'en-US')};
          const lang = locale.slice(0, 2);
          const filtered = voices.filter(v => v.lang && v.lang.startsWith(lang));
          return filtered.length > 0 ? filtered.slice(0, 4) : voices.slice(0, 2);
        },
        configurable: true,
        writable: true,
      });
    }
  } catch {}

  // --- 24. Font Access API — return only profile fonts ---
  try {
    const _profileFonts = ${JSON.stringify(fp?.fonts ?? ['Arial', 'Helvetica Neue', 'Times New Roman', 'Courier New', 'Georgia', 'Verdana'])};
    if ('fonts' in navigator) {
      const _fontSet = {
        query: () => Promise.resolve(_profileFonts.map(f => ({
          postscriptName: f.replace(/\s+/g, ''),
          fullName: f,
          family: f,
          style: 'Regular',
          blob: () => Promise.reject(new Error('Not allowed')),
        }))),
        ready: Promise.resolve(),
        status: 'loaded',
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
        [Symbol.asyncIterator]: async function*() {
          for (const f of _profileFonts) {
            yield { postscriptName: f.replace(/\s+/g, ''), fullName: f, family: f, style: 'Regular' };
          }
        },
      };
      try { Object.defineProperty(Navigator.prototype, 'fonts', { get: () => _fontSet, configurable: true }); } catch {}
      try { Object.defineProperty(navigator, 'fonts', { get: () => _fontSet, configurable: true }); } catch {}
    }
  } catch {}

  // --- 25. performance.now precision reduction ---
  try {
    const _origPerfNow = performance.now.bind(performance);
    Object.defineProperty(performance, 'now', {
      value: function() { return Math.floor(_origPerfNow() * 10) / 10; },
      configurable: true,
      writable: true,
    });
    if (typeof PerformanceObserver !== 'undefined') {
      // Reduce precision of timestamps reported by PerformanceObserver entries
      const _origGetEntries = performance.getEntries.bind(performance);
      performance.getEntries = function() {
        return _origGetEntries().map(e => {
          try { Object.defineProperty(e, 'startTime', { get: () => Math.floor(e.startTime * 10) / 10 }); } catch {}
          return e;
        });
      };
    }
  } catch {}

  // --- 26. navigator.keyboard layout normalization ---
  try {
    if (navigator.keyboard && navigator.keyboard.getLayoutMap) {
      const _origLayout = navigator.keyboard.getLayoutMap.bind(navigator.keyboard);
      Object.defineProperty(navigator.keyboard, 'getLayoutMap', {
        value: function() {
          return _origLayout().catch(() => {
            const m = new Map();
            'qwertyuiopasdfghjklzxcvbnm'.split('').forEach(k => m.set(k, k));
            return m;
          });
        },
        configurable: true,
      });
    }
  } catch {}

  // --- 27. Canvas text noise — defeats font-metric fingerprinting via canvas ---
  try {
    const _origFillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      let h = sessionSeed;
      for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
      const offset = (h >>> 0) % 5 * 0.01;
      return maxWidth !== undefined
        ? _origFillText.call(this, text, x + offset, y, maxWidth)
        : _origFillText.call(this, text, x + offset, y);
    };
    const _origStrokeText = CanvasRenderingContext2D.prototype.strokeText;
    CanvasRenderingContext2D.prototype.strokeText = function (text, x, y, maxWidth) {
      let h = sessionSeed;
      for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
      const offset = (h >>> 0) % 5 * 0.01;
      return maxWidth !== undefined
        ? _origStrokeText.call(this, text, x + offset, y, maxWidth)
        : _origStrokeText.call(this, text, x + offset, y);
    };
    const _origMeasureText = CanvasRenderingContext2D.prototype.measureText;
    CanvasRenderingContext2D.prototype.measureText = function (text) {
      const real = _origMeasureText.call(this, text);
      let h = sessionSeed;
      for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
      const jitter = (h >>> 0) % 7 * 0.01;
      const fakeW = real.width + jitter;
      try {
        const tm = Object.create(TextMetrics.prototype);
        Object.defineProperty(tm, 'width', { get: () => fakeW, enumerable: true });
        for (const p of ['actualBoundingBoxAscent','actualBoundingBoxDescent','actualBoundingBoxLeft','actualBoundingBoxRight','fontBoundingBoxAscent','fontBoundingBoxDescent','emHeightAscent','emHeightDescent','hangingBaseline','alphabeticBaseline','ideographicBaseline']) {
          const v = real[p];
          if (v !== undefined) try { Object.defineProperty(tm, p, { get: () => v, enumerable: true }); } catch {}
        }
        return tm;
      } catch { return real; }
    };
  } catch (_) {}

  // --- 28. Element.getBoundingClientRect jitter — defeats CSS font probing ---
  try {
    const _origGBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      const r = _origGBCR.call(this);
      if (r.width > 0 && r.width < 800 && r.height > 0 && r.height < 120) {
        const jitter = ((sessionSeed ^ (r.width * 137 | 0) ^ (r.height * 31 | 0)) >>> 0) % 4 * 0.01;
        try { return new DOMRect(r.x, r.y, r.width + jitter, r.height); } catch {}
      }
      return r;
    };
  } catch (_) {}

  // --- 29. matchMedia — pointer/hover/prefers-* match claimed device type ---
  try {
    const _isMob = ${isMobile};
    const _origMQL = window.matchMedia.bind(window);
    Object.defineProperty(window, 'matchMedia', {
      value: function (query) {
        const mql = _origMQL(query);
        const q = query.toLowerCase();
        const overrides = [
          ['pointer: coarse',           _isMob],
          ['pointer: fine',             !_isMob],
          ['hover: none',               _isMob],
          ['hover: hover',              !_isMob],
          ['any-pointer: coarse',       _isMob],
          ['any-hover: none',           _isMob],
          ['prefers-color-scheme: dark', false],
          ['prefers-reduced-motion',    false],
        ];
        for (const [k, v] of overrides) {
          if (q.includes(k)) {
            try { Object.defineProperty(mql, 'matches', { get: () => v, configurable: true }); } catch {}
            return mql;
          }
        }
        return mql;
      },
      configurable: true,
      writable: true,
    });
  } catch (_) {}

  // --- 30. screen.orientation + maxTouchPoints — device type consistency ---
  try {
    const _isMobDev = ${isMobile};
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => _isMobDev ? 5 : 0, configurable: true });
    if (screen.orientation) {
      try { Object.defineProperty(screen.orientation, 'type',  { get: () => _isMobDev ? 'portrait-primary' : 'landscape-primary', configurable: true }); } catch {}
      try { Object.defineProperty(screen.orientation, 'angle', { get: () => 0, configurable: true }); } catch {}
    }
  } catch (_) {}

  // --- 31. navigator.vendor / product / productSub — browser consistency ---
  // CreepJS reads via Object.getOwnPropertyDescriptor(Navigator.prototype, 'vendor')
  // to detect instance-shadowing overrides. Patch on the PROTOTYPE so the
  // descriptor lives where the native getter normally lives.
  try {
    const _isChromeBrowser = ${isChrome};
    const _navProto = Object.getPrototypeOf(navigator);
    const _vendorDesc    = { get: () => _isChromeBrowser ? 'Google Inc.' : '', configurable: true };
    const _productSubDesc = { get: () => _isChromeBrowser ? '20030107' : '20100101', configurable: true };
    const _productDesc   = { get: () => 'Gecko', configurable: true };
    try { Object.defineProperty(_navProto, 'vendor', _vendorDesc); } catch {}
    try { Object.defineProperty(_navProto, 'productSub', _productSubDesc); } catch {}
    try { Object.defineProperty(_navProto, 'product', _productDesc); } catch {}
    // Belt-and-suspenders: also set on the instance so direct navigator.vendor
    // reads return the spoofed value even if the prototype set was rejected.
    try { Object.defineProperty(navigator, 'vendor', _vendorDesc); } catch {}
    try { Object.defineProperty(navigator, 'productSub', _productSubDesc); } catch {}
    try { Object.defineProperty(navigator, 'product', _productDesc); } catch {}
  } catch (_) {}

  // --- 32. window.name isolation — prevent cross-origin identity leaks ---
  try {
    if (!window.name) Object.defineProperty(window, 'name', { get: () => '', set: () => {}, configurable: true });
  } catch (_) {}

  // --- 33. HTMLElement.offsetWidth/Height jitter — defeats font-detect.js probing ---
  // font-detect.js measures offsetWidth with test fonts to detect installed fonts.
  // We add a tiny per-element deterministic jitter (±1px at ~15% rate) so that
  // the measured width is ambiguous: cannot distinguish "font X installed (width 42)"
  // from "font X absent (fallback width 41)". Jitter is seeded so same element
  // gives consistent value across multiple reads in the same session.
  try {
    const _origOW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const _origOH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    if (_origOW && _origOW.get) {
      const _getOW = _origOW.get;
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        get() {
          const real = _getOW.call(this);
          if (real > 0 && real < 500) {
            const h = (sessionSeed ^ Math.imul(real | 0, 2654435761)) >>> 0;
            if (h % 7 === 0) return real + (h & 1 ? 1 : -1);
          }
          return real;
        },
        configurable: true,
      });
    }
    if (_origOH && _origOH.get) {
      const _getOH = _origOH.get;
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        get() {
          const real = _getOH.call(this);
          if (real > 0 && real < 200) {
            const h = (sessionSeed ^ Math.imul((real | 0) * 7, 2654435761)) >>> 0;
            if (h % 7 === 0) return real + (h & 1 ? 1 : -1);
          }
          return real;
        },
        configurable: true,
      });
    }
  } catch (_) {}

  // --- 34. Range.getBoundingClientRect / getClientRects — text range probing ---
  // Advanced fingerprinters use Range to probe individual glyph widths (more
  // precise than element offsetWidth). We apply the same jitter pattern.
  try {
    const _origRGBCR = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function () {
      const r = _origRGBCR.call(this);
      if (r.width > 0 && r.width < 500) {
        const jitter = ((sessionSeed ^ (r.width * 137 | 0)) >>> 0) % 3 * 0.01;
        try { return new DOMRect(r.x, r.y, r.width + jitter, r.height); } catch (_) {}
      }
      return r;
    };
    const _origRGCR = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function () {
      const rects = _origRGCR.call(this);
      const arr = [];
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.width > 0 && r.width < 500) {
          const jitter = ((sessionSeed ^ (r.width * 137 | 0) ^ (i * 31)) >>> 0) % 3 * 0.01;
          try { arr.push(new DOMRect(r.x, r.y, r.width + jitter, r.height)); continue; } catch (_) {}
        }
        arr.push(r);
      }
      const rl = (typeof DOMRectList !== 'undefined' ? Object.create(DOMRectList.prototype) : null);
      if (rl) { arr.forEach(function(r, i) { rl[i] = r; }); rl.length = arr.length; rl.item = function(i) { return arr[i]; }; return rl; }
      return arr;
    };
  } catch (_) {}

  // --- 35. navigator.pdfViewerEnabled + cookieEnabled consistency ---
  try {
    Object.defineProperty(navigator, 'pdfViewerEnabled', { get: () => true, configurable: true });
    Object.defineProperty(navigator, 'cookieEnabled', { get: () => true, configurable: true });
    Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true });
    Object.defineProperty(navigator, 'javaEnabled', { value: () => false, configurable: true });
  } catch (_) {}

  // --- 36. Gamepad API — real browsers return empty array; automation may throw ---
  try {
    if (navigator.getGamepads) {
      const _origGamepads = navigator.getGamepads.bind(navigator);
      Object.defineProperty(navigator, 'getGamepads', {
        value: function () {
          try { return _origGamepads(); } catch { return []; }
        },
        configurable: true,
        writable: true,
      });
    }
  } catch (_) {}

  // --- 37. document.hasFocus / visibilityState — automation tabs appear hidden ---
  try {
    // Headless Chrome reports document.hidden=true and hasFocus()=false.
    // These are checked by DataDome and PerimeterX to detect non-interactive tabs.
    const _origHasFocus = document.hasFocus.bind(document);
    Object.defineProperty(document, 'hasFocus', {
      value: function () { try { return _origHasFocus(); } catch { return true; } },
      configurable: true, writable: true,
    });
    try { Object.defineProperty(document, 'hidden', { get: () => false, configurable: true }); } catch {}
    try { Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true }); } catch {}
  } catch (_) {}

  // --- 38. CSS @font-face metric override — 4-descriptor per-font-per-profile seed ---
  // Each of the 20 most-fingerprinted fonts gets 4 independently seeded metric
  // overrides: size-adjust, ascent-override, descent-override, line-gap-override.
  // Combined with sessionSeed this creates 4^20 unique combinations — cross-profile
  // correlation is computationally infeasible even with multiple measurement rounds.
  try {
    const _fs = sessionSeed >>> 0;
    const _fList = [
      'Arial','Arial Black','Calibri','Cambria','Comic Sans MS',
      'Courier New','Georgia','Impact','Lucida Console','Lucida Sans Unicode',
      'Microsoft Sans Serif','Palatino Linotype','Tahoma','Times New Roman',
      'Trebuchet MS','Verdana','Segoe UI','Helvetica','Helvetica Neue','Geneva',
    ];
    const _faceRules = _fList.map((f, i) => {
      // Knuth multiplicative hash per font index — each font gets an independent seed
      const _s = (_fs ^ Math.imul(i + 1, 2654435761)) >>> 0;
      const sizeAdj  = (99.2 + (_s         % 17) * 0.1).toFixed(1); // 99.2–100.8%
      const ascent   = (105.0 + ((_s >> 8)  %  7) * 0.2).toFixed(1); // 105.0–106.2%
      const descent  = (22.0  + ((_s >> 16) %  5) * 0.2).toFixed(1); // 22.0–22.8%
      const lineGap  = (        ((_s >> 24) %  3) * 0.1).toFixed(1); // 0.0–0.2%
      return '@font-face{font-family:\\'' + f + '\\';src:local(\\'' + f + '\\');' +
        'size-adjust:' + sizeAdj + '%;' +
        'ascent-override:' + ascent + '%;' +
        'descent-override:' + descent + '%;' +
        'line-gap-override:' + lineGap + '%}';
    }).join('');
    const _st = document.createElement('style');
    _st.textContent = _faceRules;
    (document.head || document.documentElement).appendChild(_st);
  } catch (_) {}

  // --- 39. navigator.fonts.query consistency — Font Access API reports only profile fonts ---
  // Already handled in section 24 (Font Access API). This section adds defence-in-depth:
  // any site probing document.fonts.check() for profile-claimed fonts that are NOT installed
  // on the host OS will see a negative result. We override FontFaceSet.check() to return
  // true for the profile's declared font list, and false for everything else.
  try {
    const _profileFonts = new Set(${JSON.stringify(fp?.fonts ?? [])}.map(f => f.toLowerCase()));
    if (document.fonts && document.fonts.check) {
      const _origCheck = document.fonts.check.bind(document.fonts);
      document.fonts.check = function(font, text) {
        // font is like '16px Arial' — extract the family name
        const _m = font.match(/(?:^|\\s)([\\w\\s\\-]+)(?:\\s*$|,)/);
        if (_m) {
          const _fam = _m[1].trim().toLowerCase().replace(/['"]/g, '');
          if (_profileFonts.has(_fam)) return true;
          // If not in profile, return false even if OS has it — hides extra fonts
          if (!_profileFonts.has(_fam) && _fam.length > 2) return false;
        }
        return _origCheck(font, text);
      };
    }
  } catch (_) {}

  // --- 40. Notification.permission — headless Chrome returns 'denied'; real users see 'default' ---
  try {
    if (typeof Notification !== 'undefined') {
      Object.defineProperty(Notification, 'permission', {
        get: () => 'default',
        configurable: true,
      });
      // Also patch requestPermission to resolve with 'default' rather than 'denied'
      const _origReqPerm = Notification.requestPermission?.bind(Notification);
      if (_origReqPerm) {
        Object.defineProperty(Notification, 'requestPermission', {
          value: function() { return Promise.resolve('default'); },
          configurable: true,
          writable: true,
        });
      }
    }
  } catch (_) {}

  // --- 41. navigator.storage.estimate() — headless returns near-zero quota; real Chrome reports 100GB+ ---
  try {
    if (navigator.storage && navigator.storage.estimate) {
      // Realistic per-profile quota: 100–150 GB (Chrome allocates per origin from total disk)
      // Usage: 0–50 MB (a profile with some browsing history, cookies, cache)
      const _quota = (100 + ((sessionSeed >>> 0) % 51)) * 1024 * 1024 * 1024;
      const _usage = ((sessionSeed >>> 8) & 0xffff) * 768; // 0–50 MB range
      Object.defineProperty(navigator.storage, 'estimate', {
        value: function() {
          return Promise.resolve({
            quota: _quota,
            usage: _usage,
            usageDetails: {
              caches: Math.floor(_usage * 0.6),
              indexedDB: Math.floor(_usage * 0.3),
              serviceWorkerRegistrations: Math.floor(_usage * 0.1),
            },
          });
        },
        configurable: true,
        writable: true,
      });
    }
  } catch (_) {}

  // --- 42. window.opener isolation and window.name cleanup ---
  // Automation-launched tabs inherit window.opener from the CDP connection;
  // real user-opened tabs may or may not have opener. Set to null for safety.
  try {
    if (window.opener !== null && window.opener !== undefined) {
      try { Object.defineProperty(window, 'opener', { get: () => null, configurable: true }); } catch {}
    }
  } catch (_) {}

  // --- 43. requestAnimationFrame + requestIdleCallback timing normalization ---
  // Headless RAF fires at exactly 60Hz with no variance; headed Chrome has ±1-3ms VSync jitter.
  // Headless rIC always reports 0ms remaining (maxDidTimeout=true); headed gives 40-100ms.
  try {
    const _origRAF = window.requestAnimationFrame;
    if (_origRAF) {
      Object.defineProperty(window, 'requestAnimationFrame', {
        value: function(cb) {
          return _origRAF.call(window, function(ts) {
            const jitter = ((sessionSeed & 0xff) / 128.0 - 1.0) * 2.0;
            return cb(ts + jitter);
          });
        },
        configurable: true, writable: true,
      });
    }
  } catch (_) {}
  try {
    const _origRIC = window.requestIdleCallback;
    if (_origRIC) {
      Object.defineProperty(window, 'requestIdleCallback', {
        value: function(cb, opts) {
          return _origRIC.call(window, function(deadline) {
            return cb({
              didTimeout: deadline.didTimeout,
              timeRemaining: function() {
                const real = deadline.timeRemaining ? deadline.timeRemaining() : 0;
                return real > 0 ? real : 40 + ((sessionSeed >>> 4) & 0x3f);
              },
            });
          }, opts);
        },
        configurable: true, writable: true,
      });
    }
  } catch (_) {}

  // --- 44. navigator.scheduling + navigator.locks stubs ---
  // scheduling.isInputPending() is Chrome 87+ only — its absence flags headless to scheduling libs.
  // navigator.locks.query() failing silently also reveals non-standard environments.
  try {
    if (!navigator.scheduling) {
      Object.defineProperty(Navigator.prototype, 'scheduling', {
        get: () => ({ isInputPending: function() { return false; } }),
        configurable: true,
      });
    }
  } catch (_) {}
  try {
    if (navigator.locks && navigator.locks.query) {
      const _origLQ = navigator.locks.query.bind(navigator.locks);
      Object.defineProperty(navigator.locks, 'query', {
        value: function() {
          return _origLQ().catch(() => ({ held: [], pending: [] }));
        },
        configurable: true, writable: true,
      });
    }
  } catch (_) {}

  // --- 45. WebGL getSupportedExtensions — filter to headed Chrome 136 baseline ---
  // Headless Chrome exposes a different extension set than headed. We filter to the
  // known-headed intersection so the list matches a real Windows Chrome 136 session.
  try {
    const _headedExts = new Set([
      'ANGLE_instanced_arrays','EXT_blend_minmax','EXT_color_buffer_half_float',
      'EXT_disjoint_timer_query','EXT_float_blend','EXT_frag_depth',
      'EXT_shader_texture_lod','EXT_texture_compression_bptc',
      'EXT_texture_compression_rgtc','EXT_texture_filter_anisotropic',
      'EXT_sRGB','KHR_parallel_shader_compile','OES_element_index_uint',
      'OES_fbo_render_mipmap','OES_standard_derivatives','OES_texture_float',
      'OES_texture_float_linear','OES_texture_half_float',
      'OES_texture_half_float_linear','OES_vertex_array_object',
      'WEBGL_color_buffer_float','WEBGL_compressed_texture_s3tc',
      'WEBGL_compressed_texture_s3tc_srgb','WEBGL_debug_renderer_info',
      'WEBGL_depth_texture','WEBGL_draw_buffers','WEBGL_lose_context',
      'WEBGL_multi_draw',
    ]);
    function _patchGSE(Proto) {
      const _origGSE = Proto.getSupportedExtensions;
      if (!_origGSE) return;
      Proto.getSupportedExtensions = function() {
        const real = _origGSE.call(this) || [];
        return real.filter(function(e) { return _headedExts.has(e); });
      };
    }
    try { _patchGSE(WebGLRenderingContext.prototype); } catch (_) {}
    try { if (typeof WebGL2RenderingContext !== 'undefined') _patchGSE(WebGL2RenderingContext.prototype); } catch (_) {}
  } catch (_) {}

  // --- 46. OffscreenCanvas.convertToBlob — apply canvas noise at export time ---
  // Our getImageData patch applies noise, but convertToBlob() renders internally
  // without going through our patched getImageData. This closes that bypass.
  // The ctx.getImageData call below routes through OUR patched version which
  // already applies content-seeded noise — we just need to put it back so the
  // subsequent serialization reads the noised pixels.
  try {
    if (typeof OffscreenCanvas !== 'undefined' && OffscreenCanvas.prototype.convertToBlob) {
      const _origCTB = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = function(opts) {
        try {
          const ctx = this.getContext('2d');
          if (ctx && this.width > 0 && this.height > 0) {
            // Routes through our content-seeded patched getImageData.
            const id = ctx.getImageData(0, 0, this.width, this.height);
            ctx.putImageData(id, 0, 0);
          }
        } catch {}
        return _origCTB.call(this, opts);
      };
    }
  } catch (_) {}

  // --- 47. document.fonts.status — headless fonts may still be loading at script run time ---
  try {
    if (document.fonts) {
      try { Object.defineProperty(document.fonts, 'status', { get: () => 'loaded', configurable: true }); } catch {}
    }
  } catch (_) {}

  // --- 48. document.fonts enumeration ---
  // Real Windows Chrome exposes ~25 fonts via document.fonts.forEach / Symbol.iterator.
  // Headless returns 0 fonts — a primary CreepJS and FingerprintJS signal.
  try {
    if (document.fonts && typeof document.fonts.forEach === 'function') {
      const _winFonts = [
        'Arial','Arial Black','Arial Narrow','Book Antiqua','Bookman Old Style',
        'Calibri','Cambria','Century','Century Gothic','Century Schoolbook',
        'Comic Sans MS','Consolas','Courier New','Georgia','Helvetica',
        'Impact','Lucida Console','Microsoft Sans Serif','Palatino Linotype',
        'Segoe UI','Tahoma','Times New Roman','Trebuchet MS','Verdana','Wingdings',
      ];
      // iOS Safari exposes Apple system fonts only. Real iPhone reports the
      // SF Pro family (the system UI font), plus a small set of legacy
      // PostScript-named fonts. Returning the Windows list on an iOS profile
      // is the single biggest font-fingerprint tell.
      const _iosFonts = [
        '-apple-system','BlinkMacSystemFont','SF Pro','SF Pro Text','SF Pro Display',
        'SF Mono','Helvetica','Helvetica Neue','Avenir','Avenir Next','Georgia',
        'Courier','Courier New','Times','Times New Roman','Arial','Verdana',
        'American Typewriter','Apple Color Emoji','Bradley Hand','Chalkboard SE',
        'Cochin','Damascus','Devanagari Sangam MN','Geeza Pro','Gurmukhi MN',
        'Hiragino Sans','Hoefler Text','Kefa','Khmer Sangam MN','Krungthep',
        'Lao Sangam MN','Marker Felt','Noteworthy','Optima','Palatino',
        'Papyrus','Party LET','Savoye LET','Snell Roundhand','Symbol','Thonburi',
        'Trebuchet MS','Zapfino',
      ];
      // Android Chrome reports Roboto + Noto family.
      const _androidFonts = [
        'Roboto','Roboto Condensed','Roboto Mono','Roboto Slab','Noto Sans',
        'Noto Serif','Noto Mono','Noto Color Emoji','Droid Sans','Droid Serif',
        'Droid Sans Mono','Cutive Mono','Coming Soon','Dancing Script','Carrois Gothic',
      ];
      const _platformFonts = ${isIos ? '_iosFonts' : isMobile ? '_androidFonts' : '_winFonts'};
      const _makeFF = (family) => {
        const ff = {
          family, style: 'normal', weight: 'normal', status: 'loaded',
          display: 'auto', unicodeRange: 'U+0-10FFFF', variant: 'normal',
          stretch: 'normal', featureSettings: 'normal', variationSettings: 'normal',
        };
        try { Object.setPrototypeOf(ff, FontFace.prototype); } catch {}
        return ff;
      };
      const _fakeFF = _platformFonts.map(_makeFF);
      const _origFontsForEach = document.fonts.forEach.bind(document.fonts);
      try { Object.defineProperty(document.fonts, 'size', { get: () => _fakeFF.length, configurable: true }); } catch {}
      // For iOS/Android we ALWAYS return the platform list, ignoring the real
      // host fonts. On desktop we prefer the real fonts (they're consistent
      // with the host's installed Chrome) and fall back to the fake list.
      document.fonts.forEach = function(cb, thisArg) {
        ${isMobile ? `
        _fakeFF.forEach(function(f) { cb.call(thisArg, f, f, document.fonts); });
        ` : `
        const real = [];
        try { _origFontsForEach(function(f) { real.push(f); }); } catch {}
        const all = real.length > 0 ? real : _fakeFF;
        all.forEach(function(f) { cb.call(thisArg, f, f, document.fonts); });
        `}
      };
      try {
        document.fonts[Symbol.iterator] = function*() {
          ${isMobile ? `
          for (let i = 0; i < _fakeFF.length; i++) yield _fakeFF[i];
          ` : `
          const real = [];
          try { _origFontsForEach(function(f) { real.push(f); }); } catch {}
          const all = real.length > 0 ? real : _fakeFF;
          for (let i = 0; i < all.length; i++) yield all[i];
          `}
        };
      } catch {}
    }
  } catch (_) {}

  // --- 49. Sensor API stubs (mobile profiles) ---
  // iOS 13+ requires DeviceMotionEvent.requestPermission() before firing motion events.
  // Absence of this method on a mobile UA is a fingerprinting tell.
  ${isMobile ? `
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && !DeviceMotionEvent.requestPermission) {
      DeviceMotionEvent.requestPermission = function() { return Promise.resolve('granted'); };
    }
  } catch (_) {}
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && !DeviceOrientationEvent.requestPermission) {
      DeviceOrientationEvent.requestPermission = function() { return Promise.resolve('granted'); };
    }
  } catch (_) {}
  ` : '// (non-mobile profile — sensor stubs skipped)'}

  // --- 50. Speech synthesis voices ---
  // getVoices() returns [] in headless. Real Windows Chrome returns 2+ Microsoft
  // SAPI voices; iOS Safari returns ~50 Apple voices. CreepJS counts them; the
  // SET of names is also a fingerprint axis. Pick the voice list based on the
  // claimed platform. Previously every profile reported the same Windows voice
  // list — iOS profiles leaked "Microsoft David" which is the obvious tell.
  try {
    if (typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices) {
      const _origGV = speechSynthesis.getVoices.bind(speechSynthesis);
      const _winVoices = [
        { name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true,  default: true,  voiceURI: 'Microsoft David - English (United States)' },
        { name: 'Microsoft Zira - English (United States)',  lang: 'en-US', localService: true,  default: false, voiceURI: 'Microsoft Zira - English (United States)' },
        { name: 'Google US English',                         lang: 'en-US', localService: false, default: false, voiceURI: 'Google US English' },
        { name: 'Google UK English Female',                  lang: 'en-GB', localService: false, default: false, voiceURI: 'Google UK English Female' },
        { name: 'Google UK English Male',                    lang: 'en-GB', localService: false, default: false, voiceURI: 'Google UK English Male' },
      ];
      const _iosVoices = [
        { name: 'Samantha',  lang: 'en-US', localService: true, default: true,  voiceURI: 'com.apple.ttsbundle.Samantha-compact' },
        { name: 'Aaron',     lang: 'en-US', localService: true, default: false, voiceURI: 'com.apple.ttsbundle.siri_Aaron_en-US_compact' },
        { name: 'Nicky',     lang: 'en-US', localService: true, default: false, voiceURI: 'com.apple.ttsbundle.siri_Nicky_en-US_compact' },
        { name: 'Karen',     lang: 'en-AU', localService: true, default: false, voiceURI: 'com.apple.ttsbundle.Karen-compact' },
        { name: 'Daniel',    lang: 'en-GB', localService: true, default: false, voiceURI: 'com.apple.ttsbundle.Daniel-compact' },
        { name: 'Moira',     lang: 'en-IE', localService: true, default: false, voiceURI: 'com.apple.ttsbundle.Moira-compact' },
        { name: 'Tessa',     lang: 'en-ZA', localService: true, default: false, voiceURI: 'com.apple.ttsbundle.Tessa-compact' },
        { name: 'Rishi',     lang: 'en-IN', localService: true, default: false, voiceURI: 'com.apple.ttsbundle.Rishi-compact' },
      ];
      const _voices = ${isIos ? '_iosVoices' : '_winVoices'}.map(function(v) {
        try { return Object.assign(Object.create(SpeechSynthesisVoice.prototype), v); } catch { return v; }
      });
      speechSynthesis.getVoices = function() {
        const real = _origGV();
        // For iOS profiles we ALWAYS return the iOS voice list — even if the
        // real host has Windows voices, returning those leaks the platform.
        ${isIos ? 'return _voices;' : 'return (real && real.length > 0) ? real : _voices;'}
      };
    }
  } catch (_) {}

  // --- 51. navigator.mediaDevices.enumerateDevices ---
  // Desktop returns 3–5 entries (multiple speakers, mic, camera).
  // iOS Safari returns exactly 1 audioinput + 1 audiooutput before permission,
  // and DOES NOT expose audiooutput at all before mic permission. Real
  // iPhone enumerate output:
  //   [ { kind: 'audioinput', deviceId: '...', groupId: '...', label: '' } ]
  // Returning a desktop-shaped list (4 entries with Realtek labels) was the
  // most obvious tell — every iOS profile said it had 4 speakers + a camera.
  try {
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      const _origED = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      const _devHex = function(salt) {
        let s = (sessionSeed ^ salt) >>> 0;
        let h = '';
        for (let i = 0; i < 32; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; h += (s & 0xf).toString(16); }
        return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
      };
      const _desktopDevices = [
        { kind: 'audioinput',  deviceId: 'default',         groupId: 'default',             label: '' },
        { kind: 'audioinput',  deviceId: _devHex(0x1a2b3c), groupId: _devHex(0xaabbcc),     label: '' },
        { kind: 'videoinput',  deviceId: _devHex(0x2b3c4d), groupId: _devHex(0xbbccdd),     label: '' },
        { kind: 'audiooutput', deviceId: 'default',         groupId: 'default',             label: '' },
        { kind: 'audiooutput', deviceId: _devHex(0x3c4d5e), groupId: _devHex(0xaabbcc),     label: '' },
      ];
      const _iosDevices = [
        { kind: 'audioinput', deviceId: _devHex(0xa1b2c3), groupId: _devHex(0xaabbcc), label: '' },
      ];
      const _fakeDevices = ${isIos ? '_iosDevices' : '_desktopDevices'};
      navigator.mediaDevices.enumerateDevices = function() {
        ${isIos ? `
        // For iOS we ALWAYS return the iOS-shaped list. Returning the real
        // (host) device list would leak the operator's Realtek + Bluetooth
        // headphone names, which is exactly what deviceinfo.me showed.
        return Promise.resolve(_fakeDevices);
        ` : `
        return _origED().then(function(real) {
          return (real && real.length > 0) ? real : _fakeDevices;
        }).catch(function() { return _fakeDevices; });
        `}
      };
    }
  } catch (_) {}

  // --- 52. navigator.keyboard.getLayoutMap ---
  // Chrome 69+ Keyboard API. Its absence or inability to resolve flags headless
  // to scheduling-aware bot detectors.
  try {
    if (!navigator.keyboard) {
      Object.defineProperty(Navigator.prototype, 'keyboard', {
        get: function() {
          return {
            getLayoutMap: function() {
              return Promise.resolve(new Map([
                ['KeyA','a'],['KeyB','b'],['KeyC','c'],['KeyD','d'],['KeyE','e'],
                ['KeyF','f'],['KeyG','g'],['KeyH','h'],['KeyI','i'],['KeyJ','j'],
                ['KeyK','k'],['KeyL','l'],['KeyM','m'],['KeyN','n'],['KeyO','o'],
                ['KeyP','p'],['KeyQ','q'],['KeyR','r'],['KeyS','s'],['KeyT','t'],
                ['KeyU','u'],['KeyV','v'],['KeyW','w'],['KeyX','x'],['KeyY','y'],
                ['KeyZ','z'],['Space',' '],['Enter','\\r'],['Backspace','\\b'],
              ]));
            },
            lock: function() { return Promise.resolve(); },
            unlock: function() {},
          };
        },
        configurable: true,
      });
    }
  } catch (_) {}

  // --- 54. Service Worker patching ---
  // Service workers run in their own ServiceWorkerGlobalScope and see the REAL
  // navigator.userAgent, hardwareConcurrency, deviceMemory, etc. — NOT our
  // spoofed values. Instagram, YouTube and Gmail all install service workers
  // that post telemetry from inside the worker; without this patch, the SW
  // reports the operator's real machine spec, instantly correlating profiles.
  //
  // Approach: wrap ServiceWorkerContainer.register so the script the SW loads
  // is preceded by a tiny patch shim that overrides navigator in the SW global.
  // The shim runs BEFORE the original SW code via importScripts of a blob URL.
  try {
    if (navigator.serviceWorker && typeof navigator.serviceWorker.register === 'function') {
      const _swPatchShim = [
        '(function(){try{',
        'Object.defineProperty(navigator,"userAgent",{get:function(){return ' + JSON.stringify(ua) + ';},configurable:true});',
        'Object.defineProperty(navigator,"hardwareConcurrency",{get:function(){return ' + hwConcurrency + ';},configurable:true});',
        'Object.defineProperty(navigator,"deviceMemory",{get:function(){return ' + deviceMemory + ';},configurable:true});',
        'Object.defineProperty(navigator,"language",{get:function(){return ' + JSON.stringify(languages[0] ?? 'en-US') + ';},configurable:true});',
        'Object.defineProperty(navigator,"languages",{get:function(){return ' + JSON.stringify(languages) + ';},configurable:true});',
        'Object.defineProperty(navigator,"platform",{get:function(){return ' + JSON.stringify(platform) + ';},configurable:true});',
        '}catch(e){}})();',
      ].join('');
      const _origSWRegister = navigator.serviceWorker.register.bind(navigator.serviceWorker);
      navigator.serviceWorker.register = function(scriptURL, opts) {
        try {
          // Resolve relative URLs against the document base. Skip blob: and
          // data: URLs — they already wrap user content and re-wrapping breaks
          // type:'module' workers anyway.
          const absUrl = (typeof scriptURL === 'string')
            ? new URL(scriptURL, document.baseURI).toString()
            : (scriptURL && scriptURL.href);
          if (!absUrl || /^(blob|data):/.test(absUrl)) {
            return _origSWRegister(scriptURL, opts);
          }
          // For classic workers, importScripts is the cleanest injection point.
          // For module workers we cannot importScripts; fall back to raw text fetch + Blob.
          const isModule = !!(opts && opts.type === 'module');
          if (!isModule) {
            const wrapperJs = _swPatchShim + 'importScripts(' + JSON.stringify(absUrl) + ');';
            const blob = new Blob([wrapperJs], { type: 'application/javascript' });
            const blobUrl = URL.createObjectURL(blob);
            return _origSWRegister(blobUrl, opts);
          }
          // Module SW: fetch source and prepend shim. Failure falls back to
          // registering the original URL (better SW than no SW).
          return fetch(absUrl, { credentials: 'same-origin' })
            .then(function(r) { return r.text(); })
            .then(function(src) {
              const blob = new Blob([_swPatchShim + src], { type: 'application/javascript' });
              return _origSWRegister(URL.createObjectURL(blob), opts);
            })
            .catch(function() { return _origSWRegister(scriptURL, opts); });
        } catch (_) {
          return _origSWRegister(scriptURL, opts);
        }
      };
    }
  } catch (_) {}

  // --- 53. CSS media query normalization ---
  // Headless has no media environment; prefers-reduced-motion and
  // prefers-color-scheme may mismatch real user defaults and flag automation.
  try {
    const _origMM = window.matchMedia;
    if (_origMM) {
      Object.defineProperty(window, 'matchMedia', {
        value: function(query) {
          if (/prefers-reduced-motion\s*:\s*reduce/.test(query)) {
            const mql = Object.create(MediaQueryList.prototype);
            Object.defineProperties(mql, {
              matches:            { value: false, configurable: true },
              media:              { value: query, configurable: true },
              onchange:           { value: null, writable: true, configurable: true },
              addListener:        { value: function() {}, configurable: true },
              removeListener:     { value: function() {}, configurable: true },
              addEventListener:   { value: function() {}, configurable: true },
              removeEventListener:{ value: function() {}, configurable: true },
              dispatchEvent:      { value: function() { return true; }, configurable: true },
            });
            return mql;
          }
          return _origMM.call(window, query);
        },
        writable: true, configurable: true,
      });
    }
  } catch (_) {}

})();
`.trim();
}

// Phantom #5: stable per-profile cookie jars. Probes pass a profileId so
// cookies + localStorage persist across probe runs, making the browser
// look like a returning user rather than spawning a fresh identity each time.
const STEALTH_JAR_ROOT = path.join(os.homedir(), '.ghoststack', 'stealth-jars');

// Per-profile launch mutex. Prevents two concurrent launch requests for the
// same profile ID from both calling launchPersistentContext on the same
// userDataDir simultaneously, which causes Chrome's SingletonLock to deadlock.
const _profileLaunchLock = new Set<string>();

// Remove stale Chrome lock files left behind by a crash or force-kill.
// Chrome creates SingletonLock (and on Linux SingletonSocket, SingletonCookie)
// in the userDataDir to prevent two Chrome instances from using the same profile.
// If Chrome crashed, the lock remains and the next launchPersistentContext either
// errors out or silently connects to a ghost process.
function cleanSingletonLock(userDataDir: string): void {
  const lockFiles = [
    'SingletonLock',
    'SingletonCookie',
    'SingletonSocket',
    path.join('Default', '.parentlock'),
  ];
  for (const f of lockFiles) {
    try {
      const p = path.join(userDataDir, f);
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
      }
    } catch {
      // Non-fatal — if we can't delete it Chrome will handle the conflict itself
    }
  }
}

export async function launchStealthBrowser(options?: {
  locale?: string;
  timezone?: string;
  userDataDir?: string;
  profileId?: string;  // when provided, uses a stable per-profile cookie jar
  headless?: boolean;  // probes pass true; interactive logins pass false
  fingerprint?: FingerprintConfig;
  // Geolocation override — coords matching the proxy/profile geo. The
  // navigator.geolocation API must agree with the IP's location or it's an
  // instant mismatch flag. Pass the resolved city-center coords here.
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  proxy?: {
    server: string;       // e.g. "http://host:port" or "socks5://host:port"
    username?: string;
    password?: string;
  };
}): Promise<StealthSession> {
  const realChromePath = findRealChrome();
  const usedRealChrome = realChromePath !== null;
  // Default headed for visibility; probes opt-in to headless
  const headless = options?.headless ?? false;

  const fp = options?.fingerprint;
  const ua = fp?.userAgent ?? STEALTH_UA;
  const locale = fp?.locale ?? options?.locale ?? 'en-US';
  const timezone = fp?.timezone ?? options?.timezone ?? 'Asia/Kolkata';
  const screenW = fp?.screenWidth ?? 1280;
  const screenH = fp?.screenHeight ?? 800;
  const pixelRatio = fp?.pixelRatio ?? 1;
  const mobile = fp ? /iPhone|iPad|Android/.test(fp.userAgent) : false;
  const clientHints = fp ? buildClientHints(fp.userAgent, locale) : CLIENT_HINTS;
  const initScript = buildStealthInitScript(fp);

  // Resolve user data directory:
  //   1. Explicit userDataDir wins
  //   2. profileId => stable ~/.ghoststack/stealth-jars/<id>/
  //   3. fallback => random temp dir (one-shot session)
  const userDataDir =
    options?.userDataDir ??
    (options?.profileId
      ? path.join(STEALTH_JAR_ROOT, options.profileId)
      : path.join(os.tmpdir(), 'ghoststack-stealth-' + Math.random().toString(36).slice(2, 10)));
  fs.mkdirSync(userDataDir, { recursive: true });

  // Per-profile mutex: reject concurrent launches for the same userDataDir.
  // Two simultaneous launches would race on Chrome's SingletonLock and one
  // would silently connect to the other's window, sharing the wrong session.
  // Key on userDataDir (always defined) so callers that pass userDataDir
  // without profileId still acquire the same lock as callers that pass both.
  const lockKey = userDataDir;
  if (_profileLaunchLock.has(lockKey)) {
    throw new Error(
      `Profile "${lockKey}" is already launching — wait for it to finish before launching again.`
    );
  }
  _profileLaunchLock.add(lockKey);
  // Track release so any throw between here and launchPersistentContext()
  // still releases the mutex. Without this, an EACCES on buildStealthExtension
  // (or any other pre-launch step) bricks the profile until process restart.
  let _lockReleased = false;
  const _releaseLock = () => { if (!_lockReleased) { _lockReleased = true; _profileLaunchLock.delete(lockKey); } };

  // Clean stale Chrome lock files from crashes. Must run AFTER mkdirSync and
  // BEFORE launchPersistentContext — a stale SingletonLock causes Playwright
  // to silently reuse the crashed Chrome's window instead of starting fresh.
  cleanSingletonLock(userDataDir);

  // For iOS UA profiles: Chrome always emits low-entropy Sec-CH-UA headers at
  // the network layer even when extraHTTPHeaders overrides them, because the
  // hint is generated in the browser process before JS/extension code runs.
  // iOS Safari doesn't send Client Hints at all, so we disable them entirely.
  const isIosSession = fp ? (/iPhone|iPad/.test(fp.userAgent) && !/Android/.test(fp.userAgent)) : false;

  // Build proxy args. We collect per-launch extra --disable-features values
  // separately and merge them with the global STEALTH_DISABLE_FEATURES list,
  // because Chrome only honors the LAST --disable-features flag.
  const extraDisableFeatures: string[] = [];
  if (isIosSession) {
    extraDisableFeatures.push('ClientHints', 'AcceptCHFrame', 'SendCHBestEffortHeader');
  }
  // ── Network-leak hardening (applies on EVERY launch, proxied or not) ──────
  // CRITICAL: these were previously gated behind "a proxy is set", which meant
  // an unproxied profile leaked the real IPv6 directly and WebRTC exposed the
  // real public IP. We now always disable IPv6 + QUIC and force WebRTC through
  // the proxy path. RTCPeerConnection stays alive (its absence is a bot tell),
  // it just can't gather candidates that bypass the proxy.
  const proxyArgs: string[] = [];
  // AAAA / IPv6 leak prevention — without this an IPv4 proxy is bypassed by a
  // direct IPv6 connection that egresses on the real ISP.
  extraDisableFeatures.push('UseDnsHttpsSvcb');
  proxyArgs.push('--disable-ipv6');
  // QUIC (HTTP/3 over UDP) bypasses TCP/SOCKS proxies → real IP. Off always.
  proxyArgs.push('--disable-quic');
  if (options?.proxy?.server) {
    let proxyUrl = options.proxy.server;
    // NOTE: Chrome's --proxy-server understands socks5:// (NOT socks5h://,
    // which is a curl/Firefox convention and causes ERR_NO_SUPPORTED_PROXIES).
    // Chrome's SOCKS5 implementation already resolves DNS remotely through the
    // proxy, so socks5:// is leak-free on its own — no scheme rewrite needed.
    if (options.proxy.username && options.proxy.password) {
      try {
        const u = new URL(proxyUrl);
        u.username = encodeURIComponent(options.proxy.username);
        u.password = encodeURIComponent(options.proxy.password);
        proxyUrl = u.toString();
      } catch {
        // URL parse failed — pass as-is and let Chrome handle it
      }
    }
    proxyArgs.push(`--proxy-server=${proxyUrl}`);
    proxyArgs.push('--proxy-bypass-list=<-loopback>');
    // All non-proxied UDP silenced — WebRTC must traverse the proxy or fall
    // back to TCP. The real public IP never appears in STUN candidates.
    proxyArgs.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  } else {
    // No proxy: still hide local/LAN IPs from WebRTC. (The caller should have
    // refused to launch via the geo-leak guard, but defense-in-depth.)
    proxyArgs.push('--force-webrtc-ip-handling-policy=default_public_interface_only');
  }

  // Merge all --disable-features values into a single flag at the end so Chrome
  // honors every requested disable, not just the last one. The flag is appended
  // AFTER buildStealthArgs (which contains the base list) so it overrides cleanly.
  const mergedDisableFeatures = [...STEALTH_DISABLE_FEATURES, ...extraDisableFeatures];
  // Drop the base WebRTC policy + any base --disable-features; proxyArgs now
  // always sets the correct WebRTC policy (proxied or not), and we emit one
  // merged --disable-features at the end.
  const baseArgs = buildStealthArgs(locale).filter(
    (a) => !a.startsWith('--disable-features=') && !a.startsWith('--force-webrtc-ip-handling-policy=')
  );
  const finalArgs = [
    ...baseArgs,
    ...proxyArgs.filter((a) => !a.startsWith('--disable-features=')),
    `--disable-features=${Array.from(new Set(mergedDisableFeatures)).join(',')}`,
  ];

  const launchOpts = {
    headless,
    args: finalArgs,
    ignoreDefaultArgs: IGNORE_DEFAULT_ARGS,
    userAgent: ua,
    viewport: { width: screenW, height: screenH },
    locale,
    timezoneId: timezone,
    colorScheme: 'light' as const,
    screen: { width: screenW, height: screenH },
    deviceScaleFactor: pixelRatio,
    isMobile: mobile,
    hasTouch: mobile,
    extraHTTPHeaders: clientHints,
    // Geolocation API coherence: navigator.geolocation returns coords matching
    // the proxy/profile geo, not the host's real GPS. Granted so sites that
    // request location get the spoofed value instead of a permission prompt.
    ...(options?.geolocation ? {
      geolocation: {
        latitude: options.geolocation.latitude,
        longitude: options.geolocation.longitude,
        accuracy: options.geolocation.accuracy ?? 50 + Math.random() * 60,
      },
      permissions: ['geolocation'],
    } : {}),
    // Use installed Chrome binary if available — its TLS/JA4 signature matches
    // a huge population of real users, which is the single biggest stealth win.
    // NEVER use channel:'chrome' as fallback: on Windows it uses Chrome's IPC to
    // find a running instance, which can redirect the launch to an existing
    // signed-in window instead of creating an isolated new process.
    ...(realChromePath ? { executablePath: realChromePath } : {}),
  };

  // Headed sessions:
  //   - Use vanilla playwright (playwright-extra silently ignores headless:false)
  //   - Inject stealth script via Chrome extension (Manifest V3, world:MAIN)
  //     Extension injection bypasses CDP Page.addScriptToEvaluateOnNewDocument,
  //     which Google OAuth detects as automation. Extensions are transparent to
  //     Google's checks because real users also install extensions.
  //
  // Headless probe sessions:
  //   - Use playwright-extra (stealth plugin adds headless-specific evasions)
  //   - Fall back to context.addInitScript (--load-extension doesn't work headless)
  let extDir: string | undefined;
  try {
    if (!headless) {
      // For iOS profiles, ALSO strip Chrome-generated UA-CH headers at the
      // network layer via declarativeNetRequest. Without this dNR rule, Chrome
      // emits its own Sec-CH-UA brand list ("Chromium 148") regardless of the
      // --user-agent flag we set, leaking that this is Chrome 148 not Safari.
      const iosStripHeaders = isIosSession ? [
        'Sec-CH-UA', 'Sec-CH-UA-Mobile', 'Sec-CH-UA-Platform', 'Sec-CH-UA-Platform-Version',
        'Sec-CH-UA-Arch', 'Sec-CH-UA-Bitness', 'Sec-CH-UA-Full-Version',
        'Sec-CH-UA-Full-Version-List', 'Sec-CH-UA-Model', 'Sec-CH-UA-WoW64',
        'Sec-CH-Device-Memory', 'Sec-CH-DPR', 'Sec-CH-Viewport-Width', 'Sec-CH-Viewport-Height',
        'Sec-CH-Prefers-Color-Scheme', 'Sec-CH-Prefers-Reduced-Motion', 'Sec-CH-Prefers-Reduced-Transparency',
        'Device-Memory', 'DPR', 'Downlink', 'ECT', 'RTT', 'Viewport-Width',
      ] : undefined;
      extDir = buildStealthExtension(initScript, {
        stripRequestHeaders: iosStripHeaders,
        diagnosticTag: `launch:${options?.profileId ?? 'noid'}:${isIosSession ? 'ios' : 'desktop'}`,
      });
      launchOpts.args = [
        ...launchOpts.args,
        `--load-extension=${extDir}`,
        `--disable-extensions-except=${extDir}`,
      ];
    }
  } catch (e) {
    // Extension build failure (EACCES, ENOSPC) would have leaked the launch
    // mutex forever. Release before re-throwing so retries can succeed.
    _releaseLock();
    throw e;
  }

  let context: import('playwright').BrowserContext;
  try {
    const launcher = headless ? extraChromium : vanillaChromium;
    context = await launcher.launchPersistentContext(userDataDir, launchOpts);
  } catch (e) {
    _releaseLock();
    throw e;
  }
  // Release on successful launch as well — the lock only guards the launch
  // sequence itself, not the live session lifetime.
  _releaseLock();

  // Always inject via CDP — ensures navigator patches run even if the extension
  // silently fails (wrong Chrome version, flag blocked, MV3 timing issue).
  // For headed sessions the extension also runs (belt-and-suspenders).
  await context.addInitScript(initScript);

  // Strip / correct Client Hint headers at the network layer.
  // Chrome generates these in the browser process before any JS runs, so JS
  // patches and --disable-features flags alone are insufficient for Chrome 110+.
  // We intercept every request and rewrite the headers to match the profile.
  if (isIosSession) {
    // iOS Safari never sends Client Hints at all — strip every CH header.
    const iosStripHeaders = [
      'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'sec-ch-ua-arch',
      'sec-ch-ua-bitness', 'sec-ch-ua-full-version', 'sec-ch-ua-full-version-list',
      'sec-ch-ua-model', 'sec-ch-ua-platform-version', 'sec-ch-ua-wow64',
      'sec-ch-device-memory', 'sec-ch-dpr', 'sec-ch-prefers-color-scheme',
      'sec-ch-prefers-reduced-motion', 'sec-ch-prefers-reduced-transparency',
      'sec-ch-viewport-height', 'sec-ch-viewport-width',
      'device-memory', 'dpr', 'downlink', 'ect', 'rtt', 'viewport-width',
    ];
    await context.route('**/*', async (route) => {
      const headers = { ...route.request().headers() };
      for (const h of iosStripHeaders) delete headers[h];
      try { await route.continue({ headers }); } catch { await route.continue(); }
    });
  } else if (fp) {
    // Android/Chrome: override Device-Memory and DPR to match the profile fingerprint.
    await context.route('**/*', async (route) => {
      const headers = { ...route.request().headers() };
      const memStr = String(fp.deviceMemory);
      const dprStr = String(fp.pixelRatio);
      if (headers['device-memory']) headers['device-memory'] = memStr;
      if (headers['sec-ch-device-memory']) headers['sec-ch-device-memory'] = memStr;
      if (headers['dpr']) headers['dpr'] = dprStr;
      if (headers['sec-ch-dpr']) headers['sec-ch-dpr'] = dprStr;
      try { await route.continue({ headers }); } catch { await route.continue(); }
    });
  }

  // Persistent context already creates a default page — reuse it
  const page = context.pages()[0] ?? (await context.newPage());

  // Bring the browser window to the foreground so the user can see it.
  // No-op in headless mode.
  if (!headless) {
    await page.bringToFront().catch(() => {});
  }

  // The Browser object from launchPersistentContext is accessed via context.browser()
  const browser = context.browser() as Browser;

  return { browser, context, page, usedRealChrome, _extDir: extDir };
}

export async function closeStealthSession(session: StealthSession): Promise<void> {
  // For persistent contexts, closing the context closes the browser
  await session.context.close().catch(() => {});
  // Clean up the temp extension dir written for this session
  if (session._extDir) cleanupStealthExtension(session._extDir);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function randBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

// Type text with realistic per-character delay (no instant `.fill()` which is a tell)
async function humanType(page: Page, selector: string, text: string): Promise<void> {
  await page.click(selector);
  for (const ch of text) {
    await page.keyboard.type(ch, { delay: randBetween(60, 180) });
  }
}

// Move mouse along a Bezier-ish curve to a target element before clicking it.
// Real users don't teleport their cursor.
async function humanHoverAndClick(page: Page, selector: string): Promise<void> {
  const el = page.locator(selector).first();
  const box = await el.boundingBox();
  if (!box) {
    await el.click();
    return;
  }
  const targetX = box.x + box.width / 2 + randBetween(-box.width * 0.2, box.width * 0.2);
  const targetY = box.y + box.height / 2 + randBetween(-box.height * 0.2, box.height * 0.2);

  // Step the mouse in 12-20 increments along a curve
  const steps = Math.floor(randBetween(12, 20));
  const startX = randBetween(100, 400);
  const startY = randBetween(100, 300);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Quadratic ease-out
    const eased = 1 - Math.pow(1 - t, 2);
    const x = startX + (targetX - startX) * eased + randBetween(-2, 2);
    const y = startY + (targetY - startY) * eased + randBetween(-2, 2);
    await page.mouse.move(x, y);
    await sleep(randBetween(8, 25));
  }
  await sleep(randBetween(100, 350));
  await page.mouse.click(targetX, targetY);
}

// Phantom #2: Navigate to a target URL by going through Google search first.
// Sets a Google search referrer + builds cookie history that real users have.
// Falls back to direct navigation on any error so the caller can continue.
export async function navigateViaSearch(
  page: Page,
  searchQuery: string,
  targetHostMatch: string,
  fallbackUrl: string
): Promise<void> {
  try {
    // Step 1: Google
    await page.goto('https://www.google.com/', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await sleep(randBetween(1500, 3000));

    // Step 2: Handle cookie consent if shown (EU + some other locales)
    const consentBtn = page.locator(
      'button:has-text("Accept all"), button:has-text("I agree"), button:has-text("Reject all"), #L2AGLb'
    ).first();
    if (await consentBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await consentBtn.click().catch(() => {});
      await sleep(randBetween(800, 1800));
    }

    // Step 3: Type query in the search box
    const searchBox = page.locator('textarea[name="q"], input[name="q"]').first();
    if (!(await searchBox.isVisible({ timeout: 5000 }).catch(() => false))) {
      await page.goto(fallbackUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
      return;
    }
    await searchBox.click();
    await sleep(randBetween(300, 700));
    for (const ch of searchQuery) {
      await page.keyboard.type(ch, { delay: randBetween(70, 170) });
    }
    await sleep(randBetween(400, 900));
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
    await sleep(randBetween(1500, 3000));

    // Step 4: Find a result link matching the target host and click it
    const resultLink = page
      .locator(`a[href*="${targetHostMatch}"]`)
      .filter({ has: page.locator('h3') })
      .first();

    if (await resultLink.isVisible({ timeout: 5000 }).catch(() => false)) {
      // Phantom #6: look around the search results before clicking
      await preConditionPage(page, { intensity: 'light' });

      // Hover + click with human motion
      const href = await resultLink.getAttribute('href');
      try {
        const box = await resultLink.boundingBox();
        if (box) {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 15 });
          await sleep(randBetween(300, 700));
        }
      } catch {}
      await resultLink.click().catch(async () => {
        // Some Google results are tracked redirects — fall back to navigating the href
        if (href) await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 20000 });
      });
      await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
      await sleep(randBetween(1500, 3000));
      return;
    }

    // Step 5: No matching result — fall back to direct navigation with Google referrer
    await page.goto(fallbackUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
      referer: 'https://www.google.com/',
    });
  } catch {
    // Hard fallback: just navigate to target
    try {
      await page.goto(fallbackUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
    } catch {
      // give up — caller will see no page change
    }
  }
}

// Convenience: search-then-go for the common platforms
export async function gotoYouTube(page: Page, options?: { search?: string }): Promise<void> {
  const q = options?.search ?? 'youtube';
  return navigateViaSearch(page, q, 'youtube.com', 'https://www.youtube.com/');
}

export async function gotoInstagram(page: Page, options?: { search?: string }): Promise<void> {
  const q = options?.search ?? 'instagram login';
  return navigateViaSearch(page, q, 'instagram.com', 'https://www.instagram.com/');
}

export { humanType, humanHoverAndClick };

// Phantom #6: Human pre-conditioning. Simulate "looking around" before any
// meaningful action — random mouse drift, hovers over nav elements, small
// scroll up/down. Real users do ~2-5 seconds of this before clicking anything.
export async function preConditionPage(page: Page, options?: { intensity?: 'light' | 'medium' | 'heavy' }): Promise<void> {
  const intensity = options?.intensity ?? 'medium';
  const moveCount = intensity === 'light' ? randBetween(2, 4) : intensity === 'heavy' ? randBetween(7, 12) : randBetween(4, 7);
  const totalMs = intensity === 'light' ? randBetween(1500, 3000) : intensity === 'heavy' ? randBetween(5000, 9000) : randBetween(2500, 5000);

  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  const startTime = Date.now();
  let movesDone = 0;

  while (Date.now() - startTime < totalMs && movesDone < moveCount) {
    // Random target in viewport
    const targetX = randBetween(50, vp.width - 50);
    const targetY = randBetween(80, vp.height - 80);

    // Move along a curve in 8-16 steps so velocity has a peak in the middle
    const steps = Math.floor(randBetween(8, 16));
    const currentPos = await page.evaluate(() => ({
      x: (window as unknown as { __lastMouseX?: number }).__lastMouseX ?? 400,
      y: (window as unknown as { __lastMouseY?: number }).__lastMouseY ?? 400,
    })).catch(() => ({ x: randBetween(200, 800), y: randBetween(200, 600) }));

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // ease-in-out
      const x = currentPos.x + (targetX - currentPos.x) * eased + randBetween(-1.5, 1.5);
      const y = currentPos.y + (targetY - currentPos.y) * eased + randBetween(-1.5, 1.5);
      await page.mouse.move(x, y);
      await sleep(randBetween(6, 22));
    }

    // 30% chance of a small scroll
    if (Math.random() < 0.3) {
      await page.mouse.wheel(0, randBetween(-150, 250));
    }

    // Read pause: 200ms - 1.5s
    await sleep(randBetween(200, 1500));
    movesDone++;
  }
}

// Phantom #4: Cookie warmup. Build up Google/Microsoft/CDN cookies that real
// users have before touching the target platform. Run once per session;
// persistent cookie jar (Phantom #5) carries state across runs.
//
// CRITICAL: pass hasProxy=true ONLY when the browser context was launched with
// a working proxy. Without that, the warmup hits google.com / bing.com from
// the OPERATOR'S real IP. Google then ties the profile's persistent cookie
// jar (~/.ghoststack/stealth-jars/<id>) to that IP forever; later requests
// through the profile's actual proxy will be flagged as "account session
// moved between distant networks" and the account is burned.
export async function performCookieWarmup(
  page: Page,
  hasProxy: boolean
): Promise<{ steps: number; cookies: number; skipped?: string }> {
  if (!hasProxy) {
    return { steps: 0, cookies: 0, skipped: 'no_proxy' };
  }
  let steps = 0;
  const warmupSites: { url: string; dwellMs: [number, number]; scroll?: boolean }[] = [
    { url: 'https://www.google.com/', dwellMs: [2000, 4000] },
    { url: 'https://www.google.com/search?q=weather+today', dwellMs: [3000, 6000], scroll: true },
    { url: 'https://www.bing.com/', dwellMs: [1500, 3000] },
    { url: 'https://www.wikipedia.org/', dwellMs: [2500, 4500], scroll: true },
  ];

  for (const site of warmupSites) {
    try {
      await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      steps++;

      // Handle Google consent popup on first hit
      const consent = page.locator(
        'button:has-text("Accept all"), button:has-text("I agree"), #L2AGLb, button[aria-label*="Accept"]'
      ).first();
      if (await consent.isVisible({ timeout: 2000 }).catch(() => false)) {
        await consent.click().catch(() => {});
        await sleep(randBetween(800, 1500));
      }

      // Dwell with realistic mouse movement
      const dwellTotal = randBetween(site.dwellMs[0], site.dwellMs[1]);
      const dwellStart = Date.now();
      while (Date.now() - dwellStart < dwellTotal) {
        const vp = page.viewportSize() ?? { width: 1280, height: 800 };
        await page.mouse.move(
          randBetween(50, vp.width - 50),
          randBetween(50, vp.height - 50),
          { steps: Math.floor(randBetween(3, 8)) }
        );
        if (site.scroll && Math.random() < 0.5) {
          await page.mouse.wheel(0, randBetween(80, 400));
        }
        await sleep(randBetween(300, 900));
      }
    } catch {
      // Non-fatal — try next site
    }
  }

  const cookies = await page.context().cookies().catch(() => []);
  return { steps, cookies: cookies.length };
}
