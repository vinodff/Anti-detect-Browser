import net from 'node:net';

const TOR_HOST = process.env['TOR_HOST'] ?? '127.0.0.1';
const TOR_PORT = parseInt(process.env['TOR_PORT'] ?? '9050', 10);

// Quick TCP probe: is a Tor SOCKS5 listener reachable on the configured host?
// Returns within ~600 ms regardless of result so it can be called on every
// launch without slowing down the UX when Tor isn't running.
export async function isTorAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(500);
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
    sock.once('timeout', () => finish(false));
    sock.connect(TOR_PORT, TOR_HOST);
  });
}

// SOCKS5 config Chrome / Playwright accepts via `--proxy-server`.
// SOCKS5 routes DNS through the proxy too, so there's no DNS leak.
//
// Stream isolation: Tor's `IsolateSOCKSAuth` (default-on) gives every distinct
// SOCKS auth pair its OWN circuit, so two profiles using the same Tor listener
// can still exit from different nodes. When `profileId` is passed, we set a
// per-profile username so the profile's Tor circuit is isolated. Without this
// every profile that falls back to Tor shares one exit IP simultaneously,
// which is the single biggest fingerprint-correlation signal Tor users emit.
export function getTorProxyConfig(profileId?: string): {
  type: 'socks5';
  host: string;
  port: number;
  server: string;
  username?: string;
  password?: string;
} {
  const base = {
    type: 'socks5' as const,
    host: TOR_HOST,
    port: TOR_PORT,
  };
  if (!profileId) {
    return { ...base, server: `socks5://${TOR_HOST}:${TOR_PORT}` };
  }
  // Username = profileId (Tor uses auth identity for isolation, not for auth).
  // Password = constant 'gs' (must be non-empty so SOCKS auth is sent).
  const u = encodeURIComponent(`gs-${profileId}`);
  const p = 'gs';
  return {
    ...base,
    server: `socks5://${u}:${p}@${TOR_HOST}:${TOR_PORT}`,
    username: `gs-${profileId}`,
    password: p,
  };
}

// Ask Tor's control port for a fresh circuit (new exit node = new IP).
// Requires Tor configured with ControlPort 9051 and HashedControlPassword
// (or CookieAuthentication). Best-effort — silently no-ops on any error so
// callers can call it without try/catch noise.
export async function requestNewTorCircuit(controlPassword?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { /* noop */ }
      resolve(ok);
    };
    sock.setTimeout(1500);
    sock.once('error', () => finish(false));
    sock.once('timeout', () => finish(false));
    sock.connect(9051, TOR_HOST, () => {
      const auth = controlPassword
        ? `AUTHENTICATE "${controlPassword}"\r\n`
        : `AUTHENTICATE\r\n`;
      sock.write(auth);
      sock.write('SIGNAL NEWNYM\r\n');
      sock.write('QUIT\r\n');
      setTimeout(() => finish(true), 400);
    });
  });
}
