import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';

const EXT_ROOT = path.join(os.homedir(), '.ghoststack', 'stealth-ext');

// Don't prune dirs younger than this — they may belong to a still-loading Chrome.
// Chrome reads --load-extension files at launch time; if we prune mid-launch,
// Chrome silently disables the extension and the stealth init script never runs.
const EXT_MIN_AGE_MS = 60 * 60 * 1000;

// Build a temporary Chrome extension that injects our stealth script via
// Manifest V3 content_scripts with world:"MAIN". Extension-based injection
// is invisible to Google's OAuth automation detection because:
//   1. It does NOT use CDP Page.addScriptToEvaluateOnNewDocument
//   2. It does NOT trigger Runtime.enable side-effects
//   3. It runs in the same JS context as page code (world:MAIN) and is
//      indistinguishable from user-installed extensions
//
export interface BuildExtOptions {
  // Strip these request headers from EVERY outbound request via MV3
  // declarativeNetRequest. This runs at the network layer, BEFORE Chrome
  // generates its UA-CH headers from its compiled-in brand list. The only
  // way to remove Sec-CH-UA from outgoing requests of a real Chrome binary.
  stripRequestHeaders?: string[];
  // For diagnostics — written to stealth-meta.json alongside the script so
  // operators can inspect what was injected without grep-ing stealth.js.
  diagnosticTag?: string;
}

// --load-extension ONLY works in headed (non-headless) Chrome, so this is
// used for headed Chrome sessions only. Headless probe sessions fall back to
// context.addInitScript().
export function buildStealthExtension(initScript: string, options?: BuildExtOptions): string {
  fs.mkdirSync(EXT_ROOT, { recursive: true });

  // Use a UUID — PID+Date.now() collides in containers (namespaced pids = 1)
  // and when two parallel workers spawn within the same ms. Collision means
  // both Chromes load the SAME stealth.js, so two profiles get the same
  // fingerprint init values. randomUUID is collision-proof and short enough
  // for a Chrome --load-extension path.
  const extDir = path.join(EXT_ROOT, `ext-${crypto.randomUUID()}`);
  fs.mkdirSync(extDir, { recursive: true });

  const stripHeaders = options?.stripRequestHeaders ?? [];

  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: 'GhostStack',
    version: '1.0',
    // world: "MAIN" requires Chrome 111+. Runs in the page's JS context, not
    // extension isolated world — so overrides to navigator/window are visible
    // to the page's own scripts exactly as if the page itself set them.
    content_scripts: [
      {
        matches: ['<all_urls>'],
        js: ['stealth.js'],
        run_at: 'document_start',
        all_frames: true,
        world: 'MAIN',
      },
    ],
  };

  if (stripHeaders.length > 0) {
    // declarativeNetRequest rule that strips the listed request headers from
    // every outgoing HTTPS request. This is how we kill Sec-CH-UA, Sec-CH-DPR,
    // Sec-CH-Device-Memory etc. for iOS profiles — Chrome generates these
    // AFTER content scripts run, so JS overrides can't reach them. dNR runs
    // at the network layer, before the request is sent.
    manifest['permissions'] = ['declarativeNetRequest'];
    manifest['host_permissions'] = ['<all_urls>'];
    manifest['declarative_net_request'] = {
      rule_resources: [
        {
          id: 'strip_headers',
          enabled: true,
          path: 'rules.json',
        },
      ],
    };
    const rules = [
      {
        id: 1,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: stripHeaders.map((h) => ({ header: h, operation: 'remove' })),
        },
        condition: {
          // Strip on ALL outbound requests including the main frame, subframes,
          // xhr, fetch, scripts, images, media, etc. resourceTypes = all known.
          resourceTypes: [
            'main_frame', 'sub_frame', 'stylesheet', 'script', 'image',
            'font', 'object', 'xmlhttprequest', 'ping', 'csp_report',
            'media', 'websocket', 'webtransport', 'webbundle', 'other',
          ],
        },
      },
    ];
    fs.writeFileSync(path.join(extDir, 'rules.json'), JSON.stringify(rules));
  }

  fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  // Wrap in try/catch so a JS error in the script doesn't break page load.
  // Also emit a diagnostic marker so the operator can verify the script ran:
  //   open DevTools console — look for "[ghoststack] init ok" and the tag.
  const diagnosticTag = options?.diagnosticTag ?? 'unspecified';
  fs.writeFileSync(
    path.join(extDir, 'stealth.js'),
    `try { console.log('[ghoststack] init starting (' + ${JSON.stringify(diagnosticTag)} + ')'); ${initScript}; console.log('[ghoststack] init ok'); } catch (_ghostErr) { console.warn('[ghoststack] init error:', _ghostErr); }`
  );
  // Emit a sidecar metadata file so the operator can inspect what was injected
  // without parsing the minified stealth.js. Useful for "did the extension
  // actually load with my iOS fingerprint?" debugging.
  fs.writeFileSync(
    path.join(extDir, 'stealth-meta.json'),
    JSON.stringify({
      built_at: new Date().toISOString(),
      diagnostic_tag: diagnosticTag,
      strip_headers: stripHeaders,
      init_script_bytes: initScript.length,
    }, null, 2)
  );

  // Prune stale extension dirs (keep newest 10 to handle concurrent sessions)
  pruneOldExtensions();

  return extDir;
}

export function cleanupStealthExtension(extDir: string): void {
  try {
    fs.rmSync(extDir, { recursive: true, force: true });
  } catch {
    // Non-fatal — OS will clean temp on reboot
  }
}

function pruneOldExtensions(): void {
  try {
    if (!fs.existsSync(EXT_ROOT)) return;
    const now = Date.now();
    // Only delete dirs older than EXT_MIN_AGE_MS. The previous "keep newest 10"
    // policy could delete an extension that was actively being loaded by a
    // mid-launch Chrome instance, silently disabling the stealth script.
    // closeSession() now cleans dirs explicitly via cleanupStealthExtension,
    // so this is just a safety net for crashed-without-cleanup leaks.
    for (const d of fs.readdirSync(EXT_ROOT)) {
      if (!d.startsWith('ext-')) continue;
      try {
        const full = path.join(EXT_ROOT, d);
        const age = now - fs.statSync(full).mtimeMs;
        if (age > EXT_MIN_AGE_MS) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch { /* skip this entry */ }
    }
  } catch {
    // Non-fatal
  }
}
