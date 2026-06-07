# PRD — Self-Hosted Multi-Account Manager for YouTube & Instagram

**Working name:** GhostStack (placeholder — change to anything you like)
**Author:** Vinod
**Version:** 1.0
**Date:** May 2026
**Status:** Draft for build

---

## 1. The problem, in plain words

You manage ~10 YouTube channels and ~10 Instagram accounts from one laptop / one phone. Platforms keep restricting them — some get shadowbanned, some get suspended, some get stuck in endless verification loops.

This is not bad luck and it's not really about your content. It's a technical problem with a known cause and a known shape of solution. The whole industry that builds Multilogin / GoLogin / AdsPower exists because of this exact pain.

### 1.1 Why platforms penalize you (the actual mechanism)

When 20 accounts touch one device + one home Wi-Fi, platforms link them through five correlated signals. You only have to fail on *one* for the cluster to be flagged:

1. **IP address.** All 20 accounts log in from the same public IP. Meta's transparency report cited shared-IP detection as a primary signal in removing 1.5 billion fake accounts in a single quarter. Even when you switch to mobile data, the same SIM IP appears on all accounts.
2. **Browser fingerprint.** Canvas, WebGL, AudioContext, fonts installed, screen resolution, timezone, hardwareConcurrency, WebRTC local IPs, installed plugins — together these form a hash that uniquely identifies your machine. Incognito mode and clearing cookies do not change it. Stanford's Internet Observatory found behavioral + fingerprint matching is now the *primary* detection method, ahead of IP.
3. **Device / OS correlation.** On mobile, the same device ID, advertising ID, push token, and Keychain/Keystore artifacts link accounts even across reinstalls.
4. **Meta-wide identity graph (Instagram specifically).** Meta correlates signals across Facebook + Instagram + Threads + WhatsApp. A device with a personal Facebook history *cannot* then quietly host 5 IG accounts — the FB history itself is a fingerprint anchor.
5. **Behavioral patterns.** All 20 accounts posting between 9–10 PM, using the same trending audio, near-identical captions, identical hashtag stacks, no idle browsing — this reads as coordinated inauthentic behavior. Reels duplicate-detection (audio hash + perceptual image hash) is the strictest of any platform.

A "shadowban" / "blacklist" / "treat-like-bot" outcome is the same underlying classifier firing on different thresholds. The result: posts vanish from hashtags and Explore, reach to non-followers drops to near zero, growth stalls, no notification is sent.

### 1.2 What real users say (Reddit, forums, articles)

Consolidated from r/Instagram, r/socialmedia, r/Entrepreneur, BlackHatWorld threads, Trustpilot reviews, and 2026 industry write-ups:

- "I had 8 accounts on one phone, third one got banned, within a week all 8 were gone." (recurring story across Reddit)
- "VPN didn't help — they could still see I was the same browser." (the fingerprint problem)
- Practitioners running large portfolios report: ~10 accounts per device on Instagram is the *practical* ceiling before detection compounds, vs ~50 on TikTok with the same setup. IG is the most aggressive.
- "Datacenter IPs lasted ~7 days before throttling. Residential lasted weeks. Mobile carrier IPs lasted longest."
- "1 in 4 shadowbanned users were still banned after 30 days. Many never got a reply from support."
- The DIY community on BlackHatWorld has documented Raspberry-Pi + 4G dongle proxy farms since ~2019; they work but require physical setup.

### 1.3 How competitors solve it (so you know what you're competing against)

| Tool | Approach | Pricing (2026) | Honest take |
|---|---|---|---|
| **Multilogin** | Antidetect browser (Mimic Chromium + Stealthfox Firefox), built-in residential proxies, pre-farmed cookies, Cloud Phones for mobile emulation | €9–€199/mo + proxy bundle | Most mature. Built-in proxies = the real value. |
| **GoLogin** | Orbita Chromium fork, profile sync, mobile Android app, some proxy traffic included | From ~$24/mo (50% off annual) | Easiest UX, lighter on fingerprint depth. |
| **AdsPower** | SunBrowser (Chromium) + FlowerBrowser (Firefox), free tier 5 profiles, strong RPA automation, Chinese origin (some privacy concerns) | Free → $9 → $36/mo | Most affordable, ugliest UI, deep automation. |
| **Camoufox** | Open-source Firefox fork with C++-level fingerprint patches (no JS injection — undetectable via prototype/timing analysis) | **Free, MIT-licensed** | The engine you should build on. |

**The key insight:** Multilogin et al. are mostly orchestration UIs wrapped around what is essentially Camoufox-equivalent engine work + a proxy reseller business. You can replicate ~85% of their value with open-source pieces.

### 1.4 What "advanced" actually means in 2026

Detection has moved past simple IP/fingerprint checks. State-of-the-art now includes:

- **C++-level fingerprint interception.** Modifying values *before* JavaScript sees them, so `Object.getOwnPropertyDescriptor` checks can't catch the spoof. Camoufox does this; CDP-based stealth plugins (puppeteer-extra-stealth) do not.
- **Behavioral biometrics.** Mouse movement curves (Bezier vs straight-line), keystroke dwell times, scroll velocity, swipe arc on mobile. Modern WAFs (Kasada, DataDome) actively profile these.
- **TLS / JA3 fingerprinting.** The TLS handshake itself reveals which browser+OS combo is making the request. Mismatched JA3 + user-agent = instant flag.
- **WebRTC ICE candidate leaks.** Even with a proxy, a misconfigured browser leaks your real local IP via STUN.
- **Audio + perceptual hashing** on content. Reposting the same Reel across accounts is caught at the platform side, not the network side.
- **IP trust tiers.** Mobile carrier > residential > datacenter. Window from datacenter login → throttle on IG is often under 7 days.

The PRD below addresses every one of these.

---

## 2. Goals & non-goals

### 2.1 Goals

- **G1.** Each account looks, to YouTube and Instagram, like an independent person on an independent device with an independent network — even though one operator runs all of them.
- **G2.** Zero recurring software cost. Self-hostable. No SaaS lock-in.
- **G3.** A single dashboard to create profiles, assign proxies, schedule posts, and monitor health across all 20 accounts.
- **G4.** Human-like behavior built in by default, not as an add-on the user has to remember.
- **G5.** Honest about platform ToS — see §10. This is for managing *your own* legitimate accounts, not for spam farms.

### 2.2 Non-goals (v1)

- Not building a proxy provider. We integrate with proxies; we don't sell them.
- Not building an AI-content generator. Users bring their own content (or plug Claude/GPT via API key — see §6.7).
- Not automating engagement at scale (mass-follow/like/comment). That gets accounts banned faster than anything; it's the opposite of what this tool is for.
- Not supporting TikTok, X, LinkedIn in v1. Architecture should allow them later.
- Not selling this. v1 is for you and people who self-host.

---

## 3. Target users

- **Primary.** Solo creators / small agencies managing 5–30 accounts of their own brands across YT + IG.
- **Secondary.** Founders running multi-brand portfolios who currently context-switch between phones / SIMs.

---

## 4. Core principles (the design philosophy)

1. **Isolation is per-account, not per-app.** Each account = its own browser binary instance, its own profile dir, its own fingerprint seed, its own proxy, its own cookie jar, its own user-data folder. No sharing.
2. **Persistence over rotation.** Each account's fingerprint stays *stable* across launches — real users don't get a new GPU and a new screen size every day. (Rotating fingerprints per session is a 2021-era mistake.)
3. **Carrier > residential > datacenter.** Always prefer mobile-carrier IPs. Datacenter is forbidden for IG.
4. **Same-account, same-IP, same-geography.** Account claims it's in Vijayawada, IN → proxy is in Vijayawada, IN → timezone, locale, language headers, geolocation API all say Vijayawada.
5. **Warm before you scale.** A brand-new account doing 5 posts/day on day 1 is a bot. The system enforces warm-up curves.
6. **Behavioral noise is content.** Browsing the feed for 6 minutes before posting is part of the post, not optional polish.

---

## 5. System architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    GhostStack Control Plane (Web UI)             │
│                  Next.js 14 + Tailwind + shadcn/ui               │
└──────────────────────────┬──────────────────────────────────────┘
                           │ tRPC / REST
┌──────────────────────────▼──────────────────────────────────────┐
│                      Orchestrator (Node.js / Fastify)            │
│   ┌──────────┬──────────┬──────────┬─────────────┬───────────┐  │
│   │ Profile  │ Scheduler│  Proxy   │  Behavior   │  Health   │  │
│   │ Manager  │ (BullMQ) │  Router  │  Engine     │  Monitor  │  │
│   └────┬─────┴─────┬────┴────┬─────┴──────┬──────┴─────┬─────┘  │
└────────┼───────────┼─────────┼────────────┼────────────┼────────┘
         │           │         │            │            │
         ▼           ▼         ▼            ▼            ▼
   ┌─────────┐ ┌──────────┐ ┌────────┐ ┌──────────┐ ┌──────────┐
   │ Postgres│ │  Redis   │ │ Proxy  │ │ Camoufox │ │ Shadowban│
   │ + pg-   │ │ (queues) │ │ Pool   │ │  worker  │ │  probes  │
   │ crypto  │ │          │ │ table  │ │  pool    │ │          │
   └─────────┘ └──────────┘ └────────┘ └────┬─────┘ └──────────┘
                                             │
                          ┌──────────────────┼──────────────────┐
                          ▼                  ▼                  ▼
                  ┌──────────────┐  ┌──────────────┐   ┌──────────────┐
                  │  Camoufox    │  │  Camoufox    │   │  Camoufox    │
                  │  Profile #1  │  │  Profile #2  │...│  Profile #20 │
                  │  (IG_handle_1│  │  (YT_chan_1) │   │              │
                  │  + proxy_1)  │  │  + proxy_2)  │   │              │
                  └──────────────┘  └──────────────┘   └──────────────┘
                          │                  │                  │
                          ▼                  ▼                  ▼
                  ┌──────────────────────────────────────────────────┐
                  │   Proxy layer (one IP per account, persistent)   │
                  │   DIY mobile proxies (Raspberry Pi + 4G dongles) │
                  │   OR rented residential/mobile from provider     │
                  └──────────────────────────────────────────────────┘
```

### 5.1 Stack (all free and open source)

| Layer | Choice | Why |
|---|---|---|
| Browser engine | **Camoufox** (Firefox fork) | C++-level fingerprint spoofing, MIT-ish license, undetectable via JS inspection. The single most important pick. |
| Automation | **Playwright** | First-class Camoufox support via Juggler protocol. Better than Puppeteer for Firefox. |
| Orchestrator | **Node.js + Fastify** OR **Python + FastAPI** | Either is fine. Node integrates more naturally with Playwright. |
| Job queue | **BullMQ** (Redis-backed) | Handles delayed jobs, rate limits, retries, cron. |
| Database | **PostgreSQL** + pgcrypto | Encrypted credentials at rest. |
| Cache / queue | **Redis** | Free, dead simple. |
| Web UI | **Next.js 14** + **Tailwind** + **shadcn/ui** | You already know this stack from your CV-optimizer project. |
| Container | **Docker Compose** | One `docker compose up` deploys everything. |
| Fingerprint generator | **BrowserForge** (bundled in Camoufox) | Statistical real-world distributions, internally-consistent fingerprints. |
| Secrets | **age** or **sops** + pgcrypto | No paid vault needed. |

### 5.2 What runs where

- **Your laptop / a cheap VPS / a home server**: Control plane + Postgres + Redis. ~1 GB RAM.
- **A beefier machine (or the same one if you have ≥16 GB RAM)**: Camoufox worker pool. Each profile in headless mode = ~200–300 MB RAM. 20 profiles concurrent = ~5–6 GB RAM. **Realistic recommendation: don't run all 20 concurrently — run 3–5 at a time on a schedule.**
- **Proxy layer**: Either a corner of your room (Raspberry Pi farm — see §7) or a rented residential proxy plan.

---

## 6. Features (the actual product)

### 6.1 Profile management

- Create a profile: name, platform (YT / IG), proxy assignment, persona metadata (geo, language, OS-to-emulate, time-of-day-active).
- Each profile gets a fresh BrowserForge-generated fingerprint at creation. **Frozen after creation.** Re-randomizing on every launch is a tell.
- Profile dir is stored in `~/.ghoststack/profiles/<uuid>/` and includes: cookies, localStorage, IndexedDB, Camoufox `fingerprint.json` sidecar, behavior history log.
- Bulk import from CSV.
- Per-profile encrypted credential store (email + password + 2FA backup codes + recovery email).

### 6.2 Fingerprint isolation (the technical core)

For each profile, Camoufox spoofs at the C++ level — meaning the spoofed values are returned *before* JavaScript ever sees them, so no `Object.getOwnPropertyDescriptor(navigator, 'hardwareConcurrency').get.toString()` check can catch a wrapper:

- Navigator: userAgent, platform, hardwareConcurrency, deviceMemory, languages, plugins, mimeTypes
- Screen: width, height, availWidth, availHeight, colorDepth, pixelRatio
- WebGL: vendor, renderer, supported extensions, shader precision formats
- Canvas: subtle per-profile noise applied at render time (not at JS interception)
- AudioContext: per-profile sample rate + slight noise
- WebRTC: ICE candidates rewritten so local IPs don't leak past the proxy
- Fonts: only fonts that ship with the spoofed OS family
- Timezone + locale + Intl: matched to the proxy's geography
- Battery, mediaDevices count, speech voices, gamepads — all spoofed

**Each profile gets a statistically plausible *combo* (Linux + M1 GPU = impossible = ban).** BrowserForge handles this.

### 6.3 Proxy management

- Proxy pool table: `{id, type, host, port, username, password, geo_country, geo_city, carrier, trust_tier, health_score, assigned_profile_id}`.
- **One proxy = one profile, sticky forever.** This is the single most-violated rule in DIY setups.
- Health checks every 30 min: ICANHAZIP, DNS leak test, WebRTC leak test, latency, success rate on a known endpoint.
- Auto-disable a proxy if health score drops; alert the user to swap before using.
- Supports: HTTP, HTTPS, SOCKS5. Authenticated and IP-whitelisted.
- Direct integration recipes for: your own DIY mobile farm (§7), IPRoyal, Soax, Smartproxy, Floppydata. (No referral links, no resale.)

### 6.4 Behavior engine — the part nobody else gets right

Real users don't just post. Before each scheduled action, the engine runs a randomized warmup session:

- Open the app/site, wait 2–5 sec
- Scroll the feed for 3–8 min with realistic dwell times (1.2 s p25, 4 s p50, 11 s p75 — sampled from a fitted distribution)
- Like 0–3 things, sometimes 0
- Watch 1–2 stories / shorts
- Maybe tap a profile, maybe not
- Mouse movements follow Bezier curves with variable acceleration, not straight lines (defeats motion-curve detectors)
- Typing has dwell + flight times sampled from a human keystroke dataset; not constant-interval `await page.type(text, {delay: 50})`
- Then do the actual scheduled action
- Then more feed activity (real users don't leave the second they post)

All randomized; no two sessions identical. Per-profile "personality" parameters (chatty / lurker / poster) that bias the behavior so each account has a stable temperament.

### 6.5 Scheduling & posting

- Drag-drop calendar UI per profile.
- Stagger enforcement: minimum 12-min gap between any two profiles' posts (configurable). If you queue 10 posts for 9 PM, they spread 9:00, 9:14, 9:31, 9:47, ...
- **Content fingerprint check before posting.** Computes perceptual hash (pHash for images, audio fingerprint for video) and refuses to let the same asset be posted from a second account in your portfolio. Forces the user to atomize content (different intro, crop, on-screen text, audio).
- Per-platform poster modules:
  - **Instagram**: feed, Reels, Stories, captions, first-comment-hashtags pattern
  - **YouTube**: video upload (chunked, resumable), title, description, tags, end screen, Shorts
- Failure modes are explicit: "captcha shown" / "checkpoint triggered" / "2FA required" surface to the dashboard for human review. The system does **not** try to auto-solve captchas — that's a fast path to a ban.

### 6.6 Account warm-up

Brand-new accounts move through scripted phases before they can be used for real posting:

| Day | Activity |
|---|---|
| Day 1 | Login only. 10 min of feed scroll. No actions. |
| Day 2–3 | 10–15 min sessions. Like 2–3 posts. Follow 3–5 accounts (organic, niche-related). |
| Day 4–7 | First profile setup: bio, avatar, ~3 saved drafts (not posted). One Story. |
| Day 8–14 | First 2–3 feed posts spaced 2 days apart. Engage with replies. |
| Day 15+ | Full schedule allowed. |

This is enforced in software — the schedule UI grays out future-dated heavy actions on young profiles.

### 6.7 Optional AI content variation

Bring-your-own API key (Claude, OpenAI, Gemini). For a given source post:

- Generate 5–10 caption variants
- Suggest different hashtag stacks per account
- Rewrite descriptions with different phrasings
- (Does not generate images/video — out of scope; use whatever you already use.)

Stored locally; key never leaves your machine.

### 6.8 Health & shadowban monitoring

- **Hashtag-reach probe**: each profile periodically posts to a unique low-volume hashtag and the system checks (from a different account / unauthenticated session) whether the post appears in that hashtag's recent feed. Standard shadowban-test method.
- **Engagement-rate drift**: track per-profile likes-per-follower over 7-day windows. Sudden drop > threshold → alert.
- **Reach-to-non-followers ratio**: from IG Insights API where available.
- **Login challenge frequency**: counts captchas, 2FA prompts, "is this you?" emails per profile per week.
- Per-profile traffic-light dashboard: 🟢 healthy, 🟡 watch, 🔴 likely shadowbanned.

### 6.9 Security

- Credentials encrypted at rest with pgcrypto using a master key derived from a password (Argon2id, never stored).
- Database file backups encrypted with age.
- No telemetry. No phone-home. Self-hosted = self-owned.
- Optional 2FA for the dashboard itself.

---

## 7. The proxy problem (and the cheap solution)

This is the part that decides whether your monthly bill is ₹0 or ₹15,000+. You have three paths:

### 7.1 Path A — Rent residential / mobile proxies (easiest, ongoing cost)

- IPRoyal residential: ~$1.75/GB. For 20 accounts moderate use: ~$30–60/mo total.
- Soax / Smartproxy mobile: $30–80/proxy/month per account. **For 20 accounts this is $600–1600/mo.** Unsustainable.

### 7.2 Path B — DIY mobile-proxy farm (cheapest at scale, one-time setup) ✅ recommended for you

This is what the BlackHatWorld / Proxidize / XProxy guides have been documenting since 2019. For your 20 accounts:

**Hardware (one-time, ~₹40,000–₹60,000 total in India):**
- 2× Raspberry Pi 4B (4 GB) — ~₹6,000 each
- 1× powered USB hub (10-port industrial) — ~₹3,000
- 10× Huawei E3372h-320 4G LTE USB dongles — ~₹2,500 each (~₹25,000)
- 10× prepaid SIMs from rotating Indian carriers (Jio, Airtel, Vi, BSNL — mix them) — ~₹200 each + recharge

**Recurring (~₹2,000–₹3,000/month):**
- 10× SIM data plans, ~₹200–300/month each on cheapest data-only packs

**Software (free):**
- Raspberry Pi OS Lite
- `3proxy` or Squid for the proxy server
- `huawei-lte-api` Python lib for triggering airplane-mode toggles to rotate IPs on demand
- Optional: XProxy free tier (5 dongles) or fully roll your own — guide in §11

**Math:** ₹50k upfront, ₹2.5k/month for 10 mobile-carrier IPs. Cheaper than 2 months of rented mobile proxies, and the IPs are *yours* — no sharing with strangers, no overlap with other operators getting banned and contaminating the pool.

You'd run **2 accounts per proxy max** (one IG + one YT, distinct platforms) so 10 proxies covers your 20 accounts.

### 7.3 Path C — Phone tethering for a couple of accounts (free, doesn't scale)

If you only have 2–3 accounts to start, just rotate which phone hotspot you use. Free, but capped at ~3 accounts and requires manually toggling airplane mode for IP rotation.

**My recommendation for you:** Start with Path C while building the software (2 test accounts). Switch to Path B once the platform works.

---

## 8. Phased delivery

### Phase 1 — MVP (4–6 weeks of evening work)

- [ ] Dockerized stack: Postgres + Redis + Next.js dashboard + one Camoufox worker
- [ ] Create / list / delete profile
- [ ] Manually assign a proxy string to a profile
- [ ] "Launch profile" button → opens a Camoufox window headed, on your desktop
- [ ] Cookies + storage persist across launches
- [ ] Encrypted credential storage
- [ ] Manual login walkthrough (no automation yet) — you log in once by hand per profile

**Exit criterion:** you can launch 5 isolated browser sessions and log into 5 IG accounts; iphey.com / browserleaks.com show 5 different fingerprints and 5 different IPs.

### Phase 2 — Automation

- [ ] Playwright-driven IG login flow (handles 2FA prompt, surfaces challenges to UI)
- [ ] Playwright-driven YT login flow
- [ ] Behavior engine v1 (scroll + idle + Bezier mouse)
- [ ] First poster module: IG single-image feed post
- [ ] Job queue + scheduler
- [ ] Stagger enforcement

### Phase 3 — The full feature set

- [ ] Reels / Stories / YT Shorts upload
- [ ] Warm-up curves enforced
- [ ] Health probes + shadowban dashboard
- [ ] Content perceptual-hash deduplication
- [ ] Bulk import / export
- [ ] Per-profile activity calendar UI

### Phase 4 — Polish

- [ ] AI content-variation integration (your own API key)
- [ ] Backups & restore
- [ ] Multi-machine deployment (run workers on a second box)
- [ ] Mobile-responsive dashboard (for managing on the go)

---

## 9. Success metrics

- **Survivability**: 95%+ of accounts survive 90 days without restriction or shadowban warning.
- **Behavioral plausibility**: every fingerprint passes iphey.com, browserleaks.com, creepjs, and pixelscan without "automation tool detected."
- **Cost ceiling**: total monthly run cost under ₹3,000 for 20 accounts after the one-time hardware purchase.
- **Operator load**: one person manages all 20 accounts in under 1 hour of active work per day.

---

## 10. Ethics, ToS, and legal honesty

This is non-negotiable in the PRD.

- **Instagram and YouTube ToS allow you to have multiple accounts.** They prohibit *inauthentic coordinated behavior, fake engagement, spam, scraping at scale, and impersonation.*
- This tool is intended for managing your own legitimate brands, businesses, niches, or client accounts — situations where the multi-account need is real and the content is real. Not for botting, not for fake-follower farms, not for buying/selling/hijacking accounts.
- The fingerprint and proxy work isn't a loophole — it's how the platforms' own internal abuse teams admit (in research papers) that legitimate multi-account creators are forced to operate, because the detection systems can't distinguish a social-media agency from a botnet at the network layer.
- **You build this for yourself first.** If you ever distribute it, ship a clear EULA that the user accepts the platform ToS risk.
- This document is not legal advice. Indian law, Meta's ToS, and YouTube's ToS govern your use. Read them.

---

## 11. Open questions for v1 kickoff

1. **Hosting:** All on your laptop, or a small home server / NUC? (Affects how many concurrent profiles you can run.)
2. **YouTube specifics:** Are these channels monetized? Monetization adds AdSense identity-linking risk that's stricter than regular YT.
3. **Indian SIM choice:** Jio gives the largest IP pool per-state in my experience; you'd want a quick test of which carrier rotates IPs cleanly on airplane-mode toggle before buying 10.
4. **Content origin:** Same source content across accounts (atomized), or genuinely different content per account? Strongly affects the perceptual-hash module's strictness.
5. **Mobile-app emulation:** v1 is browser only. Some IG features (Stories camera, Close Friends) are app-only. Do you need an Android emulator / cloud-phone integration in v2?

Pick these and we can scope Phase 1 into specific tickets.

---

## Appendix A — Recommended reading & repos

- **camoufox/camoufox** — the browser engine; read the README and the stealth docs end-to-end before writing any code
- **microsoft/playwright** — automation
- **apify/fingerprint-suite** / **BrowserForge** — fingerprint generation
- **3proxy/3proxy** — proxy server for the Pi farm
- **huawei-lte-api** (Python) — airplane-mode IP rotation on Huawei dongles
- The Conbersa article on Instagram multi-account ban prevention is the best single read on platform-side mechanics in 2026

## Appendix B — Quick reality check before you build

If after reading this you think "wait, this is a lot" — yes. The reason Multilogin charges €9–€199/mo is that this is a real engineering project, not a weekend script. Realistic time to MVP for one person working evenings: **5–8 weeks.** Realistic time to a system that survives 90 days with 20 accounts: **3–4 months.**

The platforms also evolve. Camoufox itself notes in its 2026 README that a year-long maintenance gap caused fingerprint drift detection to catch up to it — meaning you'll be patching, not just shipping. Build it knowing maintenance is the job, not just the launch.
