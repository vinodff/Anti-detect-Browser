export type ProxyType = 'http' | 'https' | 'socks5';
export type TrustTier = 'mobile_carrier' | 'residential' | 'datacenter';
export type ProxyStatus = 'active' | 'disabled' | 'checking' | 'failed';

export interface Proxy {
  id: string;
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  password?: string;
  geo_country: string;
  geo_city: string;
  carrier?: string;
  trust_tier: TrustTier;
  health_score: number;
  status: ProxyStatus;
  assigned_profile_id?: string;
  last_checked_at?: string;
  latency_ms?: number;
  created_at: string;
}

export interface ProxyHealthResult {
  proxy_id: string;
  ip_address: string;
  webrtc_leak: boolean;
  dns_leak: boolean;
  latency_ms: number;
  geo_match: boolean;
  timestamp: string;
  passed: boolean;
}

export interface CreateProxyInput {
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  password?: string;
  geo_country: string;
  geo_city: string;
  carrier?: string;
  trust_tier: TrustTier;
}
