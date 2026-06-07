'use client';

import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Separator } from '../../components/ui/separator';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '../../components/ui/dialog';
import { useToast } from '../../components/ui/use-toast';
import { AlertTriangle, Key, Settings, Zap, Clock, Download, Lock, ShieldAlert, Network, FileText, ShieldCheck } from 'lucide-react';
import { api } from '../../lib/api';

export default function SettingsPage() {
  const { toast } = useToast();
  const [showWipeConfirm, setShowWipeConfirm] = useState(false);
  const [wipeConfirmText, setWipeConfirmText] = useState('');

  // AI keys — stored only in localStorage, never sent to server
  const [claudeKey, setClaudeKey] = useState(() =>
    typeof window !== 'undefined' ? localStorage.getItem('gs_claude_key') ?? '' : ''
  );
  const [openaiKey, setOpenaiKey] = useState(() =>
    typeof window !== 'undefined' ? localStorage.getItem('gs_openai_key') ?? '' : ''
  );

  const [minStagger, setMinStagger] = useState(() =>
    typeof window !== 'undefined' ? parseInt(localStorage.getItem('gs_min_stagger') ?? '12') : 12
  );

  const [graphAudit, setGraphAudit] = useState<{
    violations: Array<{ type: string; profile_a: string; profile_b: string; detail: string }>;
    risk_level: 'clean' | 'warning' | 'violation';
    checked_at: string;
  } | null>(null);
  const [graphAuditLoading, setGraphAuditLoading] = useState(false);

  const [auditLog, setAuditLog] = useState<Array<{
    id: string;
    actor: string;
    action: string;
    resource_type: string;
    resource_id: string;
    reason: string | null;
    result: 'success' | 'failed' | 'blocked';
    triggered_at: string;
  }> | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);

  const [portfolioRisk, setPortfolioRisk] = useState<Array<{
    profile_id: string;
    risk_score: number;
    risk_level: 'low' | 'medium' | 'high' | 'critical';
    action: string;
    signals: Array<{ name: string; weight: number; value: string }>;
  }> | null>(null);
  const [portfolioRiskLoading, setPortfolioRiskLoading] = useState(false);

  const [dashPin, setDashPin] = useState(() =>
    typeof window !== 'undefined' ? localStorage.getItem('gs_dashboard_pin') ?? '' : ''
  );
  const [dashPinConfirm, setDashPinConfirm] = useState('');

  // TOTP 2FA state
  const [totpEnabled, setTotpEnabled] = useState<boolean | null>(null);
  const [totpSetupData, setTotpSetupData] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [totpToken, setTotpToken] = useState('');
  const [totpLoading, setTotpLoading] = useState(false);

  useEffect(() => {
    api.admin.totpStatus().then((s) => setTotpEnabled(s.enabled)).catch(() => setTotpEnabled(false));
  }, []);

  function saveAIKeys() {
    localStorage.setItem('gs_claude_key', claudeKey);
    localStorage.setItem('gs_openai_key', openaiKey);
    toast({ title: 'API keys saved locally', description: 'Keys are stored only in your browser.' });
  }

  function saveStagger() {
    localStorage.setItem('gs_min_stagger', String(minStagger));
    toast({ title: 'Stagger setting saved' });
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <h1 className="text-2xl font-bold">Settings</h1>

      {/* AI Integration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Zap className="h-4 w-4" /> AI Content Variation
          </CardTitle>
          <CardDescription>
            Bring your own API key. Keys are stored locally in your browser and never sent to the server.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label>Claude API Key (Anthropic)</Label>
            <Input
              type="password"
              value={claudeKey}
              onChange={(e) => setClaudeKey(e.target.value)}
              placeholder="sk-ant-..."
            />
          </div>
          <div>
            <Label>OpenAI API Key</Label>
            <Input
              type="password"
              value={openaiKey}
              onChange={(e) => setOpenaiKey(e.target.value)}
              placeholder="sk-..."
            />
          </div>
          <Button onClick={saveAIKeys} size="sm">Save Keys Locally</Button>
        </CardContent>
      </Card>

      {/* Scheduler settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Clock className="h-4 w-4" /> Scheduler Settings
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label>Minimum Stagger Between Posts (minutes)</Label>
            <p className="text-xs text-muted-foreground mb-2">
              Minimum gap enforced between any two profiles posting. Default: 12 minutes.
            </p>
            <div className="flex items-center gap-3">
              <Input
                type="number"
                min={1}
                max={120}
                value={minStagger}
                onChange={(e) => setMinStagger(parseInt(e.target.value) || 12)}
                className="w-28"
              />
              <span className="text-sm text-muted-foreground">minutes</span>
            </div>
          </div>
          <Button onClick={saveStagger} size="sm">Save</Button>
        </CardContent>
      </Card>

      {/* Security info */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Key className="h-4 w-4" /> Security
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="p-3 rounded bg-muted text-sm space-y-1">
            <p className="font-medium">Credential Encryption</p>
            <p className="text-muted-foreground">
              Account credentials are encrypted at rest using pgcrypto (pgp_sym_encrypt) with an Argon2id-derived key. The master password is never stored — you must provide it each time the orchestrator starts.
            </p>
          </div>
          <div className="p-3 rounded bg-muted text-sm space-y-1">
            <p className="font-medium">No Telemetry</p>
            <p className="text-muted-foreground">
              GhostStack does not phone home. No analytics, no crash reports, no usage tracking. Self-hosted = self-owned.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Dashboard PIN */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Lock className="h-4 w-4" /> Dashboard PIN
          </CardTitle>
          <CardDescription>
            Require a PIN before the dashboard loads. Stored locally in your browser — clears on logout.
            Leave blank to disable.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3 max-w-sm">
            <div>
              <Label>New PIN</Label>
              <Input
                type="password"
                inputMode="numeric"
                maxLength={12}
                value={dashPin}
                onChange={(e) => setDashPin(e.target.value.replace(/\D/g, ''))}
                placeholder="4–12 digits"
              />
            </div>
            <div>
              <Label>Confirm PIN</Label>
              <Input
                type="password"
                inputMode="numeric"
                maxLength={12}
                value={dashPinConfirm}
                onChange={(e) => setDashPinConfirm(e.target.value.replace(/\D/g, ''))}
                placeholder="Repeat PIN"
              />
            </div>
          </div>
          {dashPin && dashPinConfirm && dashPin !== dashPinConfirm && (
            <p className="text-xs text-destructive">PINs do not match</p>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!!dashPin && (dashPin !== dashPinConfirm || dashPin.length < 4)}
              onClick={() => {
                if (!dashPin) {
                  localStorage.removeItem('gs_dashboard_pin');
                  sessionStorage.removeItem('gs_pin_unlocked');
                  toast({ title: 'PIN removed', description: 'Dashboard is now unprotected.' });
                } else {
                  localStorage.setItem('gs_dashboard_pin', dashPin);
                  sessionStorage.setItem('gs_pin_unlocked', 'true');
                  toast({ title: 'PIN saved', description: 'Dashboard is now PIN-protected.' });
                }
                setDashPinConfirm('');
              }}
            >
              {dashPin ? 'Set PIN' : 'Remove PIN'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* TOTP 2FA */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4" /> Two-Factor Authentication (TOTP)
          </CardTitle>
          <CardDescription>
            Require a 6-digit authenticator code on dashboard load in addition to your PIN.
            Works with Google Authenticator, Authy, or any TOTP app.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {totpEnabled === null && <p className="text-sm text-muted-foreground">Loading…</p>}

          {totpEnabled === false && !totpSetupData && (
            <Button
              size="sm"
              variant="outline"
              disabled={totpLoading}
              onClick={async () => {
                setTotpLoading(true);
                try {
                  const data = await api.admin.totpSetup();
                  setTotpSetupData({ secret: data.secret, qrDataUrl: data.qrDataUrl });
                } catch (e: unknown) {
                  toast({ title: 'Setup failed', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
                } finally {
                  setTotpLoading(false);
                }
              }}
            >
              {totpLoading ? 'Generating…' : 'Set Up TOTP 2FA'}
            </Button>
          )}

          {totpSetupData && (
            <div className="space-y-4">
              <div className="flex flex-col items-start gap-3">
                <p className="text-sm">Scan this QR code with your authenticator app:</p>
                <img src={totpSetupData.qrDataUrl} alt="TOTP QR code" className="w-40 h-40 border rounded" />
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">Show manual entry key</summary>
                  <code className="block mt-1 font-mono break-all">{totpSetupData.secret}</code>
                </details>
              </div>
              <div className="flex items-end gap-3">
                <div>
                  <Label>Enter the 6-digit code to confirm</Label>
                  <Input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpToken}
                    onChange={(e) => setTotpToken(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    className="w-36 font-mono"
                  />
                </div>
                <Button
                  size="sm"
                  disabled={totpToken.length !== 6 || totpLoading}
                  onClick={async () => {
                    setTotpLoading(true);
                    try {
                      await api.admin.totpVerifySetup(totpToken);
                      setTotpEnabled(true);
                      setTotpSetupData(null);
                      setTotpToken('');
                      toast({ title: 'TOTP enabled', description: 'Two-factor authentication is now active.' });
                    } catch (e: unknown) {
                      toast({ title: 'Verification failed', description: e instanceof Error ? e.message : 'Invalid code', variant: 'destructive' });
                    } finally {
                      setTotpLoading(false);
                    }
                  }}
                >
                  {totpLoading ? 'Verifying…' : 'Confirm & Enable'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => { setTotpSetupData(null); setTotpToken(''); }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {totpEnabled === true && !totpSetupData && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400">
                <ShieldCheck className="h-4 w-4" /> TOTP 2FA is active
              </div>
              <Button
                size="sm"
                variant="destructive"
                disabled={totpLoading}
                onClick={async () => {
                  setTotpLoading(true);
                  try {
                    await api.admin.totpDisable();
                    setTotpEnabled(false);
                    toast({ title: 'TOTP disabled', description: 'Two-factor authentication has been removed.' });
                  } catch (e: unknown) {
                    toast({ title: 'Failed', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
                  } finally {
                    setTotpLoading(false);
                  }
                }}
              >
                Disable TOTP 2FA
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Backup */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Download className="h-4 w-4" /> Data Backup
          </CardTitle>
          <CardDescription>
            Export all profiles, proxies, and posts as a JSON file. Credentials are excluded — they remain encrypted in the database.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';
                window.location.href = `${API_URL}/admin/backup`;
              }}
            >
              <Download className="h-4 w-4 mr-2" /> Download Backup JSON
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';
                window.location.href = `${API_URL}/admin/backup/encrypted`;
              }}
            >
              <Download className="h-4 w-4 mr-2" /> Download Encrypted Backup
            </Button>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Encrypted backup uses AES-256-GCM with your MASTER_PASSWORD. Keep that password — without it, the file cannot be decrypted.
          </p>
        </CardContent>
      </Card>

      {/* Account graph audit */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Network className="h-4 w-4" /> Account Graph Audit
          </CardTitle>
          <CardDescription>
            Detects fingerprint clustering, simultaneous activity, and creation-date clustering across your portfolio — the multi-account graph signals Meta uses to link accounts.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button
            size="sm"
            variant="outline"
            disabled={graphAuditLoading}
            onClick={async () => {
              setGraphAuditLoading(true);
              try {
                const res = await api.admin.graphAudit();
                setGraphAudit(res);
              } catch (e: unknown) {
                toast({ title: 'Audit failed', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
              } finally {
                setGraphAuditLoading(false);
              }
            }}
          >
            {graphAuditLoading ? 'Running audit…' : 'Run Graph Audit'}
          </Button>
          {graphAudit && (
            <div className="space-y-2 text-sm">
              <div className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold ${
                graphAudit.risk_level === 'clean' ? 'bg-green-500/10 text-green-700' :
                graphAudit.risk_level === 'warning' ? 'bg-yellow-500/10 text-yellow-700' :
                'bg-red-500/10 text-red-700'
              }`}>
                {graphAudit.risk_level === 'clean' ? '✓ Clean' : `⚠ ${graphAudit.violations.length} violations`}
              </div>
              {graphAudit.violations.length === 0 ? (
                <p className="text-xs text-muted-foreground">No graph policy violations found.</p>
              ) : (
                <div className="space-y-1.5">
                  {graphAudit.violations.map((v, i) => (
                    <div key={i} className="p-2 rounded bg-muted text-xs">
                      <span className="font-mono text-orange-600">[{v.type}]</span> {v.detail}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Portfolio risk summary */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="h-4 w-4" /> Portfolio Shadowban Risk
          </CardTitle>
          <CardDescription>
            Classify all profiles by shadowban risk score — sorted highest first. Scores above 45 need attention.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button
            size="sm"
            variant="outline"
            disabled={portfolioRiskLoading}
            onClick={async () => {
              setPortfolioRiskLoading(true);
              try {
                const res = await api.admin.portfolioRisk();
                setPortfolioRisk(res);
              } catch (e: unknown) {
                toast({ title: 'Risk scan failed', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
              } finally {
                setPortfolioRiskLoading(false);
              }
            }}
          >
            {portfolioRiskLoading ? 'Scanning…' : 'Scan Portfolio Risk'}
          </Button>
          {portfolioRisk && (
            portfolioRisk.length === 0 ? (
              <p className="text-xs text-muted-foreground">No profiles found or all profiles are banned.</p>
            ) : (
              <div className="space-y-1.5">
                {portfolioRisk.map((r) => (
                  <div key={r.profile_id} className="flex items-center justify-between p-2.5 rounded border text-sm">
                    <span className="font-mono text-xs text-muted-foreground">{r.profile_id.slice(0, 8)}…</span>
                    <div className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                      r.risk_level === 'low' ? 'bg-green-500/10 text-green-700' :
                      r.risk_level === 'medium' ? 'bg-yellow-500/10 text-yellow-700' :
                      r.risk_level === 'high' ? 'bg-orange-500/10 text-orange-700' :
                      'bg-red-500/10 text-red-700'
                    }`}>{r.risk_score} · {r.risk_level}</div>
                    <span className="text-xs text-muted-foreground font-mono">{r.action}</span>
                  </div>
                ))}
              </div>
            )
          )}
        </CardContent>
      </Card>

      {/* Audit log — Trust Framework §10.2 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4" /> Audit Log
          </CardTitle>
          <CardDescription>
            Immutable log of every state-changing action — profile creates, post blocks, phase transitions, incident responses.
            Append-only ground truth for governance and forensics.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button
            size="sm"
            variant="outline"
            disabled={auditLoading}
            onClick={async () => {
              setAuditLoading(true);
              try {
                const data = await api.admin.auditLog({ limit: 50 });
                setAuditLog(data);
              } catch (e: unknown) {
                toast({ title: 'Audit fetch failed', description: e instanceof Error ? e.message : 'Unknown', variant: 'destructive' });
              } finally {
                setAuditLoading(false);
              }
            }}
          >
            {auditLoading ? 'Loading…' : 'Load last 50 events'}
          </Button>
          {auditLog && (
            auditLog.length === 0 ? (
              <p className="text-xs text-muted-foreground">No audit entries yet.</p>
            ) : (
              <div className="space-y-1 max-h-96 overflow-auto">
                {auditLog.map((e) => (
                  <div key={e.id} className="flex items-center gap-2 p-2 text-xs rounded border">
                    <span className={`px-1.5 py-0.5 rounded text-xs font-mono ${
                      e.result === 'success' ? 'bg-green-500/10 text-green-700' :
                      e.result === 'blocked' ? 'bg-yellow-500/10 text-yellow-700' :
                      'bg-red-500/10 text-red-700'
                    }`}>{e.result}</span>
                    <span className="font-mono text-muted-foreground">{new Date(e.triggered_at).toLocaleString()}</span>
                    <span className="font-mono">{e.actor}</span>
                    <span className="font-semibold">{e.action}</span>
                    <span className="text-muted-foreground font-mono">{e.resource_type}:{e.resource_id.slice(0, 8)}</span>
                    {e.reason && <span className="text-muted-foreground italic truncate">— {e.reason}</span>}
                  </div>
                ))}
              </div>
            )
          )}
        </CardContent>
      </Card>

      {/* Danger zone */}
      <Card className="border-red-500/40">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base text-red-600">
            <AlertTriangle className="h-4 w-4" /> Danger Zone
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between p-3 rounded border border-red-500/30 bg-red-500/5">
            <div>
              <p className="font-medium text-sm">Wipe All Data</p>
              <p className="text-xs text-muted-foreground">
                Permanently deletes all profiles, proxies, posts, and health data. Cannot be undone.
              </p>
            </div>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setShowWipeConfirm(true)}
            >
              Wipe All Data
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Wipe confirmation dialog */}
      <Dialog open={showWipeConfirm} onOpenChange={setShowWipeConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-red-600">Confirm: Wipe All Data</DialogTitle>
            <DialogDescription>
              This will permanently delete all profiles, proxies, posts, credentials, and health data.
              This action cannot be undone. Type <strong>WIPE ALL DATA</strong> to confirm.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={wipeConfirmText}
            onChange={(e) => setWipeConfirmText(e.target.value)}
            placeholder="WIPE ALL DATA"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowWipeConfirm(false)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={wipeConfirmText !== 'WIPE ALL DATA'}
              onClick={() => {
                // In production this would call DELETE /api/admin/wipe
                toast({
                  title: 'Not implemented in UI',
                  description: 'Run: docker compose down -v to wipe the database volume.',
                  variant: 'destructive',
                });
                setShowWipeConfirm(false);
              }}
            >
              Wipe All Data
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
