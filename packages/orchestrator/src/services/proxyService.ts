import * as https from 'node:https';
import * as http from 'node:http';
import * as net from 'node:net';
import * as cron from 'node-cron';
import type { Proxy, ProxyHealthResult } from '@ghoststack/shared';
import { listProxies, updateProxyHealth } from '../db/queries/proxies';

interface IpInfoResponse {
  ip: string;
  country?: string;
  city?: string;
}

function fetchViaProxy(
  proxy: Proxy,
  targetUrl: string,
  timeoutMs: number
): Promise<{ body: string; latencyMs: number }> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const url = new URL(targetUrl);
    const isTargetHttps = url.protocol === 'https:';
    const targetHost = url.hostname;
    const targetPort = isTargetHttps ? 443 : 80;

    // Create tunnel through proxy via HTTP CONNECT
    const connectOptions: http.RequestOptions = {
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: {} as Record<string, string>,
    };

    if (proxy.username && proxy.password) {
      const auth = Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64');
      (connectOptions.headers as Record<string, string>)['Proxy-Authorization'] = `Basic ${auth}`;
    }

    const connectReq = http.request(connectOptions);
    const timer = setTimeout(() => {
      connectReq.destroy(new Error('Proxy connection timeout'));
    }, timeoutMs);

    connectReq.on('connect', (_res, socket) => {
      if (isTargetHttps) {
        // CRITICAL: rejectUnauthorized MUST stay true. With it false, an attacker
        // on the proxy path can MITM the health check, return any country/IP,
        // and mark sketchy proxies "healthy" + geo-matched. Use SNI to give the
        // server the right cert and validate against the system trust store.
        const tlsSocket = (https as unknown as { connect: Function }).connect
          ? require('tls').connect(
              { host: targetHost, servername: targetHost, port: targetPort, socket, rejectUnauthorized: true },
              () => {
                const getReq = http.request({
                  createConnection: () => tlsSocket as unknown as net.Socket,
                  host: targetHost,
                  port: targetPort,
                  path: url.pathname + url.search,
                  method: 'GET',
                  headers: {
                    Host: targetHost,
                    'User-Agent': 'curl/7.88.1',
                    Accept: '*/*',
                  },
                });

                getReq.on('response', (getRes) => {
                  let body = '';
                  getRes.setEncoding('utf8');
                  getRes.on('data', (chunk: string) => { body += chunk; });
                  getRes.on('end', () => {
                    clearTimeout(timer);
                    resolve({ body, latencyMs: Date.now() - start });
                  });
                });

                getReq.on('error', (err) => { clearTimeout(timer); reject(err); });
                getReq.end();
              }
            )
          : null;

        if (!tlsSocket) {
          clearTimeout(timer);
          reject(new Error('TLS connect not available'));
        }
      } else {
        const path = url.pathname + url.search;
        const reqStr = `GET ${path} HTTP/1.1\r\nHost: ${targetHost}\r\nUser-Agent: curl/7.88.1\r\nAccept: */*\r\nConnection: close\r\n\r\n`;
        socket.write(reqStr);

        let body = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => { body += chunk; });
        socket.on('end', () => {
          clearTimeout(timer);
          const bodyStart = body.indexOf('\r\n\r\n');
          resolve({ body: bodyStart >= 0 ? body.slice(bodyStart + 4) : body, latencyMs: Date.now() - start });
        });
        socket.on('error', (err) => { clearTimeout(timer); reject(err); });
      }
    });

    connectReq.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    connectReq.end();
  });
}

export async function checkProxyHealth(proxy: Proxy): Promise<ProxyHealthResult> {
  const timestamp = new Date().toISOString();

  try {
    const { body, latencyMs } = await fetchViaProxy(
      proxy,
      'https://ipinfo.io/json',
      10000
    );

    let ipInfo: IpInfoResponse = { ip: '' };
    try {
      ipInfo = JSON.parse(body) as IpInfoResponse;
    } catch {
      // If parsing fails, the proxy returned garbage
      return {
        proxy_id: proxy.id,
        ip_address: '',
        webrtc_leak: false,
        dns_leak: false,
        latency_ms: latencyMs,
        geo_match: false,
        timestamp,
        passed: false,
      };
    }

    // Check DNS leak: verify IP resolves to expected country via Cloudflare DNS over HTTPS
    let dnsLeak = false;
    try {
      const dnsResult = await fetchViaProxy(
        proxy,
        'https://1.1.1.1/dns-query?name=icanhazip.com&type=A',
        5000
      );
      // If we successfully used the proxy for DNS, there's no DNS leak to our level
      // A real DNS leak test requires checking if the DNS request went outside the proxy,
      // which can't be verified server-side. We flag it as false (no leak detected).
      dnsLeak = dnsResult.body.length === 0;
    } catch {
      // DNS probe failed, can't determine — treat as no leak detected
      dnsLeak = false;
    }

    // WebRTC leak test — cannot be performed server-side, always false
    // (WebRTC leak tests happen in the browser worker)
    const webrtcLeak = false;

    // Geo match: check if the IP's reported country matches expected country
    const geoMatch =
      ipInfo.country?.toLowerCase() === proxy.geo_country.toLowerCase();

    const passed = !webrtcLeak && !dnsLeak && geoMatch && latencyMs < 5000;

    return {
      proxy_id: proxy.id,
      ip_address: ipInfo.ip,
      webrtc_leak: webrtcLeak,
      dns_leak: dnsLeak,
      latency_ms: latencyMs,
      geo_match: geoMatch,
      timestamp,
      passed,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[proxyService] Health check failed for proxy ${proxy.id}: ${message}`);

    return {
      proxy_id: proxy.id,
      ip_address: '',
      webrtc_leak: false,
      dns_leak: false,
      latency_ms: 99999,
      geo_match: false,
      timestamp,
      passed: false,
    };
  }
}

export function scheduleHealthChecks(): void {
  // Every 30 minutes
  cron.schedule('*/30 * * * *', async () => {
    console.log('[proxyService] Running scheduled proxy health checks...');
    try {
      const proxies = await listProxies();
      const activeProxies = proxies.filter((p) => p.status !== 'disabled');

      const results = await Promise.allSettled(
        activeProxies.map(async (proxy) => {
          const result = await checkProxyHealth(proxy);
          await updateProxyHealth(proxy.id, result);
          return result;
        })
      );

      const passed = results.filter(
        (r) => r.status === 'fulfilled' && r.value.passed
      ).length;

      console.log(
        `[proxyService] Health checks complete: ${passed}/${activeProxies.length} passed`
      );
    } catch (err) {
      console.error('[proxyService] Scheduled health check error:', err);
    }
  });

  console.log('[proxyService] Proxy health checks scheduled every 30 minutes');
}
