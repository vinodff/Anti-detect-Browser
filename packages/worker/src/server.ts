import Fastify, { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import type { Profile, Proxy, PersonalityVector } from '@ghoststack/shared';
import { open as openSecret } from '@ghoststack/shared';
import {
  launchProfile,
  getSession,
  getMatchingSession,
  closeSession,
  getAllSessions,
} from './browser/camoufox';
import { isTorAvailable, getTorProxyConfig } from './browser/tor';
import { executeWarmupPhase } from './warmup/sequences';
import { samplePersonality } from './behavior/personality';
import { runShadowbanProbe } from './probes/shadowban';
import { runFingerprintProbe } from './probes/fingerprint';
import { runFullProbe } from './probes/fullSuite';
import { postToInstagramFeed } from './platforms/instagram/feedPost';
import { postStory } from './platforms/instagram/stories';
import { postInstagramReel } from './platforms/instagram/reel';
import { instagramLogin } from './platforms/instagram/login';
import { uploadYouTubeVideo } from './platforms/youtube/upload';
import { youtubeLogin } from './platforms/youtube/login';

const LaunchSchema = z.object({
  engine: z.enum(['firefox', 'chrome']).optional(),
  profile: z.object({
    id: z.string(),
    name: z.string(),
    platform: z.enum(['instagram', 'youtube']),
    handle: z.string().optional(),
    proxy_id: z.string().optional(),
    status: z.enum(['active', 'paused', 'banned', 'warming', 'quarantined']),
    warmup_phase: z.enum(['day1', 'day2_3', 'day4_7', 'day8_14', 'ready']),
    created_at: z.string(),
    last_active_at: z.string().optional(),
    geo_country: z.string(),
    geo_city: z.string(),
    os_family: z.string(),
    personality: z.any(),
    fingerprint: z.any(),
    profile_dir: z.string(),
    account_age_days: z.number(),
  }),
  proxy: z
    .object({
      id: z.string(),
      type: z.enum(['http', 'https', 'socks5']),
      host: z.string(),
      port: z.number(),
      username: z.string().optional(),
      password: z.string().optional(),
      geo_country: z.string(),
      geo_city: z.string(),
      carrier: z.string().optional(),
      trust_tier: z.enum(['mobile_carrier', 'residential', 'datacenter']),
      health_score: z.number(),
      status: z.enum(['active', 'disabled', 'checking', 'failed']),
      assigned_profile_id: z.string().optional(),
      last_checked_at: z.string().optional(),
      latency_ms: z.number().optional(),
      created_at: z.string(),
    })
    .nullable()
    .optional(),
});

const PostJobSchema = z.object({
  profile: LaunchSchema.shape.profile,
  proxy: LaunchSchema.shape.proxy,
  post: z.object({
    id: z.string(),
    profile_id: z.string(),
    platform: z.enum(['instagram', 'youtube']),
    post_type: z.enum(['feed', 'reel', 'story', 'short', 'video']),
    status: z.string(),
    scheduled_at: z.string(),
    media_paths: z.array(z.string()),
    caption: z.string().optional(),
    hashtags: z.array(z.string()).optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    tags: z.array(z.string()).optional(),
    created_at: z.string(),
  }),
});

const WarmupSchema = z.object({
  profile: LaunchSchema.shape.profile,
  proxy: LaunchSchema.shape.proxy,
  // Optional session length in minutes (the "timer"). Clamped 2–90 min in the
  // warmup engine. If omitted, the profile's phase max_session_min is used.
  durationMinutes: z.number().min(1).max(120).optional(),
});

const ProbeSchema = z.object({
  profile_id: z.string(),
  proxy: LaunchSchema.shape.proxy,
});

// Shared geo-leak guard. A profile launched without a working proxy (and
// without Tor) exposes the host's real IP/IPv6/ISP/geo, contradicting the
// profile's claimed location — the single most-detected anti-pattern. This
// helper centralizes the refusal so EVERY launch path (launch, warmup, post,
// manual-login) enforces it identically. Returns null when launch is allowed,
// or a { code, message } object describing why it's refused.
function geoLeakRefusal(opts: {
  proxy?: { status?: string } | null;
  allowGeoLeak?: boolean;
}): { code: string; message: string } | null {
  const hasUsableProxy = !!opts.proxy && opts.proxy.status !== 'failed';
  const torEnabled = process.env['USE_TOR'] === 'true';
  if (hasUsableProxy || torEnabled || opts.allowGeoLeak) return null;
  return {
    code: 'NO_PROXY_NO_TOR',
    message:
      "Launch refused: no proxy assigned and Tor is not enabled. This would expose the host machine's real IP, IPv6, and ISP, contradicting the profile's claimed geo. Assign a proxy, set USE_TOR=true with Tor running, or pass { allow_geo_leak: true } to override for local testing.",
  };
}

export async function buildServer(): Promise<FastifyInstance> {
  const server = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      transport:
        process.env.NODE_ENV !== 'production'
          ? { target: 'pino-pretty', options: { colorize: true } }
          : undefined,
    },
  });

  await server.register(cors, {
    origin: process.env.ALLOWED_ORIGINS?.split(',') ?? ['http://localhost:3001'],
    methods: ['GET', 'POST', 'DELETE'],
  });

  // ── Worker auth ──────────────────────────────────────────────────────────────
  // The worker exposes /launch, /post, /login/instagram, /login/youtube etc.
  // Any caller that can reach :3002 could:
  //   - launch a browser pinned to an arbitrary profile_dir (path traversal)
  //   - POST credentials through the operator's IP + fingerprint
  //   - inject malicious profile data
  // Require a shared secret on every state-changing route. The orchestrator
  // sets WORKER_TOKEN in its env and forwards it on every request. /ping and
  // /health stay open so monitoring + the orchestrator's reachability check work.
  const WORKER_TOKEN = process.env['WORKER_TOKEN'] ?? '';
  if (!WORKER_TOKEN && process.env['NODE_ENV'] === 'production') {
    throw new Error('WORKER_TOKEN is required in production. Set it in the worker .env and orchestrator .env to the same random string.');
  }
  server.addHook('preHandler', async (req, reply) => {
    // Endpoints that stay open
    if (req.routerPath === '/health' || req.routerPath === '/system/tor' || req.url === '/ping') return;
    // In dev with no token, allow loopback only
    if (!WORKER_TOKEN) {
      const ip = req.ip ?? '';
      if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return;
      reply.code(401).send({ error: 'Worker auth required (loopback-only without WORKER_TOKEN)' });
      return;
    }
    const provided = req.headers['x-worker-token'];
    if (provided !== WORKER_TOKEN) {
      reply.code(401).send({ error: 'Invalid or missing X-Worker-Token' });
    }
  });

  // Health check
  server.get('/health', async (_req: FastifyRequest, reply: FastifyReply) => {
    const sessions = getAllSessions();
    return reply.send({
      status: 'ok',
      activeSessions: sessions.length,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  // Tor status — used by the UI to show whether free IP masking is available
  // and to tell the operator to start Tor if it isn't.
  server.get('/system/tor', async (_req: FastifyRequest, reply: FastifyReply) => {
    const available = await isTorAvailable();
    const cfg = getTorProxyConfig();
    return reply.send({
      available,
      use_tor_env: process.env['USE_TOR'] === 'true',
      proxy: cfg.server,
      host: cfg.host,
      port: cfg.port,
      install_url: 'https://www.torproject.org/download/',
      hint: available
        ? 'Tor is running. Profiles without a proxy will auto-route through Tor when USE_TOR=true is set in the worker .env'
        : 'Tor is not reachable on 127.0.0.1:9050. Install Tor Browser, start it, then this status will flip to available.',
    });
  });

  // List active sessions
  server.get('/sessions', async (_req: FastifyRequest, reply: FastifyReply) => {
    const sessions = getAllSessions();
    return reply.send(
      sessions.map((s) => ({
        profileId: s.profileId,
        launchedAt: s.launchedAt.toISOString(),
        lastUsedAt: s.lastUsedAt.toISOString(),
      }))
    );
  });

  // Close a specific session
  server.delete(
    '/sessions/:profileId',
    async (req: FastifyRequest<{ Params: { profileId: string } }>, reply: FastifyReply) => {
      const { profileId } = req.params;
      const session = getSession(profileId);
      if (!session) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      await closeSession(profileId);
      return reply.send({ success: true });
    }
  );

  // Launch a browser session for a profile
  server.post('/launch', async (req: FastifyRequest, reply: FastifyReply) => {
    const parse = LaunchSchema.safeParse(req.body);
    if (!parse.success) {
      const issues = parse.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      return reply.code(400).send({ error: `Schema validation failed — ${issues}` });
    }
    const { profile, proxy, engine } = parse.data;
    // Unseal proxy credentials if the orchestrator sealed them.
    if (proxy) {
      if (proxy.username !== undefined && proxy.username !== null) {
        proxy.username = openSecret<string>(proxy.username);
      }
      if (proxy.password !== undefined && proxy.password !== null) {
        proxy.password = openSecret<string>(proxy.password);
      }
    }

    // Geo-leak guard (shared helper — enforced identically on every path).
    const allowGeoLeak = (req.body as { allow_geo_leak?: boolean })?.allow_geo_leak === true;
    const refusal = geoLeakRefusal({ proxy: proxy as { status?: string } | null, allowGeoLeak });
    if (refusal) {
      return reply.code(412).send({
        error: refusal.message,
        code: refusal.code,
        profile_geo: { country: profile.geo_country, city: profile.geo_city, timezone: profile.fingerprint?.timezone },
      });
    }

    try {
      // P0-11: only reuse if proxy + fingerprint also match. If the operator
      // changed the proxy or rotated the fingerprint between calls, a reused
      // session would silently keep using the old values.
      const existing = await getMatchingSession(profile as Profile, (proxy as Proxy) ?? null);
      if (existing) {
        return reply.send({
          success: true,
          reused: true,
          profileId: profile.id,
          launchedAt: existing.launchedAt.toISOString(),
        });
      }

      const session = await launchProfile(profile as Profile, (proxy as Proxy) ?? null, { engine });
      return reply.send({
        success: true,
        reused: false,
        profileId: session.profileId,
        launchedAt: session.launchedAt.toISOString(),
      });
    } catch (err) {
      const msg = err instanceof Error
        ? (err.message || err.constructor.name || 'Unknown error')
        : String(err) || 'Unknown error launching browser';
      server.log.error({ err }, `Failed to launch profile: ${msg}`);
      return reply.code(500).send({ error: msg });
    }
  });

  // Execute a posting job
  server.post('/post', async (req: FastifyRequest, reply: FastifyReply) => {
    const parse = PostJobSchema.safeParse(req.body);
    if (!parse.success) {
      return reply.code(400).send({ error: parse.error.flatten() });
    }
    const { profile, proxy, post } = parse.data;
    // Unseal proxy credentials if the orchestrator sealed them.
    if (proxy) {
      if (proxy.username !== undefined && proxy.username !== null) {
        proxy.username = openSecret<string>(proxy.username);
      }
      if (proxy.password !== undefined && proxy.password !== null) {
        proxy.password = openSecret<string>(proxy.password);
      }
    }
    // Geo-leak guard — never post over the real IP.
    const postRefusal = geoLeakRefusal({ proxy: proxy as { status?: string } | null });
    if (postRefusal) {
      return reply.code(412).send({ error: postRefusal.message, code: postRefusal.code });
    }

    try {
      let session = getSession(profile.id);
      if (!session) {
        session = await launchProfile(profile as Profile, (proxy as Proxy) ?? null);
      }

      const personality = ((profile as { personality?: PersonalityVector }).personality ?? samplePersonality(profile.id)) as PersonalityVector;
      let result: { success: boolean; postUrl?: string; videoId?: string; challenge?: string };

      if (profile.platform === 'instagram') {
        const mediaPath = post.media_paths[0] ?? '';
        if (post.post_type === 'story') {
          result = await postStory(session.page, mediaPath, personality);
        } else if (post.post_type === 'reel') {
          result = await postInstagramReel(
            session.page,
            { mediaPath, caption: post.caption ?? '', hashtags: post.hashtags ?? [] },
            personality
          );
        } else {
          // Pass profile.handle so feedPost can verify the active IG account
          // matches the profile's claimed handle before clicking Share.
          result = await postToInstagramFeed(
            session.page,
            {
              mediaPath,
              caption: post.caption ?? '',
              hashtags: post.hashtags ?? [],
              expectedHandle: profile.handle,
            },
            personality
          );
        }
      } else {
        result = await uploadYouTubeVideo(
          session.page,
          {
            videoPath: post.media_paths[0] ?? '',
            title: post.title ?? '',
            description: post.description ?? '',
            tags: post.tags ?? [],
            isShort: post.post_type === 'short',
            addEndScreen: post.post_type === 'video',
          },
          personality
        );
      }

      session.lastUsedAt = new Date();
      return reply.send(result);
    } catch (err) {
      server.log.error({ err }, 'Post job failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // Run a warmup session
  server.post('/warmup', async (req: FastifyRequest, reply: FastifyReply) => {
    const parse = WarmupSchema.safeParse(req.body);
    if (!parse.success) {
      return reply.code(400).send({ error: parse.error.flatten() });
    }
    const { profile, proxy, durationMinutes } = parse.data;
    if (proxy) {
      if (proxy.username) proxy.username = openSecret<string>(proxy.username);
      if (proxy.password) proxy.password = openSecret<string>(proxy.password);
    }
    // Geo-leak guard — never warm up an account over the real IP.
    const warmupRefusal = geoLeakRefusal({
      proxy: proxy as { status?: string } | null,
      allowGeoLeak: (req.body as { allow_geo_leak?: boolean })?.allow_geo_leak === true,
    });
    if (warmupRefusal) {
      return reply.code(412).send({ error: warmupRefusal.message, code: warmupRefusal.code });
    }

    try {
      let session = getSession(profile.id);
      if (!session) {
        session = await launchProfile(profile as Profile, (proxy as Proxy) ?? null);
      }

      // Use the RICH phase-aware warmup: opens posts, watches reels/shorts,
      // searches, likes, comments (later phases), follows, navigates back —
      // and runs for the requested duration via a time-budgeted action loop.
      const personality = session.personality
        ?? (profile as { personality?: PersonalityVector }).personality
        ?? samplePersonality(profile.id);
      const durationMs = durationMinutes ? durationMinutes * 60 * 1000 : undefined;
      await executeWarmupPhase(
        session.page,
        profile as Profile,
        profile.platform,
        personality as PersonalityVector,
        { durationMs },
      );

      session.lastUsedAt = new Date();
      return reply.send({ success: true, profileId: profile.id, phase: profile.warmup_phase, durationMinutes: durationMinutes ?? null });
    } catch (err) {
      server.log.error({ err }, 'Warmup session failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // Manual login — spawns the user's real Chrome (no Playwright, no CDP) at
  // the profile's chrome data dir. User logs in to Google, closes the browser,
  // and our automated Chrome will reuse those cookies next time. The ONLY
  // reliable way to get past Google's accounts.google.com/v3/signin/rejected
  // is to never let Google see the CDP-controlled Chrome touch the login flow.
  server.post('/manual-login/:profileId', async (req: FastifyRequest<{ Params: { profileId: string }; Body?: { geoCountry?: string; geoCity?: string; timezone?: string; locale?: string; acceptLanguages?: string[]; fingerprint?: unknown; proxy?: { type?: string; host?: string; port?: number; username?: string; password?: string; status?: string }; allow_geo_leak?: boolean } }>, reply: FastifyReply) => {
    const { profileId } = req.params;
    // Validate profileId is a UUID before any filesystem operation. Without
    // this, a value like '../../../../foo' would resolve outside PROFILES_DIR
    // and `wipeProfileSession` would happily delete files anywhere on disk.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profileId)) {
      return reply.code(400).send({ error: 'profileId must be a UUID' });
    }

    // Geo-leak guard — manual-login launches REAL Chrome; without a proxy it
    // would expose the operator's real IP to Google during sign-in. Unseal
    // proxy creds first, then enforce.
    const mlProxy = req.body?.proxy;
    if (mlProxy?.username) mlProxy.username = openSecret<string>(mlProxy.username);
    if (mlProxy?.password) mlProxy.password = openSecret<string>(mlProxy.password);
    const mlAllowGeoLeak = req.body?.allow_geo_leak === true;
    const mlRefusal = geoLeakRefusal({
      proxy: mlProxy as { status?: string } | null,
      allowGeoLeak: mlAllowGeoLeak,
    });
    if (mlRefusal) {
      return reply.code(412).send({ error: mlRefusal.message, code: mlRefusal.code });
    }
    const path = await import('node:path');
    const fs = await import('node:fs');
    const child = await import('node:child_process');

    const profilesDir = process.env['PROFILES_DIR'] ?? './data/profiles';
    // Chrome requires an absolute path for --user-data-dir.
    const userDataDir = path.resolve(profilesDir, profileId, 'browser-data-chrome');
    fs.mkdirSync(userDataDir, { recursive: true });

    // STEP 1: Wipe all previous session data so the user starts from a
    // completely clean slate — no pre-filled Google account, no remembered
    // passwords, no cookies from any previous or bled session.
    // This runs BEFORE seeding so the seed always writes fresh state.
    try {
      const { wipeProfileSession } = await import('./browser/profileManager');
      const { clearChromeSignIn } = await import('./browser/profileSeeder');
      wipeProfileSession(userDataDir);
      clearChromeSignIn(userDataDir);
    } catch { /* non-fatal */ }

    // Also remove the seeder sentinel so seedChromeProfile always re-seeds
    // with the current settings (including signin.allowed: false).
    try {
      const sentinelPath = path.join(userDataDir, '.ghoststack-seeded');
      if (fs.existsSync(sentinelPath)) fs.unlinkSync(sentinelPath);
    } catch { /* non-fatal */ }

    // STEP 2: Re-seed with realistic "lived-in" Chrome state.
    // Google's anti-takeover flags fresh empty dirs harder during sign-in.
    // CRITICAL: use the profile's actual geo/locale/timezone from the request
    // body. Mismatch between Preferences values and JS fingerprint → rejection.
    try {
      const { seedChromeProfile } = await import('./browser/profileSeeder');
      const body = req.body ?? {};
      await seedChromeProfile(userDataDir, {
        geoCountry: body.geoCountry ?? 'US',
        geoCity: body.geoCity ?? 'New York',
        timezone: body.timezone ?? 'America/New_York',
        locale: body.locale ?? 'en-US',
        acceptLanguages: body.acceptLanguages ?? ['en-US', 'en'],
      }).catch(() => {});
    } catch {
      // non-fatal
    }

    // Find real Chrome binary on the host
    const candidates = process.platform === 'win32'
      ? [
          `${process.env['ProgramFiles']}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env['LOCALAPPDATA']}\\Google\\Chrome\\Application\\chrome.exe`,
        ]
      : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];

    const chromePath = candidates.find((p) => p && fs.existsSync(p));
    if (!chromePath) {
      return reply.code(500).send({ error: 'Real Chrome not found on this host. Install Chrome from google.com/chrome' });
    }

    // CRITICAL: do NOT pass any debugging-port or automation-related args.
    // We want this Chrome to look 100% like a user-launched Chrome to Google.
    //
    // ── DESKTOP-COHERENT stealth (Google login compatibility) ────────────────
    // Google sign-in rejects any browser whose UA contradicts its JS engine.
    // An iOS Safari UA on real Chrome (Blink/V8) = guaranteed "This browser or
    // app may not be secure" wall — Safari is WebKit, Chrome is Blink, and
    // Google checks for WebKit-specific behaviour. So for manual-login we
    // ALWAYS coerce the profile to a coherent desktop Chrome identity. The
    // manual-login browser genuinely IS desktop Chrome on Windows, so this is
    // the most believable possible identity. We keep the profile's per-session
    // distinct bits (canvas/audio noise seeds, timezone, locale) so multiple
    // Google logins from different profiles aren't device-linkable.
    let extDir: string | undefined;
    let desktopUA: string | undefined;
    try {
      const body = req.body ?? {};
      let fingerprint = body.fingerprint as Record<string, unknown> | undefined;
      if (!fingerprint) {
        const fpPath = path.resolve(profilesDir, profileId, 'fingerprint.json');
        if (fs.existsSync(fpPath)) {
          try { fingerprint = JSON.parse(fs.readFileSync(fpPath, 'utf8')); } catch { /* malformed cache */ }
        }
      } else {
        try {
          fs.writeFileSync(
            path.resolve(profilesDir, profileId, 'fingerprint.json'),
            JSON.stringify(fingerprint, null, 2),
          );
        } catch { /* non-fatal */ }
      }
      const sc = await import('./browser/stealthChromium');
      const { buildStealthExtension } = await import('./browser/stealthExtension');
      // Coerce ANY profile (iOS/Android/desktop) → coherent desktop Chrome.
      const desktopFp = sc.coerceToDesktopFingerprint(fingerprint as never);
      desktopUA = desktopFp.userAgent;
      const initScript = sc.buildInitScriptForFingerprint(desktopFp);
      // NO ClientHints strip here — a desktop Chrome SHOULD send Sec-CH-UA, and
      // it will correctly say "Chrome <major> on Windows", matching the UA.
      extDir = buildStealthExtension(initScript, {
        diagnosticTag: `manual-login:${profileId}:desktop-coerced`,
      });
      console.log(`[manual-login] Desktop-coerced stealth extension built at ${extDir} for ${profileId}`);
      console.log('[manual-login] Desktop fp:', {
        ua: desktopFp.userAgent.slice(0, 80),
        platform: desktopFp.platform,
        hardwareConcurrency: desktopFp.hardwareConcurrency,
        deviceMemory: desktopFp.deviceMemory,
        webglRenderer: desktopFp.webglRenderer,
        timezone: desktopFp.timezone,
        locale: desktopFp.locale,
      });
    } catch (err) {
      console.warn('[manual-login] Stealth extension build failed:', err);
    }

    // Kill any existing Chrome process that has this user-data-dir open. Without
    // this, Chrome attaches to the existing window (which still has the OLD
    // stealth extension loaded) and our new extension is never used. The user
    // sees deviceinfo report the OLD spoofs (or no spoofs at all) and rightfully
    // concludes "nothing changed".
    if (process.platform === 'win32') {
      try {
        const { execSync } = await import('node:child_process');
        // Match Chrome processes that were launched with the same user-data-dir.
        // PowerShell's -CommandLine match is reliable enough here; we don't kill
        // the OPERATOR'S real Chrome (different user-data-dir).
        const escaped = userDataDir.replace(/\\/g, '\\\\');
        execSync(
          `powershell.exe -NoProfile -Command "Get-WmiObject Win32_Process -Filter \\"Name='chrome.exe'\\" | Where-Object { $_.CommandLine -like '*${escaped}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`,
          { timeout: 5000, stdio: ['ignore', 'ignore', 'ignore'] }
        );
        // Give Chrome a moment to release the SingletonLock
        await new Promise((r) => setTimeout(r, 500));
      } catch { /* non-fatal */ }
    } else {
      try {
        const { execSync } = await import('node:child_process');
        execSync(
          `pkill -f "user-data-dir=${userDataDir.replace(/"/g, '\\"')}"`,
          { timeout: 5000, stdio: ['ignore', 'ignore', 'ignore'] }
        );
        await new Promise((r) => setTimeout(r, 500));
      } catch { /* non-fatal */ }
    }
    // Drop the SingletonLock left by the previous Chrome (P0-7 helper)
    try {
      const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
      for (const lf of lockFiles) {
        const p = path.join(userDataDir, lf);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    } catch { /* non-fatal */ }

    // Only the gaia-isolation features are disabled. We do NOT disable
    // ClientHints — a real desktop Chrome sends Sec-CH-UA, and ours will
    // correctly report "Chrome <major> on Windows" matching the UA below.
    const disableFeatures = [
      'SigninInterceptBubble',
      'ChromeSigninUserChoice',
      'GaiaInfoOnSigninIntercept',
      'UseDnsHttpsSvcb', // prevent IPv6/AAAA DNS leak around an IPv4 proxy
    ];

    // ── Proxy + network-leak args (THE P0 fix) ───────────────────────────────
    // manual-login previously spawned raw Chrome with NO proxy, so Google saw
    // the operator's real IP every time. Build the proxy URL (or Tor fallback)
    // and the same IPv6/QUIC/WebRTC/DNS hardening the automated path uses.
    const proxyArgs: string[] = ['--disable-ipv6', '--disable-quic'];
    let proxyServer: string | undefined;
    if (mlProxy?.host && mlProxy?.port) {
      // Chrome's --proxy-server accepts socks5:// (NOT socks5h — that causes
      // ERR_NO_SUPPORTED_PROXIES). Chrome resolves DNS remotely over SOCKS5
      // natively, so socks5:// is leak-free.
      const scheme = mlProxy.type === 'socks5' ? 'socks5' : (mlProxy.type ?? 'http');
      const auth = (mlProxy.username && mlProxy.password)
        ? `${encodeURIComponent(mlProxy.username)}:${encodeURIComponent(mlProxy.password)}@`
        : '';
      proxyServer = `${scheme}://${auth}${mlProxy.host}:${mlProxy.port}`;
    } else if (process.env['USE_TOR'] === 'true' && !mlAllowGeoLeak) {
      // Tor fallback — but ONLY when the operator did NOT opt into real-IP.
      // If allow_geo_leak is set, the user explicitly chose to use their real
      // IP for local testing, so we skip Tor entirely (no proxy = real IP).
      // Verify the SOCKS5 listener is reachable first; a dead Tor port gives
      // ERR_PROXY_CONNECTION_FAILED.
      const { isTorAvailable, getTorProxyConfig } = await import('./browser/tor');
      const torUp = await isTorAvailable().catch(() => false);
      if (!torUp) {
        return reply.code(412).send({
          code: 'TOR_NOT_RUNNING',
          error: 'USE_TOR=true but no Tor SOCKS5 listener is reachable at 127.0.0.1:9050. Start Tor (Tor Browser or tor.exe), assign a real proxy, or check "use my real IP for local testing". Launch refused to avoid exposing your real IP.',
        });
      }
      // Per-profile Tor circuit isolation (distinct exit node per profile).
      proxyServer = getTorProxyConfig(profileId).server;
    }
    // When mlAllowGeoLeak is true and no proxy: proxyServer stays undefined →
    // Chrome launches with no --proxy-server → real IP (the explicit choice).
    if (proxyServer) {
      proxyArgs.push(`--proxy-server=${proxyServer}`);
      proxyArgs.push('--proxy-bypass-list=<-loopback>');
      proxyArgs.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    } else {
      proxyArgs.push('--force-webrtc-ip-handling-policy=default_public_interface_only');
    }

    const args = [
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--password-store=basic',
      '--disable-sync',
      `--disable-features=${disableFeatures.join(',')}`,
      ...proxyArgs,
      // Pin the network-layer UA to EXACTLY the desktop UA the init script
      // sets in JS, so navigator.userAgent === the request header (a mismatch
      // is itself a detection signal). This is a coherent desktop Chrome UA,
      // never an iOS UA — that's the whole point of the desktop coercion.
      ...(desktopUA ? [`--user-agent=${desktopUA}`] : []),
      // Stealth extension load (when built successfully)
      ...(extDir ? [`--load-extension=${extDir}`, `--disable-extensions-except=${extDir}`] : []),
      'https://accounts.google.com/',
    ];
    console.log(`[manual-login] Proxy: ${proxyServer ? proxyServer.replace(/\/\/[^@]*@/, '//***@') : 'NONE (refused unless Tor/override)'}`);

    try {
      const proc = child.spawn(chromePath, args, {
        detached: true,
        stdio: 'ignore',
      });
      proc.unref();
      return reply.send({
        success: true,
        message: 'Real Chrome launched. Sign in to your Google account, then close the window. Cookies persist in profile.',
        chrome_path: chromePath,
        user_data_dir: userDataDir,
        stealth_injected: !!extDir,
        pid: proc.pid,
      });
    } catch (err) {
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Instagram automated login (uses Playwright + stealth; not suitable for Google OAuth)
  server.post('/login/instagram', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = req.body as {
      profile_id: string;
      // expected_handle: the IG handle this profile is bound to. After login
      // we verify the active account matches; mismatch => stop, do not post.
      // Pass profile.handle from the orchestrator so cookie bleed from a
      // different account cannot silently log us into the wrong identity.
      expected_handle?: string;
      credentials: { email: string; password: string; totp_secret?: string };
    };
    if (!body?.profile_id || !body?.credentials?.email || !body?.credentials?.password) {
      return reply.code(400).send({ error: 'profile_id, credentials.email, and credentials.password required' });
    }
    try {
      let session = getSession(body.profile_id);
      if (!session) {
        return reply.code(404).send({ error: 'No active session for this profile — call /launch first' });
      }
      // Unseal the credentials envelope. When WORKER_TOKEN is set, the
      // orchestrator wrapped these in AES-GCM before transit; here we
      // decrypt and pass the cleartext only to the login routine. Without
      // WORKER_TOKEN (dev), `openSecret` is a passthrough.
      const credsRaw = openSecret<typeof body.credentials>(body.credentials);
      const personality = session.personality ?? samplePersonality(body.profile_id);
      const result = await instagramLogin(
        session.page,
        { ...credsRaw, expectedHandle: body.expected_handle },
        personality
      );
      session.lastUsedAt = new Date();
      return reply.send(result);
    } catch (err) {
      server.log.error({ err }, 'Instagram login failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // YouTube/Google login (use /manual-login/:profileId for Google accounts — CDP is detected)
  server.post('/login/youtube', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = req.body as {
      profile_id: string;
      credentials: { email: string; password: string; totp_secret?: string };
    };
    if (!body?.profile_id || !body?.credentials?.email || !body?.credentials?.password) {
      return reply.code(400).send({ error: 'profile_id, credentials.email, and credentials.password required' });
    }
    try {
      const session = getSession(body.profile_id);
      if (!session) {
        return reply.code(404).send({ error: 'No active session for this profile — call /launch first' });
      }
      const credsRaw = openSecret<typeof body.credentials>(body.credentials);
      const personality = session.personality ?? samplePersonality(body.profile_id);
      const result = await youtubeLogin(session.page, credsRaw, personality);
      session.lastUsedAt = new Date();
      return reply.send(result);
    } catch (err) {
      server.log.error({ err }, 'YouTube login failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // Fingerprint probe
  server.post('/probe/fingerprint', async (req: FastifyRequest, reply: FastifyReply) => {
    const parse = ProbeSchema.safeParse(req.body);
    if (!parse.success) {
      return reply.code(400).send({ error: `profile_id required` });
    }
    try {
      const result = await runFingerprintProbe(parse.data.profile_id, (parse.data.proxy as Proxy) ?? null);
      return reply.send(result);
    } catch (err) {
      server.log.error({ err }, 'Fingerprint probe failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // Shadowban probe
  server.post('/probe/shadowban', async (req: FastifyRequest, reply: FastifyReply) => {
    const parse = ProbeSchema.safeParse(req.body);
    if (!parse.success) {
      return reply.code(400).send({ error: `profile_id required` });
    }

    try {
      const result = await runShadowbanProbe(parse.data.profile_id);
      return reply.send(result);
    } catch (err) {
      server.log.error({ err }, 'Shadowban probe failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // Full probe suite (iphey + pixelscan + browserleaks + tls.peet.ws)
  server.post('/probe/full', async (req: FastifyRequest, reply: FastifyReply) => {
    const parse = ProbeSchema.safeParse(req.body);
    if (!parse.success) {
      return reply.code(400).send({ error: `profile_id required` });
    }

    try {
      const result = await runFullProbe(parse.data.profile_id, (parse.data.proxy as Proxy) ?? null);
      return reply.send(result);
    } catch (err) {
      server.log.error({ err }, 'Full probe suite failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // Stealth score — runs the full suite and returns a single 0-100 composite
  // score + per-dimension breakdown + grade. The measurement harness that makes
  // every stealth change provable.
  server.post('/probe/score', async (req: FastifyRequest, reply: FastifyReply) => {
    const parse = ProbeSchema.safeParse(req.body);
    if (!parse.success) {
      return reply.code(400).send({ error: `profile_id required` });
    }
    try {
      const { runStealthScore } = await import('./probes/stealthScore');
      const result = await runStealthScore(parse.data.profile_id, (parse.data.proxy as Proxy) ?? null);
      return reply.send(result);
    } catch (err) {
      server.log.error({ err }, 'Stealth score probe failed');
      return reply.code(500).send({ error: String(err) });
    }
  });

  // TLS/JA3 fingerprint probe — shows actual JA3/JA4/H2 fingerprints from tls.peet.ws
  // and compares them against Chrome 136 baseline values, producing a score + issue list.
  server.get('/probe/tls', async (_req, reply) => {
    let stealthSession: import('./browser/stealthChromium').StealthSession | null = null;
    try {
      const { launchStealthBrowser } = await import('./browser/stealthChromium');
      stealthSession = await launchStealthBrowser({ headless: true });
      const page = stealthSession.page;

      await page.goto('https://tls.peet.ws/api/all', {
        waitUntil: 'networkidle',
        timeout: 30_000,
      });

      const raw = await page.evaluate(() => document.body.innerText);
      let data: Record<string, unknown> = {};
      try { data = JSON.parse(raw); } catch { /* page not loaded */ }

      // Extract key values
      const ja3        = (data.tls as Record<string, unknown> | undefined)?.ja3         as string | null ?? null;
      const ja3s       = (data.tls as Record<string, unknown> | undefined)?.ja3_hash    as string | null ?? null;
      const ja4        = (data.tls as Record<string, unknown> | undefined)?.ja4         as string | null ?? null;
      const h2         = (data.http2 as Record<string, unknown> | undefined)?.akamai_fingerprint      as string | null ?? null;
      const h2Hash     = (data.http2 as Record<string, unknown> | undefined)?.akamai_fingerprint_hash as string | null ?? null;
      const tlsVersion = (data.tls as Record<string, unknown> | undefined)?.tls_version as string | null ?? null;
      const ciphers    = (data.tls as Record<string, unknown> | undefined)?.ciphers     ?? [];
      const extensions = (data.tls as Record<string, unknown> | undefined)?.extensions  ?? [];
      const curves     = (data.tls as Record<string, unknown> | undefined)?.elliptic_curves ?? [];

      // Chrome 136 baseline values (from real Chrome captures)
      const CHROME136_JA3S = 'cd08e31494f9531f560d64c695473da9';
      const CHROME136_H2   = '1:65536,2:0,4:6291456,6:262144|15663105|0|m,a,s,p';

      const issues: string[] = [];

      if (!ja3) issues.push('JA3: not captured — tls.peet.ws unreachable or page error');
      if (tlsVersion && tlsVersion !== 'TLS 1.3') issues.push(`TLS version: ${tlsVersion} (expected TLS 1.3)`);
      if (h2 && h2 !== CHROME136_H2) issues.push(`H2 fingerprint mismatch: got "${h2}", expected "${CHROME136_H2}"`);
      if (ja3s && ja3s === CHROME136_JA3S) issues.push('JA3 matches automation Chromium baseline — TLS flags may be leaking');

      // Check for Chrome-expected extensions in TLS
      const extNames = (extensions as Record<string, unknown>[]).map(
        (e) => (e['name'] ?? e['type'] ?? String(e)) as string
      );
      const hasGREASE    = extNames.some((n) => n.toLowerCase().includes('grease'));
      const hasECH       = extNames.some((n) => n.toLowerCase().includes('encrypted_client'));
      const hasEarlyData = extNames.some((n) =>
        n.toLowerCase().includes('early_data') || n.toLowerCase().includes('0-rtt')
      );

      return reply.send({
        ok: issues.length === 0,
        score: Math.max(0, 10 - issues.length * 2),
        ja3,
        ja3_hash: ja3s,
        ja4,
        h2_fingerprint: h2,
        h2_hash: h2Hash,
        tls_version: tlsVersion,
        cipher_count: Array.isArray(ciphers) ? ciphers.length : 0,
        extension_count: Array.isArray(extensions) ? extensions.length : 0,
        curve_count: Array.isArray(curves) ? curves.length : 0,
        has_grease: hasGREASE,
        has_ech: hasECH,
        has_early_data: hasEarlyData,
        used_real_chrome: stealthSession.usedRealChrome,
        issues,
        baseline_h2: CHROME136_H2,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      return reply.status(500).send({ error: msg });
    } finally {
      if (stealthSession) {
        try { await stealthSession.context.close(); } catch {}
      }
    }
  });

  return server;
}
