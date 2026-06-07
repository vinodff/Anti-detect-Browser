import * as pw from 'playwright';
import * as path from 'node:path';
import type { Profile, Proxy, FingerprintConfig, PersonalityVector } from '@ghoststack/shared';
import { ensureProfileDir, loadSessionState } from './profileManager';
import { launchStealthBrowser, type StealthSession } from './stealthChromium';
import { seedChromeProfile, clearChromeSignIn } from './profileSeeder';
import { isTorAvailable, getTorProxyConfig } from './tor';
import { warmupPage } from './behavioralEngine';

export type BrowserEngine = 'firefox' | 'chrome';

// Re-export playwright instance so other modules (e.g. probes) can use it
export const playwright = pw;

export interface BrowserSession {
  profileId: string;
  browser: pw.Browser;
  context: pw.BrowserContext;
  page: pw.Page;
  launchedAt: Date;
  lastUsedAt: Date;
  personality?: PersonalityVector;
  // Temp Chrome extension dir written by stealthChromium.buildStealthExtension.
  // Must be cleaned up on close — otherwise it leaks forever and the
  // pruneOldExtensions slot rotation can delete a still-loaded extension
  // from another live profile.
  _extDir?: string;
  // Stable identity check for session reuse — set at launch, compared on /launch
  // when an existing session is reused. If proxy or fingerprint changed, we
  // close and re-launch rather than handing back a stale session.
  _proxyKey?: string;
  _fingerprintHash?: string;
}

const sessionMap = new Map<string, BrowserSession>();

const CAMOUFOX_PATH = process.env.CAMOUFOX_PATH ?? undefined;

// Stable cache keys for reuse-check. The fingerprint hash covers fields that
// change the JS-visible identity (UA, screen, GPU, seeds); changing any of
// these means the existing browser context is wrong for this launch request.
function _proxyKey(proxy: Proxy | null): string {
  if (!proxy) return '';
  return `${proxy.type}://${proxy.host}:${proxy.port}#${proxy.username ?? ''}`;
}
function _fingerprintHash(fp: FingerprintConfig): string {
  return [
    fp.userAgent, fp.platform, fp.locale, fp.timezone,
    fp.screenWidth, fp.screenHeight, fp.pixelRatio,
    fp.webglVendor, fp.webglRenderer,
    fp.canvasNoiseSeed, fp.audioNoiseSeed,
  ].join('|');
}

function _resolveWebGLProfile(vendor: string, renderer: string): {
  ints: Record<number, number>;
  floatArrays: Record<number, [number, number]>;
  intArrays: Record<number, [number, number]>;
  isMobile: boolean;
} {
  const v = (vendor + ' ' + renderer).toLowerCase();
  let maxTex = 16384, maxAttrib = 16, maxFrag = 1024, maxVert = 4096;
  let maxVary = 32, maxCombTex = 80, lineMax = 1, pointMax = 256;
  let vertTex = 16, isMobile = false;

  if (v.includes('nvidia')) {
    maxTex = 32768; pointMax = 1024;
  } else if (v.includes('intel')) {
    maxTex = 16384; pointMax = 1;
  } else if (v.includes('amd') || v.includes('radeon')) {
    maxTex = (v.includes('6700') || v.includes('rx 7')) ? 32768 : 16384;
    pointMax = 4095;
  } else if (v.includes('apple')) {
    maxTex = 16384; maxAttrib = 31; maxFrag = 4096; maxVert = 4096;
    maxVary = 60; maxCombTex = 128; lineMax = 511; pointMax = 511;
  } else if (v.includes('adreno') || v.includes('qualcomm')) {
    maxTex = 8192; maxFrag = 224; maxVert = 256; maxVary = 16;
    maxCombTex = 32; lineMax = 32; pointMax = 2048; isMobile = true;
  } else if (v.includes('mali') || v.includes('arm')) {
    maxTex = 8192; maxFrag = 224; maxVert = 256; maxVary = 16;
    maxCombTex = 64; lineMax = 32; pointMax = 1023; isMobile = true;
  } else if (v.includes('mesa') || v.includes('x.org')) {
    maxTex = 16384; lineMax = 7; pointMax = 255; maxCombTex = 96;
  }

  return {
    isMobile,
    ints: {
      3553: maxTex, 34076: maxTex, 34024: maxTex,
      34921: maxAttrib, 35660: vertTex, 34930: 16, 35661: maxCombTex,
      36347: maxFrag, 36348: maxVary, 36349: maxVert,
      3410: 8, 3411: 8, 3412: 8, 3413: 8, 3414: 24, 3415: 8,
      34945: isMobile ? 4 : 16,
    },
    floatArrays: { 33901: [1, lineMax], 33902: [1, pointMax] },
    intArrays: { 3386: [maxTex, maxTex] },
  };
}

// Exported for syntax-validation tooling and parity with stealthChromium.
export function buildCamoufoxInitScript(fp: FingerprintConfig): string {
  return buildFingerprintInitScript(fp);
}

function buildFingerprintInitScript(fp: FingerprintConfig): string {
  const isChrome = fp.userAgent.includes('Chrome') && !fp.userAgent.includes('Edg');
  const isMobile = /iPhone|iPad|Android/.test(fp.userAgent);
  const _wglProfile = _resolveWebGLProfile(fp.webglVendor, fp.webglRenderer);
  return `
(function() {
  'use strict';

  // ── 1. Remove Playwright automation markers ──────────────────────────────
  try { delete window.__playwright; } catch (_) {}
  try { delete window.__pw_manual; } catch (_) {}
  try { delete window._playwrightLastEvaluation; } catch (_) {}

  // ── 2. navigator.webdriver — THE primary bot signal ──────────────────────
  try {
    Object.defineProperty(navigator, 'webdriver', {
      get: () => undefined,
      configurable: true,
      enumerable: true,
    });
  } catch (_) {}

  // ── 3. Core navigator overrides ──────────────────────────────────────────
  const navOverrides = {
    userAgent: ${JSON.stringify(fp.userAgent)},
    platform: ${JSON.stringify(fp.platform)},
    hardwareConcurrency: ${fp.hardwareConcurrency},
    deviceMemory: ${fp.deviceMemory},
    languages: ${JSON.stringify(fp.languages)},
    language: ${JSON.stringify(fp.languages[0] ?? 'en-US')},
    appVersion: ${JSON.stringify(fp.userAgent.replace('Mozilla/', ''))},
  };
  for (const [key, value] of Object.entries(navOverrides)) {
    try {
      Object.defineProperty(navigator, key, { get: () => value, configurable: true, enumerable: true });
    } catch (_) {}
  }

  // ── 4. navigator.plugins — empty plugins = obvious bot ───────────────────
  try {
    const fakeMimeType = (type, suffixes, description) => ({
      type, suffixes, description,
      enabledPlugin: null,
    });
    const fakePlugin = (name, filename, description, mimes) => {
      const p = { name, filename, description, length: mimes.length };
      mimes.forEach((m, i) => { p[i] = m; m.enabledPlugin = p; });
      p[Symbol.iterator] = function*() { for (let i = 0; i < this.length; i++) yield this[i]; };
      return p;
    };
    const pdf = fakePlugin('PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format',
      [fakeMimeType('application/pdf', 'pdf', 'Portable Document Format'),
       fakeMimeType('text/pdf', 'pdf', 'Portable Document Format')]);
    Object.defineProperty(navigator, 'plugins', {
      get: () => {
        const list = [pdf];
        list.length = 1;
        list[Symbol.iterator] = Array.prototype[Symbol.iterator];
        list.refresh = () => {};
        list.item = (i) => list[i];
        list.namedItem = (n) => list.find(p => p.name === n) || null;
        return list;
      },
      configurable: true,
    });
    Object.defineProperty(navigator, 'mimeTypes', {
      get: () => {
        const mt = [
          { type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format', enabledPlugin: pdf },
          { type: 'text/pdf', suffixes: 'pdf', description: 'Portable Document Format', enabledPlugin: pdf },
        ];
        mt.length = 2;
        mt[Symbol.iterator] = Array.prototype[Symbol.iterator];
        mt.item = (i) => mt[i];
        mt.namedItem = (n) => mt.find(m => m.type === n) || null;
        return mt;
      },
      configurable: true,
    });
  } catch (_) {}

  // ── 5. Screen / window geometry ──────────────────────────────────────────
  try {
    Object.defineProperty(screen, 'width',      { get: () => ${fp.screenWidth},  configurable: true });
    Object.defineProperty(screen, 'height',     { get: () => ${fp.screenHeight}, configurable: true });
    Object.defineProperty(screen, 'availWidth', { get: () => ${fp.screenWidth},  configurable: true });
    Object.defineProperty(screen, 'availHeight',{ get: () => ${fp.screenHeight} - 40, configurable: true });
    Object.defineProperty(screen, 'colorDepth', { get: () => ${fp.colorDepth},  configurable: true });
    Object.defineProperty(screen, 'pixelDepth', { get: () => ${fp.colorDepth},  configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { get: () => ${fp.pixelRatio}, configurable: true });
    Object.defineProperty(window, 'innerWidth',  { get: () => ${fp.screenWidth},  configurable: true });
    Object.defineProperty(window, 'innerHeight', { get: () => ${fp.screenHeight} - 80, configurable: true });
    Object.defineProperty(window, 'outerWidth',  { get: () => ${fp.screenWidth},  configurable: true });
    Object.defineProperty(window, 'outerHeight', { get: () => ${fp.screenHeight}, configurable: true });
  } catch (_) {}

  // ── 6. window.chrome (required for Chrome UA profiles) ───────────────────
  ${isChrome ? `
  try {
    if (!window.chrome) {
      const chrome = {
        app: {
          isInstalled: false,
          InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
          RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
        },
        runtime: {
          OnInstalledReason: { CHROME_UPDATE: 'chrome_update', INSTALL: 'install', SHARED_MODULE_UPDATE: 'shared_module_update', UPDATE: 'update' },
          OnRestartRequiredReason: { APP_UPDATE: 'app_update', GC_REQUIRED: 'gc_required', OS_UPDATE: 'os_update' },
          PlatformArch: { ARM: 'arm', ARM64: 'arm64', MIPS: 'mips', MIPS64: 'mips64', X86_32: 'x86-32', X86_64: 'x86-64' },
          PlatformOs: { ANDROID: 'android', CROS: 'cros', LINUX: 'linux', MAC: 'mac', OPENBSD: 'openbsd', WIN: 'win' },
          RequestUpdateCheckStatus: { NO_UPDATE: 'no_update', THROTTLED: 'throttled', UPDATE_AVAILABLE: 'update_available' },
          id: undefined,
          connect: () => {},
          sendMessage: () => {},
        },
        csi: () => ({}),
        loadTimes: () => ({}),
      };
      // Must be configurable+writable: subsequent init-script passes (re-injected
      // on same-document navigations) need to re-define this, and iframe-
      // propagation patches need to write contentWindow.chrome. With
      // configurable:false, iframes report no window.chrome — a primary bot tell.
      try { Object.defineProperty(window, 'chrome', { value: chrome, writable: true, configurable: true }); }
      catch (_) { window.chrome = chrome; }
    }
  } catch (_) {}
  ` : ''}

  // ── 7. Permissions API — headless Chrome returns 'denied' for all; real users get 'prompt'/'default' ──
  try {
    const _permQuery = navigator.permissions && navigator.permissions.query.bind(navigator.permissions);
    if (_permQuery) {
      const _permStates = {
        notifications: 'default',
        'clipboard-read': 'prompt',
        'clipboard-write': 'prompt',
        camera: 'prompt',
        microphone: 'prompt',
        geolocation: 'prompt',
        'background-sync': 'granted',
        'persistent-storage': 'prompt',
        push: 'prompt',
        midi: 'prompt',
        'payment-handler': 'prompt',
        'speaker-selection': 'prompt',
        nfc: 'prompt',
        'display-capture': 'prompt',
        'window-management': 'prompt',
        'local-fonts': 'prompt',
      };
      navigator.permissions.query = (params) => {
        const name = params && params.name;
        if (name && name in _permStates) {
          return Promise.resolve({ state: _permStates[name], onchange: null });
        }
        return _permQuery(params);
      };
    }
  } catch (_) {}

  // ── 8. Canvas noise — GPU-realistic LCG algorithm ────────────────────────
  // Math.sin noise was broken: seededNoise-0.5 on Uint8ClampedArray rounds to 0
  // for most values, making the previous implementation nearly a no-op.
  // LCG fix: integer-only, ~20% pixel coverage, edge-aware ±1/±2 magnitude.
  const noiseSeed = ${fp.canvasNoiseSeed};
  function _lcgC(s) { return (Math.imul(s, 1664525) + 1013904223) | 0; }
  function _gpuNoiseC(data, w, h, seed) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = _lcgC(_lcgC(seed ^ (x * 1234567)) ^ (y * 7654321));
        if ((s >>> 0) % 5 !== 0) continue;
        const idx = (y * w + x) * 4;
        const r = data[idx];
        let mag = 1;
        if (x > 0 && x < w - 1) {
          const d = data[(y * w + x - 1) * 4] - r + (r - data[(y * w + x + 1) * 4]);
          if (d * d > 400) mag = 2;
        }
        const s1 = _lcgC(s), s2 = _lcgC(s1), s3 = _lcgC(s2);
        const dr = (s1 & 3) < 3 ? ((s1 >> 2) & 1 ? mag : -mag) : 0;
        const dg = (s2 & 3) < 3 ? ((s2 >> 2) & 1 ? mag : -mag) : 0;
        const db = (s3 & 3) < 3 ? ((s3 >> 2) & 1 ? mag : -mag) : 0;
        if (dr) { const v = data[idx]   + dr; data[idx]   = v < 0 ? 0 : v > 255 ? 255 : v; }
        if (dg) { const v = data[idx+1] + dg; data[idx+1] = v < 0 ? 0 : v > 255 ? 255 : v; }
        if (db) { const v = data[idx+2] + db; data[idx+2] = v < 0 ? 0 : v > 255 ? 255 : v; }
      }
    }
  }
  const _drawCountersC = new WeakMap();
  function _canvasSeedC(canvas) {
    const c = _drawCountersC.get(canvas) | 0;
    return (noiseSeed ^ Math.imul(c + 1, 2654435761)) | 0;
  }
  function _bumpDrawC(canvas) {
    _drawCountersC.set(canvas, (_drawCountersC.get(canvas) | 0) + 1);
  }
  try {
    const _origFillRectC = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function() {
      _bumpDrawC(this.canvas); return _origFillRectC.apply(this, arguments);
    };
    const _origDrawImageC = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function() {
      _bumpDrawC(this.canvas); return _origDrawImageC.apply(this, arguments);
    };
    const _origPutC = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function() {
      _bumpDrawC(this.canvas); return _origPutC.apply(this, arguments);
    };
    const _toDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function(...args) {
      const ctx = this.getContext('2d');
      if (ctx && this.width > 0 && this.height > 0) {
        const id = ctx.getImageData(0, 0, this.width, this.height);
        _gpuNoiseC(id.data, this.width, this.height, _canvasSeedC(this));
        ctx.putImageData(id, 0, 0);
      }
      return _toDataURL.apply(this, args);
    };
    const _toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(callback, ...args) {
      const ctx = this.getContext('2d');
      if (ctx && this.width > 0 && this.height > 0) {
        const id = ctx.getImageData(0, 0, this.width, this.height);
        _gpuNoiseC(id.data, this.width, this.height, _canvasSeedC(this));
        ctx.putImageData(id, 0, 0);
      }
      return _toBlob.call(this, callback, ...args);
    };
    if (typeof OffscreenCanvas !== 'undefined') {
      const _origGetCtxOC = OffscreenCanvas.prototype.getContext;
      OffscreenCanvas.prototype.getContext = function(type, opts) {
        const ctx = _origGetCtxOC.call(this, type, opts);
        if (ctx && type === '2d' && ctx.getImageData) {
          const _origGID = ctx.getImageData.bind(ctx);
          ctx.getImageData = function(sx, sy, sw, sh) {
            const id = _origGID(sx, sy, sw, sh);
            _gpuNoiseC(id.data, sw, sh, noiseSeed);
            return id;
          };
        }
        return ctx;
      };
    }
  } catch (_) {}

  // ── 9. WebGL — full parameter table + precision format + debug block ──────
  try {
    const _WGL = ${JSON.stringify(_wglProfile)};
    function _patchWGL(Proto) {
      const _gp = Proto.getParameter;
      Proto.getParameter = function(p) {
        if (p === 37445) return ${JSON.stringify(fp.webglVendor)};
        if (p === 37446) return ${JSON.stringify(fp.webglRenderer)};
        if (p === 7936)  return ${JSON.stringify(fp.webglVendor)};
        if (p === 7937)  return ${JSON.stringify(fp.webglRenderer)};
        if (p === 7938)  return 'WebGL 2.0 (OpenGL ES 3.0 Chromium)';
        if (p === 35724) return 'WebGL GLSL ES 3.00 (OpenGL ES GLSL ES 3.0 Chromium)';
        if (_WGL.ints[p] !== undefined) return _WGL.ints[p];
        if (_WGL.floatArrays[p]) return new Float32Array(_WGL.floatArrays[p]);
        if (_WGL.intArrays[p]) return new Int32Array(_WGL.intArrays[p]);
        return _gp.call(this, p);
      };
      const _gspf = Proto.getShaderPrecisionFormat;
      if (_gspf) {
        Proto.getShaderPrecisionFormat = function(st, pt) {
          const mob = _WGL.isMobile;
          if (pt === 36338) return { rangeMin: 127, rangeMax: 127, precision: 23 };
          if (pt === 36337) return { rangeMin: 127, rangeMax: 127, precision: mob ? 10 : 23 };
          if (pt === 36336) return { rangeMin: 127, rangeMax: 127, precision: mob ? 8  : 23 };
          if (pt === 36341) return { rangeMin: 31,  rangeMax: 30,  precision: 0 };
          if (pt === 36340) return { rangeMin: 15,  rangeMax: 14,  precision: 0 };
          if (pt === 36339) return { rangeMin: 8,   rangeMax: 7,   precision: 0 };
          return _gspf.call(this, st, pt);
        };
      }
      const _ge = Proto.getExtension;
      const _fakeDbgExt = { UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446 };
      Proto.getExtension = function(name) {
        if (name === 'WEBGL_debug_renderer_info') return _fakeDbgExt;
        if (name === 'WEBGL_debug_shaders') return null;
        return _ge.call(this, name);
      };
    }
    _patchWGL(WebGLRenderingContext.prototype);
    if (typeof WebGL2RenderingContext !== 'undefined') _patchWGL(WebGL2RenderingContext.prototype);
  } catch (_) {}

  // ── 10. Audio context noise ───────────────────────────────────────────────
  // Uses same LCG as canvas — seededNoise (Math.sin) was broken: output near 0.5
  // before subtraction, rounding to 0 on float32 buffers at this magnitude.
  const audioNoiseSeed = ${fp.audioNoiseSeed};
  function _audioLcg(s) { return (Math.imul(s, 1664525) + 1013904223) | 0; }
  try {
    const _origGetChannelData = AudioBuffer.prototype.getChannelData;
    AudioBuffer.prototype.getChannelData = function(channel) {
      const data = _origGetChannelData.call(this, channel);
      for (let i = 0; i < data.length; i += 10) {
        const s = _audioLcg(audioNoiseSeed ^ (i * 997) ^ (channel * 31337)) | 0;
        data[i] += ((s & 0xff) - 128) * 7.8125e-10;
      }
      return data;
    };
    const _origStartRendering = OfflineAudioContext.prototype.startRendering;
    OfflineAudioContext.prototype.startRendering = function() {
      return _origStartRendering.call(this).then((buffer) => {
        for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
          const data = buffer.getChannelData(ch);
          for (let i = 0; i < data.length; i += 10) {
            const s = _audioLcg(audioNoiseSeed ^ (i * 997) ^ (ch * 31337)) | 0;
            data[i] += ((s & 0xff) - 128) * 7.8125e-10;
          }
        }
        return buffer;
      });
    };
  } catch (_) {}

  // ── 11. Hide iframe contentWindow.navigator.webdriver ────────────────────
  try {
    const _createElement = document.createElement.bind(document);
    document.createElement = function(...args) {
      const el = _createElement(...args);
      if (args[0] === 'iframe') {
        el.addEventListener('load', function() {
          try {
            if (el.contentWindow && el.contentWindow.navigator) {
              Object.defineProperty(el.contentWindow.navigator, 'webdriver', {
                get: () => undefined, configurable: true,
              });
            }
          } catch (_) {}
        });
      }
      return el;
    };
  } catch (_) {}

  // ── 12. Consistent Date/timezone (prevent TZ fingerprinting) ─────────────
  try {
    const _DateTimeFormat = Intl.DateTimeFormat;
    Intl.DateTimeFormat = function(locales, options) {
      if (!options || !options.timeZone) {
        options = Object.assign({}, options, { timeZone: ${JSON.stringify(fp.timezone)} });
      }
      return new _DateTimeFormat(locales, options);
    };
    Intl.DateTimeFormat.prototype = _DateTimeFormat.prototype;
    Intl.DateTimeFormat.supportedLocalesOf = _DateTimeFormat.supportedLocalesOf;
  } catch (_) {}

  // ── 13. WebRTC — ICE candidate filter (keep RTCPeerConnection alive) ───────
  // typeof RTCPeerConnection === 'undefined' is a top-3 bot signal checked by
  // DataDome, PerimeterX, and Kasada. We keep the global alive but subclass it
  // to filter ICE candidates so no real IP escapes past the proxy.
  // Firefox's media.peerconnection.enabled=false pref (set in firefoxUserPrefs)
  // is the primary guard; this JS layer is defence-in-depth for edge cases.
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

  // ── 14. Battery API — realistic spoofed battery state ────────────────────
  try {
    const fakeBattery = {
      charging: true,
      chargingTime: 0,
      dischargingTime: Infinity,
      level: ${(0.7 + Math.random() * 0.3).toFixed(2)},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };
    const batteryGetter = () => Promise.resolve(fakeBattery);
    // Patch prototype AND instance so both lookup paths are covered
    try { Object.defineProperty(Navigator.prototype, 'getBattery', { get: () => batteryGetter, configurable: true }); } catch (_) {}
    try { Object.defineProperty(navigator, 'getBattery', { get: () => batteryGetter, configurable: true }); } catch (_) {}
  } catch (_) {}

  // ── 14b. connection / NetworkInformation — hide real network type ─────────
  try {
    const fakeConnection = {
      effectiveType: '4g',
      downlink: 10,
      rtt: 50,
      saveData: false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const connDesc = { get: () => fakeConnection, configurable: true };
    try { Object.defineProperty(Navigator.prototype, 'connection', connDesc); } catch (_) {}
    try { Object.defineProperty(navigator, 'connection', connDesc); } catch (_) {}
    try { Object.defineProperty(Navigator.prototype, 'mozConnection', connDesc); } catch (_) {}
    try { Object.defineProperty(navigator, 'mozConnection', connDesc); } catch (_) {}
  } catch (_) {}

  // ── 14c. Bluetooth — hide navigator.bluetooth presence ───────────────────
  try {
    const blDesc = { get: () => undefined, configurable: true };
    try { Object.defineProperty(Navigator.prototype, 'bluetooth', blDesc); } catch (_) {}
    try { Object.defineProperty(navigator, 'bluetooth', blDesc); } catch (_) {}
  } catch (_) {}

  // ── 15. mediaDevices — realistic non-zero device counts ──────────────────
  try {
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      const _enum = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      navigator.mediaDevices.enumerateDevices = () =>
        _enum().then((devices) => {
          // If browser returns 0 devices (blocked by prefs), return fake ones
          if (devices.length === 0) {
            return [
              { kind: 'audioinput', deviceId: 'default', groupId: 'default', label: '' },
              { kind: 'audiooutput', deviceId: 'default', groupId: 'default', label: '' },
            ];
          }
          // Strip real labels (which could fingerprint) but preserve structure
          return devices.map(d => ({ kind: d.kind, deviceId: d.deviceId, groupId: d.groupId, label: '' }));
        });
    }
  } catch (_) {}

  // ── 16. speechSynthesis — prevent voice-list fingerprinting ──────────────
  try {
    if (window.speechSynthesis) {
      Object.defineProperty(window.speechSynthesis, 'getVoices', {
        value: () => [],
        configurable: true,
      });
    }
  } catch (_) {}

  // ── 17. Media devices — stable profile-seeded fake IDs ──────────────────
  try {
    const _devSeed = ${fp.canvasNoiseSeed};
    function _devId(n) {
      let h = (_devSeed ^ (n * 0x9e3779b9)) >>> 0;
      h = ((h ^ (h >>> 16)) * 0x45d9f3b) >>> 0;
      h = ((h ^ (h >>> 16)) * 0x45d9f3b) >>> 0;
      h = (h ^ (h >>> 16)) >>> 0;
      return (h.toString(16).padStart(8,'0') + ((h*0x6c62272e)>>>0).toString(16).padStart(8,'0')).repeat(4).slice(0, 64);
    }
    const _fakeDevices = [
      { kind: 'audioinput',  deviceId: _devId(1), groupId: _devId(10), label: '' },
      { kind: 'audiooutput', deviceId: _devId(2), groupId: _devId(10), label: '' },
      { kind: 'videoinput',  deviceId: _devId(3), groupId: _devId(20), label: '' },
    ];
    if (navigator.mediaDevices) {
      const _enumDesc = { value: () => Promise.resolve(_fakeDevices), configurable: true, writable: true };
      try { Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', _enumDesc); } catch {}
    }
  } catch {}

  // ── 18. Font Access API — return only profile fonts ──────────────────────
  try {
    const _pFonts = ${JSON.stringify(fp.fonts ?? ['Arial', 'Helvetica Neue', 'Times New Roman', 'Courier New', 'Georgia', 'Verdana'])};
    if ('fonts' in navigator) {
      const _fs = {
        query: () => Promise.resolve(_pFonts.map(f => ({
          postscriptName: f.replace(/\s+/g,''),
          fullName: f, family: f, style: 'Regular',
          blob: () => Promise.reject(new Error('Not allowed')),
        }))),
        ready: Promise.resolve(),
        status: 'loaded',
        addEventListener: () => {},
        removeEventListener: () => {},
        [Symbol.asyncIterator]: async function*() {
          for (const f of _pFonts) yield { postscriptName: f.replace(/\s+/g,''), fullName: f, family: f, style: 'Regular' };
        },
      };
      try { Object.defineProperty(Navigator.prototype, 'fonts', { get: () => _fs, configurable: true }); } catch {}
      try { Object.defineProperty(navigator, 'fonts', { get: () => _fs, configurable: true }); } catch {}
    }
  } catch {}

  // ── 19. performance.now precision (anti-timing fingerprint) ──────────────
  try {
    const _origNow = performance.now.bind(performance);
    Object.defineProperty(performance, 'now', {
      value: function() { return Math.floor(_origNow() * 10) / 10; },
      configurable: true, writable: true,
    });
  } catch {}

  // ── 20. navigator.doNotTrack — consistent unset ───────────────────────────
  try {
    const _dntDesc = { get: () => null, configurable: true };
    try { Object.defineProperty(Navigator.prototype, 'doNotTrack', _dntDesc); } catch {}
    try { Object.defineProperty(navigator, 'doNotTrack', _dntDesc); } catch {}
  } catch {}

  // ── 17. Canvas text noise — defeats font-metric fingerprinting via canvas ──
  const _noiseSeedC = ${fp.canvasNoiseSeed};
  try {
    const _origFillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      let h = _noiseSeedC;
      for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
      const offset = (h >>> 0) % 5 * 0.01;
      return maxWidth !== undefined
        ? _origFillText.call(this, text, x + offset, y, maxWidth)
        : _origFillText.call(this, text, x + offset, y);
    };
    const _origStrokeText = CanvasRenderingContext2D.prototype.strokeText;
    CanvasRenderingContext2D.prototype.strokeText = function (text, x, y, maxWidth) {
      let h = _noiseSeedC;
      for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
      const offset = (h >>> 0) % 5 * 0.01;
      return maxWidth !== undefined
        ? _origStrokeText.call(this, text, x + offset, y, maxWidth)
        : _origStrokeText.call(this, text, x + offset, y);
    };
    const _origMeasureText = CanvasRenderingContext2D.prototype.measureText;
    CanvasRenderingContext2D.prototype.measureText = function (text) {
      const real = _origMeasureText.call(this, text);
      let h = _noiseSeedC;
      for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
      const jitter = (h >>> 0) % 7 * 0.01;
      try {
        const tm = Object.create(TextMetrics.prototype);
        Object.defineProperty(tm, 'width', { get: () => real.width + jitter, enumerable: true });
        for (const p of ['actualBoundingBoxAscent','actualBoundingBoxDescent','actualBoundingBoxLeft','actualBoundingBoxRight','fontBoundingBoxAscent','fontBoundingBoxDescent','emHeightAscent','emHeightDescent','hangingBaseline','alphabeticBaseline','ideographicBaseline']) {
          const v = real[p];
          if (v !== undefined) try { Object.defineProperty(tm, p, { get: () => v, enumerable: true }); } catch {}
        }
        return tm;
      } catch { return real; }
    };
  } catch (_) {}

  // ── 18. Element.getBoundingClientRect jitter — defeats CSS font probing ────
  try {
    const _origGBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      const r = _origGBCR.call(this);
      if (r.width > 0 && r.width < 800 && r.height > 0 && r.height < 120) {
        const jitter = ((_noiseSeedC ^ (r.width * 137 | 0) ^ (r.height * 31 | 0)) >>> 0) % 4 * 0.01;
        try { return new DOMRect(r.x, r.y, r.width + jitter, r.height); } catch {}
      }
      return r;
    };
  } catch (_) {}

  // ── 19. matchMedia — pointer/hover/prefers-* match claimed device type ─────
  try {
    const _isMob = ${/iPhone|iPad|Android/.test(fp.userAgent)};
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

  // ── 20. screen.orientation + maxTouchPoints — device type consistency ──────
  try {
    const _isMobDev = ${/iPhone|iPad|Android/.test(fp.userAgent)};
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => _isMobDev ? 5 : 0, configurable: true });
    if (screen.orientation) {
      try { Object.defineProperty(screen.orientation, 'type',  { get: () => _isMobDev ? 'portrait-primary' : 'landscape-primary', configurable: true }); } catch {}
      try { Object.defineProperty(screen.orientation, 'angle', { get: () => 0, configurable: true }); } catch {}
    }
  } catch (_) {}

  // ── 21. navigator.vendor / product / productSub — browser consistency ──────
  try {
    const _isChromeBrowser = ${fp.userAgent.includes('Chrome') && !fp.userAgent.includes('Firefox')};
    Object.defineProperty(navigator, 'vendor',     { get: () => _isChromeBrowser ? 'Google Inc.' : '', configurable: true });
    Object.defineProperty(navigator, 'productSub', { get: () => _isChromeBrowser ? '20030107' : '20100101', configurable: true });
    Object.defineProperty(navigator, 'product',    { get: () => 'Gecko', configurable: true });
  } catch (_) {}

  // ── 22. window.name isolation ─────────────────────────────────────────────
  try {
    if (!window.name) Object.defineProperty(window, 'name', { get: () => '', set: () => {}, configurable: true });
  } catch (_) {}

  // ── 23. HTMLElement.offsetWidth/Height jitter — defeats font-detect.js probing ──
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
            const h = (_noiseSeedC ^ Math.imul(real | 0, 2654435761)) >>> 0;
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
            const h = (_noiseSeedC ^ Math.imul((real | 0) * 7, 2654435761)) >>> 0;
            if (h % 7 === 0) return real + (h & 1 ? 1 : -1);
          }
          return real;
        },
        configurable: true,
      });
    }
  } catch (_) {}

  // ── 24. Range.getBoundingClientRect / getClientRects — text range probing ────
  // Advanced fingerprinters use Range to probe individual glyph widths (more
  // precise than element offsetWidth). We apply the same jitter pattern.
  try {
    const _origRGBCR = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function () {
      const r = _origRGBCR.call(this);
      if (r.width > 0 && r.width < 500) {
        const jitter = ((_noiseSeedC ^ (r.width * 137 | 0)) >>> 0) % 3 * 0.01;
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
          const jitter = ((_noiseSeedC ^ (r.width * 137 | 0) ^ (i * 31)) >>> 0) % 3 * 0.01;
          try { arr.push(new DOMRect(r.x, r.y, r.width + jitter, r.height)); continue; } catch (_) {}
        }
        arr.push(r);
      }
      const rl = (typeof DOMRectList !== 'undefined' ? Object.create(DOMRectList.prototype) : null);
      if (rl) { arr.forEach((r, i) => { rl[i] = r; }); rl.length = arr.length; rl.item = (i) => arr[i]; return rl; }
      return arr;
    };
  } catch (_) {}

  // ── 25. CSS @font-face metric override — 4-descriptor per-font-per-profile seed ──
  // Each of the 20 most-fingerprinted fonts gets 4 independently seeded metric
  // overrides: size-adjust, ascent-override, descent-override, line-gap-override.
  // Combined with noiseSeed this creates 4^20 unique combinations — cross-profile
  // correlation is computationally infeasible even with multiple measurement rounds.
  try {
    const _fs = noiseSeed >>> 0;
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

  // ── 26. navigator.fonts.query consistency — Font Access API reports only profile fonts ──
  // Already handled in section 18 (Font Access API). This section adds defence-in-depth:
  // any site probing document.fonts.check() for profile-claimed fonts that are NOT installed
  // on the host OS will see a negative result. We override FontFaceSet.check() to return
  // true for the profile's declared font list, and false for everything else.
  try {
    const _profileFontsC = new Set(${JSON.stringify(fp.fonts ?? [])}.map(f => f.toLowerCase()));
    if (document.fonts && document.fonts.check) {
      const _origCheckC = document.fonts.check.bind(document.fonts);
      document.fonts.check = function(font, text) {
        // font is like '16px Arial' — extract the family name
        const _m = font.match(/(?:^|\\s)([\\w\\s\\-]+)(?:\\s*$|,)/);
        if (_m) {
          const _fam = _m[1].trim().toLowerCase().replace(/['"]/g, '');
          if (_profileFontsC.has(_fam)) return true;
          // If not in profile, return false even if OS has it — hides extra fonts
          if (!_profileFontsC.has(_fam) && _fam.length > 2) return false;
        }
        return _origCheckC(font, text);
      };
    }
  } catch (_) {}

  // ── 27. Notification.permission — headless returns 'denied'; real users see 'default' ──
  try {
    if (typeof Notification !== 'undefined') {
      Object.defineProperty(Notification, 'permission', {
        get: () => 'default',
        configurable: true,
      });
      if (Notification.requestPermission) {
        Object.defineProperty(Notification, 'requestPermission', {
          value: function() { return Promise.resolve('default'); },
          configurable: true,
          writable: true,
        });
      }
    }
  } catch (_) {}

  // ── 28. navigator.storage.estimate() — headless returns near-zero; real Chrome reports 100GB+ ──
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const _quota = (100 + ((${fp.canvasNoiseSeed} >>> 0) % 51)) * 1024 * 1024 * 1024;
      const _usage = ((${fp.canvasNoiseSeed} >>> 8) & 0xffff) * 768;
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

  // ── 29. window.opener isolation ──────────────────────────────────────────────
  try {
    if (window.opener !== null && window.opener !== undefined) {
      try { Object.defineProperty(window, 'opener', { get: () => null, configurable: true }); } catch {}
    }
  } catch (_) {}

  // ── 30. requestAnimationFrame + requestIdleCallback timing normalization ──────
  try {
    const _origRAF = window.requestAnimationFrame;
    if (_origRAF) {
      Object.defineProperty(window, 'requestAnimationFrame', {
        value: function(cb) {
          return _origRAF.call(window, function(ts) {
            const jitter = (((${fp.canvasNoiseSeed} & 0xff) / 128.0) - 1.0) * 2.0;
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
                return real > 0 ? real : 40 + ((${fp.canvasNoiseSeed} >>> 4) & 0x3f);
              },
            });
          }, opts);
        },
        configurable: true, writable: true,
      });
    }
  } catch (_) {}

  // ── 31. navigator.scheduling + navigator.locks stubs ─────────────────────────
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
        value: function() { return _origLQ().catch(() => ({ held: [], pending: [] })); },
        configurable: true, writable: true,
      });
    }
  } catch (_) {}

  // ── 32. WebGL getSupportedExtensions — filter to headed Chrome 136 baseline ───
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

  // ── 33. OffscreenCanvas.convertToBlob — close the getImageData bypass path ───
  try {
    if (typeof OffscreenCanvas !== 'undefined' && OffscreenCanvas.prototype.convertToBlob) {
      const _origCTBC = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = function(opts) {
        try {
          const ctx = this.getContext('2d');
          if (ctx && this.width > 0 && this.height > 0) {
            const id = ctx.getImageData(0, 0, this.width, this.height);
            _gpuNoiseC(id.data, this.width, this.height, noiseSeed);
            ctx.putImageData(id, 0, 0);
          }
        } catch {}
        return _origCTBC.call(this, opts);
      };
    }
  } catch (_) {}

  // ── 34. document.fonts.status — ensure fonts appear loaded ───────────────────
  try {
    if (document.fonts) {
      try { Object.defineProperty(document.fonts, 'status', { get: () => 'loaded', configurable: true }); } catch {}
    }
  } catch (_) {}

  // ── 35. document.fonts enumeration ───────────────────────────────────────────
  // Real Windows Firefox exposes ~25 fonts. Headless returns 0 — primary CreepJS signal.
  try {
    if (document.fonts && typeof document.fonts.forEach === 'function') {
      const _winFonts = [
        'Arial','Arial Black','Arial Narrow','Book Antiqua','Bookman Old Style',
        'Calibri','Cambria','Century','Century Gothic','Century Schoolbook',
        'Comic Sans MS','Consolas','Courier New','Georgia','Helvetica',
        'Impact','Lucida Console','Microsoft Sans Serif','Palatino Linotype',
        'Segoe UI','Tahoma','Times New Roman','Trebuchet MS','Verdana','Wingdings',
      ];
      const _makeFF = function(family) {
        const ff = {
          family: family, style: 'normal', weight: 'normal', status: 'loaded',
          display: 'auto', unicodeRange: 'U+0-10FFFF', variant: 'normal',
          stretch: 'normal', featureSettings: 'normal', variationSettings: 'normal',
        };
        try { Object.setPrototypeOf(ff, FontFace.prototype); } catch {}
        return ff;
      };
      const _fakeFF = _winFonts.map(_makeFF);
      const _origFontsForEach = document.fonts.forEach.bind(document.fonts);
      try { Object.defineProperty(document.fonts, 'size', { get: function() { return _fakeFF.length; }, configurable: true }); } catch {}
      document.fonts.forEach = function(cb, thisArg) {
        const real = [];
        try { _origFontsForEach(function(f) { real.push(f); }); } catch {}
        const all = real.length > 0 ? real : _fakeFF;
        all.forEach(function(f) { cb.call(thisArg, f, f, document.fonts); });
      };
      try {
        document.fonts[Symbol.iterator] = function*() {
          const real = [];
          try { _origFontsForEach(function(f) { real.push(f); }); } catch {}
          const all = real.length > 0 ? real : _fakeFF;
          for (let i = 0; i < all.length; i++) yield all[i];
        };
      } catch {}
    }
  } catch (_) {}

  // ── 36. Sensor API stubs (mobile profiles) ───────────────────────────────────
  // iOS 13+ gates motion events behind requestPermission(). Missing method = automation tell.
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

  // ── 37. Speech synthesis voices ──────────────────────────────────────────────
  // getVoices() returns [] in headless. Real Windows browser returns Microsoft SAPI voices.
  try {
    if (typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices) {
      const _origGV = speechSynthesis.getVoices.bind(speechSynthesis);
      const _fakeVoices = [
        { name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true,  default: true,  voiceURI: 'Microsoft David - English (United States)' },
        { name: 'Microsoft Zira - English (United States)',  lang: 'en-US', localService: true,  default: false, voiceURI: 'Microsoft Zira - English (United States)' },
        { name: 'Google US English',                         lang: 'en-US', localService: false, default: false, voiceURI: 'Google US English' },
        { name: 'Google UK English Female',                  lang: 'en-GB', localService: false, default: false, voiceURI: 'Google UK English Female' },
        { name: 'Google UK English Male',                    lang: 'en-GB', localService: false, default: false, voiceURI: 'Google UK English Male' },
      ].map(function(v) {
        try { return Object.assign(Object.create(SpeechSynthesisVoice.prototype), v); } catch { return v; }
      });
      speechSynthesis.getVoices = function() {
        const real = _origGV();
        return (real && real.length > 0) ? real : _fakeVoices;
      };
    }
  } catch (_) {}

  // ── 38. navigator.mediaDevices.enumerateDevices ───────────────────────────────
  // Headless returns []. Real browsers return 3–5 device entries (empty labels without permission).
  try {
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      const _origED = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      const _devHex = function(salt) {
        let s = (noiseSeed ^ salt) >>> 0;
        let h = '';
        for (let i = 0; i < 32; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; h += (s & 0xf).toString(16); }
        return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
      };
      const _fakeDevices = [
        { kind: 'audioinput',  deviceId: 'default',          groupId: 'default',           label: '' },
        { kind: 'audioinput',  deviceId: _devHex(0x1a2b3c),  groupId: _devHex(0xaabbcc),   label: '' },
        { kind: 'videoinput',  deviceId: _devHex(0x2b3c4d),  groupId: _devHex(0xbbccdd),   label: '' },
        { kind: 'audiooutput', deviceId: 'default',          groupId: 'default',           label: '' },
        { kind: 'audiooutput', deviceId: _devHex(0x3c4d5e),  groupId: _devHex(0xaabbcc),   label: '' },
      ];
      navigator.mediaDevices.enumerateDevices = function() {
        return _origED().then(function(real) {
          return (real && real.length > 0) ? real : _fakeDevices;
        }).catch(function() { return _fakeDevices; });
      };
    }
  } catch (_) {}

  // ── 39. navigator.keyboard.getLayoutMap ──────────────────────────────────────
  // Chrome/Firefox 69+ Keyboard API. Missing stub flags headless in scheduling-aware detectors.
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

  // ── 40. CSS media query normalization ────────────────────────────────────────
  // Headless has no media environment. Force prefers-reduced-motion: no-preference
  // so fingerprinting tools read correct desktop default.
  try {
    const _origMM = window.matchMedia;
    if (_origMM) {
      Object.defineProperty(window, 'matchMedia', {
        value: function(query) {
          if (/prefers-reduced-motion\s*:\s*reduce/.test(query)) {
            const mql = Object.create(MediaQueryList.prototype);
            Object.defineProperties(mql, {
              matches:             { value: false, configurable: true },
              media:               { value: query, configurable: true },
              onchange:            { value: null, writable: true, configurable: true },
              addListener:         { value: function() {}, configurable: true },
              removeListener:      { value: function() {}, configurable: true },
              addEventListener:    { value: function() {}, configurable: true },
              removeEventListener: { value: function() {}, configurable: true },
              dispatchEvent:       { value: function() { return true; }, configurable: true },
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

/**
 * Launch a Camoufox (Firefox fork) browser session for a profile.
 * Uses CAMOUFOX_PATH env var as the executable; falls back to Playwright's bundled Firefox.
 */
// Launch a profile using REAL CHROME (Phantom Protocol stealth). Use this for
// sites that block Firefox-fork browsers — most notably Gmail's "Couldn't sign
// you in — This browser or app may not be secure" wall. The session shares the
// profile's persistent storage dir under a separate `browser-data-chrome/`
// subdirectory so Firefox and Chrome cookie jars don't collide.
export async function launchProfileWithChrome(
  profile: Profile,
  proxy: Proxy | null,
  options?: {
    // When true, wipe the profile's session (cookies, login data, storage)
    // before launching. Used by /manual-login so every login starts from a
    // completely clean slate (no pre-filled Google account, no cookie bleed).
    // Defaults to false — normal launches preserve the saved Google session
    // so the user stays logged in across runs.
    freshSession?: boolean;
  }
): Promise<BrowserSession> {
  const profileDir = ensureProfileDir(profile.id);
  const chromeDataDir = path.join(profileDir, 'browser-data-chrome');

  if (options?.freshSession) {
    try {
      const { wipeProfileSession } = await import('./profileManager');
      wipeProfileSession(chromeDataDir);
    } catch { /* non-fatal */ }
  }

  // CRITICAL: strip any gaia sign-in state Chrome may have written to this
  // profile dir from a previous session. Must run BEFORE seedChromeProfile
  // and BEFORE launch so Chrome starts with a clean sign-in state.
  // See profileSeeder.clearChromeSignIn for full explanation.
  clearChromeSignIn(chromeDataDir);

  // Seed the user-data-dir with realistic Chrome state BEFORE launch.
  // This is what Dolphin Anty et al. do via binary patches — we do it
  // at the file level so Google's anti-takeover sees a "lived-in" Chrome.
  // Idempotent: only seeds on first launch (won't clobber existing data).
  await seedChromeProfile(chromeDataDir, {
    geoCountry: profile.geo_country,
    geoCity: profile.geo_city,
    timezone: profile.fingerprint.timezone,
    locale: profile.fingerprint.locale,
    acceptLanguages: profile.fingerprint.languages,
  }).catch((err) => {
    console.warn('[chrome-engine] profile seed failed (non-fatal):', err);
  });

  // Headed by default — operator needs to see + interact with the browser
  // (especially for Gmail/Google login flows).
  const headless = process.env.HEADLESS === 'true';

  // Build proxy config for stealthChromium — passed as --proxy-server arg
  // with credentials embedded in the URL so persistent context retains them.
  let proxyConfig: { server: string; username?: string; password?: string } | undefined = proxy
    ? {
        server: `${proxy.type === 'socks5' ? 'socks5' : 'http'}://${proxy.host}:${proxy.port}`,
        username: proxy.username,
        password: proxy.password,
      }
    : undefined;

  // Free IP masking via Tor. Triggers when:
  //   - no proxy is assigned to the profile, AND
  //   - USE_TOR=true is set OR the profile-level proxy failed health, AND
  //   - a Tor SOCKS5 listener is reachable on 127.0.0.1:9050.
  // Tor routes both traffic AND DNS through the exit node, so the destination
  // site sees the exit node's IP instead of the operator's real IP.
  const torForced = process.env['USE_TOR'] === 'true';
  if (!proxyConfig && torForced) {
    if (await isTorAvailable()) {
      // Pass profile.id for SOCKS stream isolation — every profile gets its
      // own Tor circuit even though they share the listener. Without this,
      // every Tor-routed profile exits from the same node simultaneously,
      // making them trivially clusterable from the destination side.
      const tor = getTorProxyConfig(profile.id);
      proxyConfig = { server: tor.server };
      console.log(`[chrome-engine] Using Tor (isolated circuit for ${profile.id}) — no profile proxy assigned`);
    } else {
      console.warn(
        '[chrome-engine] USE_TOR=true but no Tor SOCKS5 listener at 127.0.0.1:9050. ' +
        'Install Tor Browser from https://www.torproject.org/download/ and start it before launching.'
      );
    }
  }

  // Geolocation coords matching the profile's geo — so navigator.geolocation
  // agrees with the proxy IP instead of returning the host's real GPS.
  const chromeGeo = resolveGeoCoords(profile.geo_city, profile.geo_country);

  const stealth: StealthSession = await launchStealthBrowser({
    profileId: profile.id,
    fingerprint: profile.fingerprint,
    locale: profile.fingerprint.locale,
    timezone: profile.fingerprint.timezone,
    userDataDir: chromeDataDir,
    headless,
    proxy: proxyConfig,
    geolocation: { latitude: chromeGeo.latitude, longitude: chromeGeo.longitude },
  });

  const session: BrowserSession = {
    profileId: profile.id,
    browser: stealth.browser,
    context: stealth.context,
    page: stealth.page,
    launchedAt: new Date(),
    lastUsedAt: new Date(),
    personality: profile.personality,
    _extDir: stealth._extDir,
    _proxyKey: _proxyKey(proxy),
    _fingerprintHash: _fingerprintHash(profile.fingerprint),
  };

  // CRITICAL: do NOT auto-navigate to YouTube — that redirects through
  // Google's gaia OAuth challenge on the AUTOMATED Chrome's first request
  // to Google, which is detected as bot (CDP pipe + cookie session that
  // was created on real Chrome). The operator must navigate manually
  // OR we navigate to a neutral page first to populate the cookie jar.
  //
  // For Instagram profiles (no Google dependency) it's safe to navigate
  // to instagram.com. For YouTube/Gmail profiles we leave page as
  // about:blank — the operator opens YouTube manually after seeing
  // the visible Chrome window.
  try {
    if (profile.platform === 'instagram') {
      await stealth.page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    } else {
      // YouTube/Google profile — stay on about:blank. Operator clicks
      // through manually; the saved cookies from Manual Google Login
      // will be sent on the first navigation they make.
    }
  } catch (err) {
    console.warn('[chrome-engine] post-launch navigation skipped:', err);
  }

  // Set a recognisable tab title so the operator can identify which Chrome
  // window belongs to which profile when multiple windows are open.
  try {
    await stealth.page.evaluate((name: string) => {
      document.title = `GhostStack · ${name}`;
    }, profile.name);
  } catch { /* non-fatal */ }

  // Force THIS profile's Chrome window to the foreground on Windows.
  // IMPORTANT: We target ONLY the specific PID launched for this profile.
  //   The old approach used `Get-Process chrome` which grabbed ALL Chrome
  //   windows on the machine, accidentally bringing signed-in windows from
  //   other profiles to the front. The user then clicked on the wrong window
  //   and thought every profile shared the same Google account.
  if (!headless && process.platform === 'win32') {
    try {
      await stealth.page.bringToFront();
      const chromePid = (stealth.context.browser() as { process?: () => { pid?: number } } | null)?.process?.()?.pid;
      if (chromePid) {
        const { spawn } = await import('node:child_process');
        // Windows recycles PIDs aggressively. If our Chrome dies between PID
        // capture and PS execution, Get-Process -Id <recycled-pid> may resolve
        // to ANOTHER process (potentially another GhostStack Chrome) and
        // SetForegroundWindow mis-attributes the operator's clicks.
        // Defense: also verify ProcessName matches before bringing to front.
        // Also: attach an error handler so a spawn failure doesn't crash the
        // worker via unhandled 'error' event.
        const ps = spawn('powershell.exe', [
          '-NoProfile',
          '-Command',
          `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class W{[DllImport(\\"user32.dll\\")]public static extern bool SetForegroundWindow(IntPtr h);[DllImport(\\"user32.dll\\")]public static extern bool ShowWindow(IntPtr h,int n);}'; $p=Get-Process -Id ${chromePid} -ErrorAction SilentlyContinue; if($p -and $p.ProcessName -eq 'chrome' -and $p.MainWindowHandle -ne 0){[W]::ShowWindow($p.MainWindowHandle,9);[W]::SetForegroundWindow($p.MainWindowHandle)}`,
        ], { stdio: 'ignore', detached: true });
        ps.on('error', () => { /* swallow EPIPE / ENOENT */ });
        ps.unref();
      }
    } catch (err) {
      console.warn('[chrome-engine] bringToFront failed (non-fatal):', err);
    }
  }

  // Warm up behavioral signals — seeds mouse entropy + scroll momentum
  // before the operator takes over. Non-fatal.
  warmupPage(stealth.page).catch(() => {});

  sessionMap.set(profile.id, session);
  return session;
}

export async function launchProfile(
  profile: Profile,
  proxy: Proxy | null,
  options?: { engine?: BrowserEngine; freshSession?: boolean }
): Promise<BrowserSession> {
  // Persist the fingerprint to disk so probes + manual-login can read it
  // without going through the orchestrator. This is critical for manual-login:
  // when the orchestrator forwards the fingerprint via /manual-login body
  // we write it here; if the user calls /manual-login again later without
  // a body fingerprint, the cached file is the source of truth.
  try {
    const { saveFingerprintConfig } = await import('./profileManager');
    saveFingerprintConfig(profile.id, profile.fingerprint);
  } catch { /* non-fatal */ }

  // Engine selection. Chrome engine is for Google/Gmail/Outlook flows that
  // hard-block Firefox forks. Firefox (Camoufox) remains default for IG/YT/etc.
  if (options?.engine === 'chrome') {
    return launchProfileWithChrome(profile, proxy, { freshSession: options.freshSession });
  }
  const profileDir = ensureProfileDir(profile.id);
  const fp: FingerprintConfig = profile.fingerprint;

  // Build proxy config for Playwright
  const proxyConfig: pw.LaunchOptions['proxy'] = proxy
    ? {
        server: `${proxy.type === 'socks5' ? 'socks5' : 'http'}://${proxy.host}:${proxy.port}`,
        username: proxy.username,
        password: proxy.password,
      }
    : undefined;

  const isHeadless = process.env.HEADLESS === 'true' || process.env.NODE_ENV === 'production';

  const launchOptions: pw.LaunchOptions = {
    headless: isHeadless,
    executablePath: CAMOUFOX_PATH,
    proxy: proxyConfig,
    args: [
      // Ensure real network connections are used (not restricted to localhost)
      '--MOZ_DISABLE_NONLOCAL_CONNECTIONS=0',
    ],
    firefoxUserPrefs: {
      // Disable Firefox telemetry & update checks
      'toolkit.telemetry.enabled': false,
      'toolkit.telemetry.unified': false,
      'app.update.enabled': false,
      'browser.shell.checkDefaultBrowser': false,
      // Media autoplay
      'media.autoplay.default': 0,
      // Geolocation permission — we set it via context
      'geo.enabled': true,
      // Spoof timezone at pref level too
      'intl.timezone.override': fp.timezone,
      // Don't save passwords prompt
      'signon.rememberSignons': false,
      // Disable safe browsing pings
      'browser.safebrowsing.malware.enabled': false,
      'browser.safebrowsing.phishing.enabled': false,
      // KEEP WebRTC enabled — `typeof RTCPeerConnection === 'undefined'` is
      // a top-3 bot tell. Real Firefox always exposes the API. We block IP
      // leaks via the prefs below: ICE only emits the default proxied address.
      // If RTCPeerConnection were missing entirely AND every IG/YT profile
      // shared that anomaly, the platforms would cluster them instantly.
      'media.peerconnection.enabled': true,
      // Don't gather host candidates (LAN IPs)
      'media.peerconnection.ice.no_host': true,
      // Restrict to one address (the proxied one) — no srflx / relay leakage
      'media.peerconnection.ice.default_address_only': true,
      // Don't loop back via TURN servers — keeps fingerprint stable
      'media.peerconnection.ice.proxy_only': true,
      // Don't expose mDNS hostnames (a tracking vector)
      'media.peerconnection.ice.obfuscate_host_addresses': true,

      // ── TLS fingerprint improvements ────────────────────────────────────────
      // TLS version range: min=TLS 1.2 (3), max=TLS 1.3 (4) — NSS encoding
      'security.tls.version.min': 3,
      'security.tls.version.max': 4,
      // ECH (Encrypted Client Hello) — Firefox 118+; improves TLS handshake realism
      'network.dns.echconfig.enabled': true,
      'network.dns.http3_echconfig.enabled': true,
      // QUIC / HTTP/3 — Firefox supports it; keep enabled for authentic fingerprint
      'network.http.http3.enabled': true,
      // Ensure proper TLS cipher ordering (Firefox NSS defaults)
      'security.ssl3.ecdhe_rsa_aes_256_gcm_sha384': true,
      'security.ssl3.ecdhe_rsa_aes_128_gcm_sha256': true,
      // Disable TLS false start (Firefox does not use it by default)
      'security.ssl.enable_false_start': false,
      // Session ticket support — enabled by default in Firefox; good for JA3 authenticity
      'security.ssl.disable_session_identifiers': false,
      // DNS-over-HTTPS — disable to prevent DNS-level fingerprinting discrepancies
      'network.trr.mode': 0,
    },
  };

  // Geolocation: use a rough city-center coordinate based on profile geo
  // In production these coordinates should come from a geo DB; we use sensible defaults
  const geoCoords = resolveGeoCoords(profile.geo_city, profile.geo_country);

  const contextOptions: pw.BrowserContextOptions = {
    userAgent: fp.userAgent,
    locale: fp.locale,
    timezoneId: fp.timezone,
    viewport: { width: fp.screenWidth, height: fp.screenHeight },
    geolocation: geoCoords,
    permissions: ['geolocation'],
    colorScheme: 'light',
    extraHTTPHeaders: {
      'Accept-Language': fp.languages.join(','),
    },
  };

  // Use persistent context so cookies survive across sessions
  const context = await pw.firefox.launchPersistentContext(
    path.join(profileDir, 'browser-data'),
    {
      ...launchOptions,
      ...contextOptions,
    }
  );

  // Inject fingerprint init script into every page
  const initScript = buildFingerprintInitScript(fp);
  await context.addInitScript(initScript);

  // Restore saved cookies if available
  const savedCookies = loadSessionState(profile.id);
  if (savedCookies && savedCookies.length > 0) {
    await context.addCookies(savedCookies as Parameters<typeof context.addCookies>[0]);
  }

  // Use the first page (persistent context opens one by default)
  const pages = context.pages();
  const page = pages[0] ?? (await context.newPage());

  await page.setExtraHTTPHeaders({
    'Accept-Language': fp.languages.join(', '),
    'Accept-Encoding': 'gzip, deflate, br',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
  });

  // Navigate to a neutral starting page rather than about:blank (blank = bot signal)
  try {
    const startUrl = profile.platform === 'youtube' ? 'https://www.youtube.com' : 'https://www.instagram.com';
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (_) {}

  const session: BrowserSession = {
    profileId: profile.id,
    browser: context.browser()!,
    context,
    page,
    launchedAt: new Date(),
    lastUsedAt: new Date(),
    personality: profile.personality,
    _proxyKey: _proxyKey(proxy),
    _fingerprintHash: _fingerprintHash(profile.fingerprint),
  };

  // Warm up behavioral signals in the background
  warmupPage(page).catch(() => {});

  sessionMap.set(profile.id, session);
  return session;
}

export function getSession(profileId: string): BrowserSession | null {
  const session = sessionMap.get(profileId);
  if (!session) return null;
  // Liveness check — if Chrome crashed or user closed the window, the
  // session is a zombie. Return null so callers re-launch a fresh one.
  try {
    if (session.page.isClosed() || !session.context.browser()?.isConnected()) {
      sessionMap.delete(profileId);
      return null;
    }
  } catch {
    sessionMap.delete(profileId);
    return null;
  }
  return session;
}

// Returns an existing live session ONLY if the profile + proxy + fingerprint
// match what the caller is requesting. Otherwise closes the stale session
// (one whose proxy or fingerprint changed) and returns null so the caller
// can launch fresh. Without this, /launch handed back a stale session that
// silently used the OLD proxy/fingerprint while the operator believed the
// new ones were active.
export async function getMatchingSession(
  profile: Profile,
  proxy: Proxy | null
): Promise<BrowserSession | null> {
  const s = getSession(profile.id);
  if (!s) return null;
  const wantProxy = _proxyKey(proxy);
  const wantFp = _fingerprintHash(profile.fingerprint);
  if (s._proxyKey !== wantProxy || s._fingerprintHash !== wantFp) {
    await closeSession(profile.id);
    return null;
  }
  return s;
}

export async function closeSession(profileId: string): Promise<void> {
  const session = sessionMap.get(profileId);
  if (!session) return;

  try {
    await session.context.close();
  } catch (_err) {
    // Ignore errors on close
  }

  // Delete the stealth Chrome extension dir written for this session.
  // Without this, the dir leaks forever and the 10-newest rotation in
  // stealthExtension.pruneOldExtensions can purge an extension that's
  // currently loaded by another live profile's Chrome.
  if (session._extDir) {
    try {
      const { cleanupStealthExtension } = await import('./stealthExtension');
      cleanupStealthExtension(session._extDir);
    } catch {
      // Non-fatal: dir will be reaped later by pruneOldExtensions
    }
  }

  sessionMap.delete(profileId);
}

export async function closeAllSessions(): Promise<void> {
  const ids = Array.from(sessionMap.keys());
  await Promise.all(ids.map((id) => closeSession(id)));
}

export function getAllSessions(): BrowserSession[] {
  return Array.from(sessionMap.values());
}

// Close sessions that have been idle for more than 4 hours to prevent memory
// leaks. .unref() so the timer doesn't keep Node alive on shutdown — without
// it, closeAllSessions() couldn't exit cleanly because the interval kept
// scheduling. Skip sessions actively held by the BullMQ worker (lock checked
// via _activeProfiles in the orchestrator's postWorker); since we can't read
// that from here, we use a conservative liveness check on the page itself —
// if the page is mid-navigation we wait one cycle.
const SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const _idleSweeper = setInterval(async () => {
  const now = Date.now();
  for (const [id, session] of sessionMap.entries()) {
    if (now - session.lastUsedAt.getTime() <= SESSION_TTL_MS) continue;
    // Heuristic in-flight check: if the page reports a non-empty URL with
    // navigation in progress, defer this cycle. Closing mid-navigation throws
    // unhelpful errors in worker callers.
    let busy = false;
    try {
      // Calling page.url() is cheap; if it throws, the page is gone.
      const u = session.page.url();
      // If the page is still loading we may see 'about:blank' transiently.
      // Look at the context's pages — if there's an active request, defer.
      const pending = session.context.pages().some((p) => {
        try { return !p.isClosed() && p.url().startsWith('http'); } catch { return false; }
      });
      busy = !!u && pending && (now - session.lastUsedAt.getTime() < SESSION_TTL_MS * 1.1);
    } catch { /* page gone — fall through to close */ }
    if (busy) continue;

    console.log(`[camoufox] Closing idle session for profile ${id} (idle > 4h)`);
    await closeSession(id).catch((err) => {
      console.error(`[camoufox] Failed to close idle session for profile ${id}:`, err);
    });
  }
}, 30 * 60 * 1000);
_idleSweeper.unref();

/**
 * Minimal geo coordinate resolver.
 * For accurate results, replace with a MaxMind GeoLite2 or similar DB lookup.
 */
function resolveGeoCoords(
  city: string,
  country: string
): { latitude: number; longitude: number } {
  const knownCities: Record<string, { latitude: number; longitude: number }> = {
    'new york': { latitude: 40.7128, longitude: -74.006 },
    'los angeles': { latitude: 34.0522, longitude: -118.2437 },
    'london': { latitude: 51.5074, longitude: -0.1278 },
    'paris': { latitude: 48.8566, longitude: 2.3522 },
    'tokyo': { latitude: 35.6762, longitude: 139.6503 },
    'sydney': { latitude: -33.8688, longitude: 151.2093 },
    'berlin': { latitude: 52.52, longitude: 13.405 },
    'toronto': { latitude: 43.6532, longitude: -79.3832 },
    'dubai': { latitude: 25.2048, longitude: 55.2708 },
    'singapore': { latitude: 1.3521, longitude: 103.8198 },
    'mumbai': { latitude: 19.076, longitude: 72.8777 },
    'sao paulo': { latitude: -23.5505, longitude: -46.6333 },
    'mexico city': { latitude: 19.4326, longitude: -99.1332 },
    'amsterdam': { latitude: 52.3676, longitude: 4.9041 },
    'madrid': { latitude: 40.4168, longitude: -3.7038 },
    'chicago': { latitude: 41.8781, longitude: -87.6298 },
    'miami': { latitude: 25.7617, longitude: -80.1918 },
    'seattle': { latitude: 47.6062, longitude: -122.3321 },
    'austin': { latitude: 30.2672, longitude: -97.7431 },
    'denver': { latitude: 39.7392, longitude: -104.9903 },
  };

  const cityKey = city.toLowerCase();
  const match = knownCities[cityKey];
  if (match) return match;

  // Fallback: use rough country center with small jitter to look organic
  const countryDefaults: Record<string, { latitude: number; longitude: number }> = {
    US: { latitude: 37.0902, longitude: -95.7129 },
    GB: { latitude: 51.5099, longitude: -0.118 },
    DE: { latitude: 51.1657, longitude: 10.4515 },
    FR: { latitude: 46.2276, longitude: 2.2137 },
    JP: { latitude: 36.2048, longitude: 138.2529 },
    AU: { latitude: -25.2744, longitude: 133.7751 },
    CA: { latitude: 56.1304, longitude: -106.3468 },
    IN: { latitude: 20.5937, longitude: 78.9629 },
    BR: { latitude: -14.235, longitude: -51.9253 },
    SG: { latitude: 1.3521, longitude: 103.8198 },
  };

  const countryMatch = countryDefaults[country.toUpperCase()];
  if (countryMatch) {
    // Add small jitter (~10km)
    return {
      latitude: countryMatch.latitude + (Math.random() - 0.5) * 0.1,
      longitude: countryMatch.longitude + (Math.random() - 0.5) * 0.1,
    };
  }

  // Ultimate fallback — North America center
  return { latitude: 39.5 + (Math.random() - 0.5) * 5, longitude: -98.35 + (Math.random() - 0.5) * 5 };
}
