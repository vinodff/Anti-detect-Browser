import * as fs from 'node:fs';
import * as path from 'node:path';

// Chrome's user-data-dir gets parsed by Google's anti-takeover system on login.
// A fresh empty dir looks suspicious (new device, no history, no preferences).
// We pre-populate it with realistic state so Chrome looks like an existing
// installation a real human has used. This is one of the techniques Dolphin
// Anty / Multilogin replicate at the binary level — we do it at file level.

interface SeedOptions {
  geoCountry: string;
  geoCity: string;
  timezone: string;
  locale: string;
  acceptLanguages: string[];
}

// Realistic Preferences JSON. Chrome writes this on first run and tweaks it
// constantly during normal use. We pre-write a version that looks like a
// Chrome that's been used for a week or two.
function buildPreferences(opts: SeedOptions): Record<string, unknown> {
  const now = new Date();
  const installedDaysAgo = 14 + Math.floor(Math.random() * 21); // 14-35 days
  const installTime = new Date(now.getTime() - installedDaysAgo * 24 * 60 * 60 * 1000);

  return {
    account_id_migration_state: 2,
    account_tracker_service_last_update: String(installTime.getTime()),
    autofill: {
      credit_card_enabled: true,
      profile_enabled: true,
      orphan_rows_removed: true,
    },
    browser: {
      check_default_browser: false,
      first_run_finished: true,
      has_seen_welcome_page: true,
      window_placement: {
        bottom: 1080,
        left: 0,
        maximized: true,
        right: 1920,
        top: 0,
        work_area_bottom: 1040,
        work_area_left: 0,
        work_area_right: 1920,
        work_area_top: 0,
      },
    },
    countryid_at_install: opts.geoCountry === 'IN' ? 19790 : opts.geoCountry === 'US' ? 21843 : 21843,
    default_search_provider: {
      enabled: true,
      synced_guid: '485bf7d3-0215-45af-87dc-538868000000',
    },
    devtools: { preferences: {} },
    download: {
      default_directory: process.platform === 'win32' ? 'C:\\Users\\User\\Downloads' : '/home/user/Downloads',
      directory_upgrade: true,
    },
    extensions: {
      autoupdate: { last_check: String(installTime.getTime()) },
      last_chrome_version: '148.0.7778.169',
      settings: {},
      ui: { developer_mode: false },
    },
    google: {
      services: {
        signin_scoped_device_id: '', // intentionally empty — gets populated on first Google login
      },
    },
    intl: {
      accept_languages: opts.acceptLanguages.join(','),
      app_locale: opts.locale,
      selected_languages: opts.locale,
    },
    media: { engagement: { schema_version: 4 } },
    net: {
      network_prediction_options: 1,
    },
    plugins: {
      always_open_pdf_externally: false,
    },
    privacy_sandbox: {
      first_party_sets_data_access_allowed_initialized: true,
      m1: {
        consent_decision_made: true,
        eea_notice_acknowledged: true,
      },
    },
    profile: {
      avatar_index: 0,
      content_settings: { exceptions: {} },
      created_by_version: '148.0.7778.169',
      creation_time: String(installTime.getTime()),
      default_content_setting_values: {},
      exit_type: 'Normal',
      exited_cleanly: true,
      gaia_info_picture_url: 'NO_URL',
      last_engagement_time: String(now.getTime() - 3600000),
      last_time_obsolete_http_credentials_removed: String(installTime.getTime()),
      last_used: String(now.getTime() - 1800000),
      name: 'Person 1',
      password_manager_enabled: true,
    },
    safebrowsing: {
      enabled: true,
      enhanced: false,
      scout_reporting_enabled: false,
    },
    search: { suggest_enabled: true },
    sessions: { session_data_status: 1 },
    signin: {
      // CRITICAL: false = Chrome's built-in account sign-in (gaia/sync) is disabled.
      // This is NOT the same as Google web login. Users can still be logged into
      // google.com via cookies. Setting this to true lets Chrome's gaia sign-in
      // propagate across profiles via Windows Credential Manager, causing all
      // profiles to appear signed into the same Google account.
      allowed: false,
      allowed_on_next_startup: false,
    },
    sync: { has_setup_completed: false },
    translate: { enabled: true },
    translate_blocked_languages: [],
    variations_country: opts.geoCountry.toLowerCase(),
    variations_seed_signature: '',
    webrtc: {
      multiple_routes_enabled: true,
      nonproxied_udp_enabled: true,
    },
  };
}

// Local State (sibling to Default/) — top-level Chrome state file
function buildLocalState(opts: SeedOptions): Record<string, unknown> {
  return {
    browser: {
      enabled_labs_experiments: [],
      window_placement: {},
    },
    component_updates: { components: [] },
    legacy: { profile: { name: { migrated: true } } },
    profile: {
      info_cache: {
        Default: {
          active_time: Date.now() / 1000,
          avatar_icon: 'chrome://theme/IDR_PROFILE_AVATAR_0',
          background_apps: false,
          force_signin_profile_locked: false,
          gaia_id: '',
          gaia_name: '',
          is_consented_primary_account: false,
          is_ephemeral: false,
          is_using_default_avatar: true,
          is_using_default_name: true,
          name: 'Person 1',
          shortcut_name: '',
          user_name: '',
        },
      },
      last_active_profiles: ['Default'],
      last_used: 'Default',
      profile_counts_reported: Date.now() / 1000,
      profiles_created: 1,
    },
    user_experience_metrics: {
      client_id: '', // Chrome generates a UUID here; we leave empty so it generates on first run
      client_id_timestamp: 0,
      low_entropy_source3: Math.floor(Math.random() * 8000),
      machine_id: { initial: '' },
      session_id: 0,
      stability: { stats_buildtime: 0, stats_version: '' },
    },
    variations_country: opts.geoCountry.toLowerCase(),
  };
}

// First Run sentinel — tells Chrome "we've completed first-run UX"
const FIRST_RUN_CONTENT = '';

// Realistic bookmarks
function buildBookmarks(opts: SeedOptions): Record<string, unknown> {
  const now = String(Date.now() * 1000); // Chrome uses microseconds since Windows epoch
  const baseId = 100;
  let id = baseId;
  const next = (): string => String(id++);

  const isIndia = opts.geoCountry === 'IN';

  return {
    checksum: '',
    roots: {
      bookmark_bar: {
        children: [
          { id: next(), name: 'Gmail', type: 'url', url: 'https://mail.google.com/', date_added: now },
          { id: next(), name: 'YouTube', type: 'url', url: 'https://www.youtube.com/', date_added: now },
          { id: next(), name: 'Google Maps', type: 'url', url: 'https://maps.google.com/', date_added: now },
          ...(isIndia
            ? [
                { id: next(), name: 'Flipkart', type: 'url', url: 'https://www.flipkart.com/', date_added: now },
                { id: next(), name: 'Cricbuzz', type: 'url', url: 'https://www.cricbuzz.com/', date_added: now },
              ]
            : [
                { id: next(), name: 'Amazon', type: 'url', url: 'https://www.amazon.com/', date_added: now },
                { id: next(), name: 'Reddit', type: 'url', url: 'https://www.reddit.com/', date_added: now },
              ]),
        ],
        date_added: now,
        date_modified: now,
        id: '1',
        name: 'Bookmarks bar',
        type: 'folder',
      },
      other: { children: [], date_added: now, date_modified: now, id: '2', name: 'Other bookmarks', type: 'folder' },
      synced: { children: [], date_added: now, date_modified: now, id: '3', name: 'Mobile bookmarks', type: 'folder' },
    },
    version: 1,
  };
}

// Build a barebones History SQLite database via raw SQL inserts.
// We use a small SQLite library if available; otherwise we skip history
// (Preferences alone is the most important seed).
async function seedHistory(_dir: string, _opts: SeedOptions): Promise<void> {
  // Chrome's History DB schema is complex. We'd need better-sqlite3 to write it
  // safely. For now we skip; Preferences + Bookmarks + Local State are the
  // higher-signal files. History is appended naturally as the user browses.
}

export interface SeedResult {
  seeded: boolean;
  reason?: string;
  files_written: string[];
}

// Sentinel file written last — its presence means the seed completed fully.
// Checking individual data files (e.g. Preferences) is unreliable because a
// process crash between writes leaves a partially-seeded dir that looks done.
const SEED_DONE_SENTINEL = '.ghoststack-seeded';

// Seed a Chrome user-data-dir with realistic state. Idempotent: uses a
// sentinel file to confirm all files were written in a previous run. If the
// sentinel is absent but data files exist (partial-seed crash), re-seeds.
export async function seedChromeProfile(userDataDir: string, opts: SeedOptions): Promise<SeedResult> {
  const defaultDir = path.join(userDataDir, 'Default');
  const filesWritten: string[] = [];

  // Only skip if the sentinel exists — guarantees all files were written.
  if (fs.existsSync(path.join(userDataDir, SEED_DONE_SENTINEL))) {
    return { seeded: false, reason: 'already_seeded', files_written: [] };
  }

  fs.mkdirSync(defaultDir, { recursive: true });

  // 1. Default/Preferences
  const prefsPath = path.join(defaultDir, 'Preferences');
  fs.writeFileSync(prefsPath, JSON.stringify(buildPreferences(opts), null, 2));
  filesWritten.push('Default/Preferences');

  // 2. Default/Bookmarks
  const bookmarksPath = path.join(defaultDir, 'Bookmarks');
  fs.writeFileSync(bookmarksPath, JSON.stringify(buildBookmarks(opts), null, 2));
  filesWritten.push('Default/Bookmarks');

  // 3. Local State (top-level)
  const localStatePath = path.join(userDataDir, 'Local State');
  fs.writeFileSync(localStatePath, JSON.stringify(buildLocalState(opts), null, 2));
  filesWritten.push('Local State');

  // 4. First Run sentinel — tells Chrome "skip onboarding"
  const firstRunPath = path.join(userDataDir, 'First Run');
  fs.writeFileSync(firstRunPath, FIRST_RUN_CONTENT);
  filesWritten.push('First Run');

  // 5. Default/Login Data — empty SQLite-shaped file so Chrome doesn't recreate it
  // (skip if we don't have sqlite — it's optional)
  await seedHistory(defaultDir, opts);

  // Write completion sentinel last — crash before this = re-seed on next launch
  fs.writeFileSync(path.join(userDataDir, SEED_DONE_SENTINEL), new Date().toISOString());

  return { seeded: true, files_written: filesWritten };
}

/**
 * Strip Chrome's built-in gaia (Google account sync) sign-in state from a
 * user-data-dir WITHOUT touching web session cookies.
 *
 * Why this is needed:
 *   When Chrome signs into a Google account in any profile, it writes the
 *   gaia_id/gaia_name to Local State AND stores a device-level token in
 *   Windows Credential Manager. When a NEW Chrome profile starts on the same
 *   device, Chrome reads that device token and auto-activates its own sign-in
 *   for the new profile, making every profile appear logged into the same
 *   Google account.
 *
 *   This function clears the in-file gaia markers so Chrome starts each
 *   profile in a "not signed into Chrome" state. Google web login (cookies)
 *   is unaffected — the user will still be logged into youtube.com/instagram.com
 *   via the session cookies saved during manual login.
 *
 * Call this BEFORE launchPersistentContext on every profile launch.
 * It is fast (two JSON file edits) and idempotent.
 */
export function clearChromeSignIn(userDataDir: string): void {
  // 1. Strip gaia fields from Local State → profile/info_cache/Default
  const localStatePath = path.join(userDataDir, 'Local State');
  try {
    if (fs.existsSync(localStatePath)) {
      const raw = fs.readFileSync(localStatePath, 'utf8');
      const state = JSON.parse(raw) as Record<string, unknown>;
      const profileSection = (state['profile'] ?? {}) as Record<string, unknown>;
      const infoCache = (profileSection['info_cache'] ?? {}) as Record<string, unknown>;

      const gaiaFields = [
        'gaia_id', 'gaia_name', 'gaia_given_name', 'gaia_picture_file_name',
        'user_name', 'hosted_domain', 'is_consented_primary_account',
      ];
      let changed = false;
      for (const profileKey of Object.keys(infoCache)) {
        const entry = infoCache[profileKey] as Record<string, unknown>;
        for (const field of gaiaFields) {
          if (entry[field] && entry[field] !== '' && entry[field] !== false) {
            entry[field] = field === 'is_consented_primary_account' ? false : '';
            changed = true;
          }
        }
      }
      // Also clear the top-level account_info array Chrome sometimes writes
      if (Array.isArray(state['account_info']) && (state['account_info'] as unknown[]).length > 0) {
        state['account_info'] = [];
        changed = true;
      }
      if (changed) {
        fs.writeFileSync(localStatePath, JSON.stringify(state, null, 2), 'utf8');
      }
    }
  } catch {
    // Non-fatal: if Local State is locked or malformed, Chrome will recreate it
  }

  // 2. Strip gaia/signin sections from Default/Preferences
  const prefsPath = path.join(userDataDir, 'Default', 'Preferences');
  try {
    if (fs.existsSync(prefsPath)) {
      const raw = fs.readFileSync(prefsPath, 'utf8');
      const prefs = JSON.parse(raw) as Record<string, unknown>;
      let changed = false;

      // Force Chrome sign-in off
      const signin = (prefs['signin'] ?? {}) as Record<string, unknown>;
      if (signin['allowed'] !== false) { signin['allowed'] = false; changed = true; }
      if (signin['allowed_on_next_startup'] !== false) { signin['allowed_on_next_startup'] = false; changed = true; }
      prefs['signin'] = signin;

      // Clear any stored Google account info Chrome may have written
      const googleSection = (prefs['google'] ?? {}) as Record<string, unknown>;
      const services = (googleSection['services'] ?? {}) as Record<string, unknown>;
      if (services['signin_scoped_device_id']) {
        services['signin_scoped_device_id'] = '';
        changed = true;
      }
      prefs['google'] = googleSection;

      if (changed) {
        fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2), 'utf8');
      }
    }
  } catch {
    // Non-fatal
  }
}
