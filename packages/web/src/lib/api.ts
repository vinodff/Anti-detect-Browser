import type {
  Profile,
  CreateProfileInput,
  Proxy,
  CreateProxyInput,
  ScheduledPost,
  CreatePostInput,
  HealthMetric,
  ProbeResult,
} from '@ghoststack/shared';

export interface StealthScore {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  breakdown: { iphey: number; pixelscan: number; browserleaks: number; tls: number };
  signals: string[];
  probed_via: string;
  scored_at: string;
  error?: string;
}

const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';

async function request<T>(
  path: string,
  options?: RequestInit
): Promise<T> {
  const url = `${API_URL}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      ...options,
    });
  } catch (netErr) {
    const msg = netErr instanceof Error ? netErr.message : String(netErr);
    throw new Error(`Cannot reach server at ${url} — is the orchestrator running on port 3001? (${msg})`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    // Try to extract a human-readable message from JSON error bodies
    try {
      const json = JSON.parse(text) as { message?: string; error?: string | object };
      const msg = typeof json.message === 'string' ? json.message
        : typeof json.error === 'string' ? json.error
        : typeof json.error === 'object' ? JSON.stringify(json.error)
        : null;
      throw new Error(msg || text || `Request failed: ${res.status}`);
    } catch (e) {
      if (e instanceof SyntaxError) throw new Error(text || `Request failed: ${res.status}`);
      throw e;
    }
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export interface HealthOverview {
  total_profiles: number;
  active: number;
  paused: number;
  quarantined: number;
  banned: number;
  proxies_healthy: number;
  proxies_failed: number;
  posts_this_week: number;
  posts_per_day: { date: string; count: number }[];
  recent_jobs: RecentJob[];
}

export interface RecentJob {
  job_id: string;
  job_type: string;
  type?: string;
  profile_id: string;
  profile_name?: string;
  status: string;
  message?: string;
  timestamp: string;
}

// Quick reachability probe — used by the health banner. Hits the orchestrator's
// /ping endpoint (no /api prefix). Returns true if orchestrator is reachable.
export async function pingOrchestrator(): Promise<boolean> {
  const baseUrl = API_URL.replace(/\/api\/?$/, '');
  try {
    const res = await fetch(`${baseUrl}/ping`, { method: 'GET' });
    return res.ok;
  } catch {
    return false;
  }
}

export const api = {
  profiles: {
    list: (): Promise<Profile[]> =>
      request('/profiles'),
    get: (id: string): Promise<Profile> =>
      request(`/profiles/${id}`),
    create: (data: CreateProfileInput): Promise<Profile> =>
      request('/profiles', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<CreateProfileInput>): Promise<Profile> =>
      request(`/profiles/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    delete: (id: string): Promise<void> =>
      request(`/profiles/${id}`, { method: 'DELETE' }),
    launch: (id: string, engine?: 'firefox' | 'chrome', allowGeoLeak?: boolean): Promise<{ job_id: string }> =>
      request(`/profiles/${id}/launch${engine ? `?engine=${engine}` : ''}`, {
        method: 'POST',
        body: JSON.stringify(allowGeoLeak ? { allow_geo_leak: true } : {}),
      }),
    warmup: (id: string, durationMinutes?: number, allowGeoLeak?: boolean): Promise<{ success: boolean; profileId: string; phase?: string }> =>
      request(`/profiles/${id}/warmup`, {
        method: 'POST',
        body: JSON.stringify({ ...(durationMinutes ? { durationMinutes } : {}), ...(allowGeoLeak ? { allow_geo_leak: true } : {}) }),
      }),
    manualLogin: (id: string, allowGeoLeak?: boolean): Promise<{
      success: boolean;
      message: string;
      chrome_path: string;
      user_data_dir: string;
      pid: number;
    }> =>
      request(`/profiles/${id}/manual-login`, {
        method: 'POST',
        body: JSON.stringify(allowGeoLeak ? { allow_geo_leak: true } : {}),
      }),
    storeCredentials: (
      id: string,
      creds: {
        email: string;
        password: string;
        totp_secret?: string;
        recovery_email?: string;
      }
    ): Promise<void> =>
      request(`/profiles/${id}/credentials`, {
        method: 'POST',
        body: JSON.stringify(creds),
      }),
    getCredentials: (id: string): Promise<{ email: string; password_masked: string; has_totp: boolean; recovery_email?: string }> =>
      request(`/profiles/${id}/credentials`),
    importCsv: (csv: string): Promise<{ imported: number; failed: number; results: Array<{ name: string; id?: string; error?: string }> }> =>
      request('/profiles/import/csv', { method: 'POST', body: JSON.stringify({ csv }) }),
  },

  proxies: {
    list: (): Promise<Proxy[]> =>
      request('/proxies'),
    get: (id: string): Promise<Proxy> =>
      request(`/proxies/${id}`),
    create: (data: CreateProxyInput): Promise<Proxy> =>
      request('/proxies', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<CreateProxyInput>): Promise<Proxy> =>
      request(`/proxies/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    delete: (id: string): Promise<void> =>
      request(`/proxies/${id}`, { method: 'DELETE' }),
    assign: (proxyId: string, profileId: string): Promise<void> =>
      request(`/proxies/${proxyId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ profile_id: profileId }),
      }),
    check: (id: string): Promise<{ job_id: string }> =>
      request(`/proxies/${id}/check`, { method: 'POST', body: '{}' }),
  },

  posts: {
    listByProfile: (profileId: string): Promise<ScheduledPost[]> =>
      request(`/posts?profile_id=${profileId}`),
    listAll: (): Promise<ScheduledPost[]> =>
      request('/posts'),
    create: (data: CreatePostInput): Promise<ScheduledPost> =>
      request('/posts', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    delete: (id: string): Promise<void> =>
      request(`/posts/${id}`, { method: 'DELETE' }),
    reschedule: (id: string, scheduledAt: string): Promise<ScheduledPost> =>
      request(`/posts/${id}/reschedule`, { method: 'PATCH', body: JSON.stringify({ scheduled_at: scheduledAt }) }),
    atomizeCaption: (caption: string, count?: number): Promise<{ original: string; variants: string[]; model_used: string }> =>
      request('/posts/atomize-caption', {
        method: 'POST',
        body: JSON.stringify({ caption, count: count ?? 5 }),
      }),
  },

  health: {
    getProfile: (id: string): Promise<{ latest: HealthMetric | null; history: HealthMetric[] }> =>
      request(`/health/${id}`),
    overview: (): Promise<HealthOverview> =>
      request('/health/overview'),
    probe: (profileId: string): Promise<ProbeResult> =>
      request(`/health/${profileId}/probe`, { method: 'POST', body: '{}' }),
    fingerprintProbe: (profileId: string): Promise<{
      webrtc_leak: boolean;
      canvas_noise_detected: boolean;
      webdriver_detected: boolean;
      bot_signals: string[];
      creepjs_trust_score: number | null;
      error?: string;
    }> =>
      request(`/health/${profileId}/probe/fingerprint`, { method: 'POST', body: '{}' }),
    fullProbe: (profileId: string): Promise<{
      profile_id: string;
      probed_at: string;
      probed_via: 'session' | 'incognito';
      ua_used: string | null;
      iphey: { trust_score: number | null; automation_detected: boolean; status: string } | null;
      pixelscan: { consistent: boolean; status: string; signals: string[] } | null;
      browserleaks: { webrtc_leak: boolean; canvas_fingerprint_unique: boolean; webgl_vendor: string | null; font_count: number | null; issues: string[] } | null;
      tls: { ja3_hash: string | null; ja4_hash: string | null; tls_version: string | null; matched_browser: string | null } | null;
      overall_risk: 'low' | 'medium' | 'high' | 'critical';
      risk_signals: string[];
      error?: string;
    }> =>
      request(`/health/${profileId}/probe/full`, { method: 'POST', body: '{}' }),
    // Stealth score — run the measurement harness and persist the result.
    runScore: (profileId: string): Promise<StealthScore> =>
      request(`/health/${profileId}/score`, { method: 'POST', body: '{}' }),
    // Score history for the trend chart (newest first).
    scoreHistory: (profileId: string): Promise<{ scores: StealthScore[] }> =>
      request(`/health/${profileId}/scores`),
    // Latest score per profile (fleet view) keyed by profile_id.
    scoresOverview: (): Promise<{ scores: Record<string, { score: number; grade: string; scored_at: string }> }> =>
      request('/health/scores/overview'),
    // Baseline the whole fleet — kicks off a sequential background scoring run.
    scoreAll: (): Promise<{ started: number; skipped_no_proxy: number }> =>
      request('/health/scores/run-all', { method: 'POST', body: '{}' }),
    scoreAllStatus: (): Promise<{ running: boolean; total: number; done: number; failed: number; startedAt: string | null; currentProfile: string | null }> =>
      request('/health/scores/run-all/status'),
  },

  admin: {
    autopilot: (): Promise<{ enabled: boolean; warmups_last_24h: number }> =>
      request('/admin/autopilot'),
    graphAudit: (): Promise<{
      violations: Array<{ type: string; profile_a: string; profile_b: string; detail: string }>;
      risk_level: 'clean' | 'warning' | 'violation';
      checked_at: string;
    }> =>
      request('/admin/graph-audit'),
    shadowbanRisk: (profileId: string): Promise<{
      profile_id: string;
      risk_score: number;
      risk_level: 'low' | 'medium' | 'high' | 'critical';
      action: string;
      signals: Array<{ name: string; weight: number; value: string }>;
      classified_at: string;
    }> =>
      request(`/admin/shadowban-risk/${profileId}`),
    portfolioRisk: (): Promise<Array<{
      profile_id: string;
      risk_score: number;
      risk_level: 'low' | 'medium' | 'high' | 'critical';
      action: string;
      signals: Array<{ name: string; weight: number; value: string }>;
      classified_at: string;
    }>> =>
      request('/admin/portfolio-risk'),
    trustScore: (profileId: string, fresh?: boolean): Promise<{
      profile_id: string;
      score: number;
      band: 'critical' | 'probation' | 'restricted' | 'standard' | 'trusted';
      components: {
        account_age: number; clean_streak: number; engagement: number;
        probe_pass: number; originality: number; graph_diversity: number;
      };
      penalties: { captcha: number; challenge: number; shadowban: number; policy: number };
      consecutive_clean_days: number;
      computed_at: string;
      permissions: { can_post: boolean; max_posts_today: number; can_dm: boolean; can_follow: boolean; max_actions_today: number };
    }> =>
      request(`/admin/trust-score/${profileId}${fresh ? '?fresh=true' : ''}`),
    trustScoreHistory: (profileId: string, days?: number): Promise<Array<{ score: number; band: string; computed_at: string }>> =>
      request(`/admin/trust-score/${profileId}/history${days ? `?days=${days}` : ''}`),
    recomputeTrust: (): Promise<{ updated: number; durationMs: number }> =>
      request('/admin/trust-score/recompute', { method: 'POST', body: '{}' }),
    backfillContracts: (): Promise<{ backfilled: number; total: number }> =>
      request('/admin/persona-contract/backfill', { method: 'POST', body: '{}' }),
    lifecycle: (profileId: string): Promise<{
      phase: 'seed' | 'born' | 'warming' | 'establishing' | 'active' | 'mature' | 'steward';
      next_phase: string | null;
      phase_entered_at: string;
      capabilities: Record<string, boolean>;
    }> =>
      request(`/admin/lifecycle/${profileId}`),
    tryPromote: (profileId: string): Promise<{
      promoted: boolean;
      from?: string;
      to?: string;
      blockers?: string[];
    }> =>
      request(`/admin/lifecycle/${profileId}/try-promote`, { method: 'POST', body: '{}' }),
    promoteAll: (): Promise<{
      evaluated: number;
      promoted: number;
      transitions: Array<{ profile_id: string; from: string; to: string }>;
    }> =>
      request('/admin/lifecycle/promote-all', { method: 'POST', body: '{}' }),
    phaseHistory: (profileId: string): Promise<Array<{
      from_phase: string;
      to_phase: string;
      direction: 'promote' | 'demote';
      reason: string;
      trust_score: number | null;
      triggered_at: string;
    }>> =>
      request(`/admin/lifecycle/${profileId}/history`),
    auditLog: (params?: { resource_id?: string; action?: string; limit?: number }): Promise<Array<{
      id: string;
      actor: string;
      action: string;
      resource_type: string;
      resource_id: string;
      reason: string | null;
      before_state: Record<string, unknown> | null;
      after_state: Record<string, unknown> | null;
      result: 'success' | 'failed' | 'blocked';
      triggered_at: string;
    }>> => {
      const q = new URLSearchParams();
      if (params?.resource_id) q.set('resource_id', params.resource_id);
      if (params?.action) q.set('action', params.action);
      if (params?.limit) q.set('limit', String(params.limit));
      return request(`/admin/audit?${q.toString()}`);
    },
    personaContract: (profileId: string): Promise<{
      archetype: string;
      niche_primary: string;
      niche_secondary: string[];
      voice: { tone: string; languages: string[]; code_switch_rate: number; emoji_lexicon: string[]; forbidden_topics: string[] };
      cadence: { posts_per_week: number; reels_share: number; stories_per_day_min: number; stories_per_day_max: number; peak_post_hours: number[]; blackout_hours: number[]; weekly_off_day: number };
      graph_policy: { follows_per_day_max: number; unfollows_per_day_max: number };
      risk_tolerance: { daily_action_budget: number; max_consecutive_actions_per_minute: number; max_consecutive_actions_per_hour: number };
      frozen_at: string;
    }> =>
      request(`/admin/persona-contract/${profileId}`),

    totpStatus: (): Promise<{ enabled: boolean }> =>
      request('/admin/totp/status'),

    totpSetup: (): Promise<{ secret: string; otpauthUrl: string; qrDataUrl: string }> =>
      request('/admin/totp/setup', { method: 'POST', body: '{}' }),

    totpVerifySetup: (token: string): Promise<{ ok: boolean; message: string }> =>
      request('/admin/totp/verify-setup', { method: 'POST', body: JSON.stringify({ token }) }),

    totpVerify: (token: string): Promise<{ ok: boolean }> =>
      request('/admin/totp/verify', { method: 'POST', body: JSON.stringify({ token }) }),

    totpDisable: (): Promise<{ ok: boolean; message: string }> =>
      request('/admin/totp/disable', { method: 'DELETE' }),
  },

  jobs: {
    list: (): Promise<RecentJob[]> =>
      request('/jobs'),
    cancel: (id: string): Promise<void> =>
      request(`/jobs/${id}/cancel`, { method: 'POST', body: '{}' }),
  },

  media: {
    list: (): Promise<{
      files: Array<{
        filename: string;
        mime_type: string;
        size_bytes: number;
        size_human: string;
        path: string;
        server_path: string;
        url: string;
        uploaded_at: string;
      }>;
      total: number;
    }> => request('/media'),

    upload: async (file: File, onProgress?: (pct: number) => void): Promise<{
      filename: string;
      original_name: string;
      mime_type: string;
      size_bytes: number;
      size_human: string;
      path: string;
      server_path: string;
      url: string;
      uploaded_at: string;
    }> => {
      const form = new FormData();
      form.append('file', file);

      // Use XMLHttpRequest for upload progress tracking
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${API_URL}/media/upload`);
        if (onProgress) {
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
          };
        }
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(JSON.parse(xhr.responseText));
          } else {
            try {
              const err = JSON.parse(xhr.responseText);
              reject(new Error(err.error ?? `Upload failed: ${xhr.status}`));
            } catch {
              reject(new Error(`Upload failed: ${xhr.status}`));
            }
          }
        };
        xhr.onerror = () => reject(new Error('Network error during upload'));
        xhr.send(form);
      });
    },

    delete: (filename: string): Promise<{ success: boolean; deleted: string }> =>
      request(`/media/${encodeURIComponent(filename)}`, { method: 'DELETE' }),

    previewUrl: (filename: string): string =>
      `${API_URL}/media/file/${encodeURIComponent(filename)}`,
  },
};
