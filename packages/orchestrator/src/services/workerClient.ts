import axios, { AxiosRequestConfig } from 'axios';
import { seal } from '@ghoststack/shared';

// Single source of truth for orchestrator → worker HTTP calls.
// Every state-changing worker route requires X-Worker-Token; without this header
// the worker rejects with 401. Using a shared helper makes it impossible to
// accidentally call the worker from a new route without the header.

export const WORKER_URL = process.env['WORKER_URL'] ?? 'http://localhost:3002';

function authHeaders(): Record<string, string> {
  const token = process.env['WORKER_TOKEN'];
  return token ? { 'X-Worker-Token': token } : {};
}

// Fields that carry plaintext secrets and MUST be sealed before transit.
// The worker route handlers call `open()` on these envelopes before use.
// If you add a new secret field, add its dot path here.
const SECRET_FIELDS = ['credentials', 'proxy.username', 'proxy.password'];

function sealSecrets<T>(body: T): T {
  if (!body || typeof body !== 'object') return body;
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const path of SECRET_FIELDS) {
    const parts = path.split('.');
    let cur: Record<string, unknown> = out;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i]!;
      if (cur[k] && typeof cur[k] === 'object') {
        cur[k] = { ...(cur[k] as Record<string, unknown>) };
        cur = cur[k] as Record<string, unknown>;
      } else {
        cur = {} as Record<string, unknown>;
        break;
      }
    }
    const leaf = parts[parts.length - 1]!;
    if (cur[leaf] !== undefined && cur[leaf] !== null) {
      cur[leaf] = seal(cur[leaf]);
    }
  }
  return out as T;
}

export async function workerGet<T = unknown>(pathname: string, config?: AxiosRequestConfig): Promise<T> {
  const resp = await axios.get<T>(`${WORKER_URL}${pathname}`, {
    ...config,
    headers: { ...(config?.headers ?? {}), ...authHeaders() },
  });
  return resp.data;
}

export async function workerPost<T = unknown>(pathname: string, body: unknown, config?: AxiosRequestConfig): Promise<T> {
  const resp = await axios.post<T>(`${WORKER_URL}${pathname}`, sealSecrets(body), {
    ...config,
    headers: { ...(config?.headers ?? {}), ...authHeaders() },
  });
  return resp.data;
}
