-- GhostStack Database Schema
-- Run via: npm run db:migrate

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ─── Profiles ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS profiles (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT         NOT NULL,
  platform        TEXT         NOT NULL CHECK (platform IN ('instagram','youtube')),
  handle          TEXT,
  proxy_id        UUID,
  status          TEXT         NOT NULL DEFAULT 'warming'
                               CHECK (status IN ('active','paused','banned','warming','quarantined')),
  warmup_phase    TEXT         NOT NULL DEFAULT 'day1'
                               CHECK (warmup_phase IN ('day1','day2_3','day4_7','day8_14','ready')),
  geo_country     TEXT         NOT NULL,
  geo_city        TEXT         NOT NULL,
  os_family       TEXT         NOT NULL,
  personality     JSONB        NOT NULL DEFAULT '{}',
  fingerprint     JSONB        NOT NULL DEFAULT '{}',
  persona_contract JSONB       NOT NULL DEFAULT '{}',  -- Trust Framework §5
  profile_dir     TEXT         NOT NULL,
  account_age_days INTEGER     NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  last_active_at  TIMESTAMPTZ,
  deleted_at      TIMESTAMPTZ
);

-- ─── Proxies ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS proxies (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  type                TEXT        NOT NULL CHECK (type IN ('http','https','socks5')),
  host                TEXT        NOT NULL,
  port                INTEGER     NOT NULL,
  username            TEXT,
  password            TEXT,
  geo_country         TEXT        NOT NULL,
  geo_city            TEXT        NOT NULL,
  carrier             TEXT,
  trust_tier          TEXT        NOT NULL
                                  CHECK (trust_tier IN ('mobile_carrier','residential','datacenter')),
  health_score        INTEGER     NOT NULL DEFAULT 100,
  status              TEXT        NOT NULL DEFAULT 'active'
                                  CHECK (status IN ('active','disabled','checking','failed')),
  assigned_profile_id UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  latency_ms          INTEGER,
  last_checked_at     TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_profiles_proxy') THEN
    ALTER TABLE profiles ADD CONSTRAINT fk_profiles_proxy
      FOREIGN KEY (proxy_id) REFERENCES proxies(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ─── Credentials (encrypted at rest via pgcrypto) ────────────────────────────
CREATE TABLE IF NOT EXISTS profile_credentials (
  profile_id     UUID        PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  encrypted_data BYTEA       NOT NULL,
  -- Per-row Argon2id salt. Without this, every profile's credentials encrypt
  -- under the same key — one MASTER_PASSWORD leak compromises every account.
  -- NULL on legacy rows; new rows always get 16 random bytes.
  salt           BYTEA,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE profile_credentials ADD COLUMN IF NOT EXISTS salt BYTEA;

-- ─── Scheduled Posts ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS scheduled_posts (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id     UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  platform       TEXT        NOT NULL,
  post_type      TEXT        NOT NULL CHECK (post_type IN ('feed','reel','story','short','video')),
  status         TEXT        NOT NULL DEFAULT 'scheduled'
                             CHECK (status IN ('draft','scheduled','queued','posting','posted','failed','blocked')),
  scheduled_at   TIMESTAMPTZ NOT NULL,
  posted_at      TIMESTAMPTZ,
  media_paths    TEXT[]      NOT NULL DEFAULT '{}',
  caption        TEXT,
  hashtags       TEXT[]      DEFAULT '{}',
  title          TEXT,
  description    TEXT,
  tags           TEXT[]      DEFAULT '{}',
  perceptual_hash TEXT,
  failure_reason  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Health Metrics ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS health_metrics (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id          UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  timestamp           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reach_score         NUMERIC,
  engagement_rate     NUMERIC,
  hashtag_visible     BOOLEAN,
  captcha_count_7d    INTEGER     NOT NULL DEFAULT 0,
  checkpoint_count_7d INTEGER     NOT NULL DEFAULT 0,
  status              TEXT        NOT NULL DEFAULT 'unknown'
                                  CHECK (status IN ('healthy','watch','shadowbanned','unknown')),
  notes               TEXT
);

-- ─── Probe Results ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS probe_results (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id  UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  probe_type  TEXT        NOT NULL,
  passed      BOOLEAN     NOT NULL,
  details     JSONB       NOT NULL DEFAULT '{}',
  timestamp   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Stealth Scores (measurement harness) ────────────────────────────────────
-- Per-run 0-100 composite stealth score + per-dimension breakdown. Lets the
-- dashboard chart a profile's stealth over time and prove every change helped.
CREATE TABLE IF NOT EXISTS probe_scores (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id  UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  score       INTEGER     NOT NULL,
  grade       TEXT        NOT NULL,
  breakdown   JSONB       NOT NULL DEFAULT '{}',
  signals     JSONB       NOT NULL DEFAULT '[]',
  probed_via  TEXT        NOT NULL DEFAULT 'incognito',
  scored_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_probe_scores_profile ON probe_scores(profile_id);
CREATE INDEX IF NOT EXISTS idx_probe_scores_time    ON probe_scores(scored_at DESC);

-- ─── Job Events (audit log) ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS job_events (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      TEXT        NOT NULL,
  job_type    TEXT        NOT NULL,
  profile_id  UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  status      TEXT        NOT NULL,
  message     TEXT,
  data        JSONB       DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Migration: add persona_contract column if missing (for existing installs)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'profiles' AND column_name = 'persona_contract'
  ) THEN
    ALTER TABLE profiles ADD COLUMN persona_contract JSONB NOT NULL DEFAULT '{}';
  END IF;
END $$;

-- Migration: add lifecycle_phase + phase_entered_at columns (Trust Framework §4)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'profiles' AND column_name = 'lifecycle_phase'
  ) THEN
    ALTER TABLE profiles ADD COLUMN lifecycle_phase TEXT NOT NULL DEFAULT 'seed'
      CHECK (lifecycle_phase IN ('seed','born','warming','establishing','active','mature','steward'));
    ALTER TABLE profiles ADD COLUMN phase_entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  END IF;
END $$;

-- Incidents (Trust Framework §7) — every platform pushback signal is recorded here
CREATE TABLE IF NOT EXISTS incidents (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id      UUID         NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  signal          TEXT         NOT NULL,  -- captcha, challenge, post_removed, shadowban, reach_drop, bot_wall, suspended
  severity        TEXT         NOT NULL CHECK (severity IN ('low','medium','high','critical','terminal')),
  detail          TEXT,
  response_taken  TEXT         NOT NULL,  -- describe what the playbook did
  detected_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  resolved_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_incidents_profile ON incidents(profile_id, detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_signal ON incidents(signal, detected_at DESC);

-- Profile pauses (timed quarantine — playbook output)
CREATE TABLE IF NOT EXISTS profile_pauses (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id      UUID         NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  paused_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ  NOT NULL,
  reason          TEXT         NOT NULL,
  released_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pauses_profile_active
  ON profile_pauses(profile_id, expires_at)
  WHERE released_at IS NULL;

-- Trust Framework §10.2 — immutable audit log of all state-changing actions.
-- Records WHO did WHAT to WHICH resource WHY, with the resulting platform response.
-- Append-only: there is no UPDATE/DELETE path in code.
CREATE TABLE IF NOT EXISTS audit_log (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  actor           TEXT         NOT NULL DEFAULT 'system',  -- operator id or 'system' for cron/auto actions
  action          TEXT         NOT NULL,   -- create_profile, schedule_post, demote, pause, ethical_block, etc.
  resource_type   TEXT         NOT NULL,   -- profile, post, proxy, etc.
  resource_id     TEXT         NOT NULL,
  reason          TEXT,                    -- free-text "why" for non-routine actions
  before_state    JSONB,
  after_state     JSONB,
  result          TEXT         NOT NULL DEFAULT 'success', -- success | failed | blocked
  triggered_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_resource ON audit_log(resource_type, resource_id, triggered_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action, triggered_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(triggered_at DESC);

-- Phase transitions audit log
CREATE TABLE IF NOT EXISTS phase_transitions (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id      UUID         NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  from_phase      TEXT         NOT NULL,
  to_phase        TEXT         NOT NULL,
  direction       TEXT         NOT NULL CHECK (direction IN ('promote','demote')),
  reason          TEXT         NOT NULL,
  trust_score     NUMERIC,
  triggered_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_phase_transitions_profile ON phase_transitions(profile_id, triggered_at DESC);

-- ─── Trust Scores (daily snapshot per profile) ───────────────────────────────
-- Implements GhostStack Trust Framework §3. Each row is one daily snapshot;
-- the latest row gates what a profile is allowed to do today.
CREATE TABLE IF NOT EXISTS trust_scores (
  id                       UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id               UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  score                    NUMERIC     NOT NULL,           -- 0–100
  band                     TEXT        NOT NULL
                                       CHECK (band IN ('critical','probation','restricted','standard','trusted')),
  -- Component breakdown (each is the contribution to the final score)
  comp_account_age         NUMERIC     NOT NULL DEFAULT 0,
  comp_clean_streak        NUMERIC     NOT NULL DEFAULT 0,
  comp_engagement          NUMERIC     NOT NULL DEFAULT 0,
  comp_probe_pass          NUMERIC     NOT NULL DEFAULT 0,
  comp_originality         NUMERIC     NOT NULL DEFAULT 0,
  comp_graph_diversity     NUMERIC     NOT NULL DEFAULT 0,
  penalty_captcha          NUMERIC     NOT NULL DEFAULT 0,
  penalty_challenge        NUMERIC     NOT NULL DEFAULT 0,
  penalty_shadowban        NUMERIC     NOT NULL DEFAULT 0,
  penalty_policy           NUMERIC     NOT NULL DEFAULT 0,
  consecutive_clean_days   INTEGER     NOT NULL DEFAULT 0,
  computed_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trust_scores_profile_time
  ON trust_scores(profile_id, computed_at DESC);

-- ─── Indexes ─────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_profiles_platform    ON profiles(platform);
CREATE INDEX IF NOT EXISTS idx_profiles_status      ON profiles(status);
CREATE INDEX IF NOT EXISTS idx_profiles_proxy       ON profiles(proxy_id);
CREATE INDEX IF NOT EXISTS idx_profiles_deleted     ON profiles(deleted_at) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_proxies_status       ON proxies(status);
CREATE INDEX IF NOT EXISTS idx_proxies_assigned     ON proxies(assigned_profile_id);
-- Enforce: a proxy can be assigned to at most ONE profile at a time. Without
-- this, a race in assignProxyToProfile could leave two profiles pointing at
-- the same IP simultaneously — the single biggest fingerprint-correlation
-- failure mode. Partial index allows multiple NULLs (unassigned proxies).
CREATE UNIQUE INDEX IF NOT EXISTS uq_proxies_assigned_profile
  ON proxies(assigned_profile_id) WHERE assigned_profile_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_posts_profile        ON scheduled_posts(profile_id);
CREATE INDEX IF NOT EXISTS idx_posts_status         ON scheduled_posts(status);
CREATE INDEX IF NOT EXISTS idx_posts_scheduled_at   ON scheduled_posts(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_posts_hash           ON scheduled_posts(perceptual_hash) WHERE perceptual_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_health_profile       ON health_metrics(profile_id);
CREATE INDEX IF NOT EXISTS idx_health_timestamp     ON health_metrics(timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_probe_profile        ON probe_results(profile_id);
CREATE INDEX IF NOT EXISTS idx_probe_timestamp      ON probe_results(timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_job_events_profile   ON job_events(profile_id);
CREATE INDEX IF NOT EXISTS idx_job_events_created   ON job_events(created_at DESC);
