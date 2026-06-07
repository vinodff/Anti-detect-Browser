'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { StatusBadge } from '../../components/StatusBadge';
import { Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/use-toast';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { Activity, RefreshCw, AlertTriangle } from 'lucide-react';
import type { Profile } from '@ghoststack/shared';

function ProfileHealthCard({ profile }: { profile: Profile }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(false);

  const { data: healthData } = useQuery({
    queryKey: ['health', profile.id],
    queryFn: () => api.health.getProfile(profile.id),
    enabled: expanded,
  });

  const probeMutation = useMutation({
    mutationFn: () => api.health.probe(profile.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['health', profile.id] });
      toast({ title: 'Probe complete', description: `Shadowban probe ran for ${profile.name}` });
    },
    onError: (err: Error) => toast({ title: 'Probe failed', description: err.message, variant: 'destructive' }),
  });

  return (
    <Card className="cursor-pointer" onClick={() => setExpanded(!expanded)}>
      <CardContent className="p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div>
              <p className="font-medium">{profile.name}</p>
              <p className="text-xs text-muted-foreground capitalize">{profile.platform}</p>
            </div>
            <StatusBadge status={profile.status} />
          </div>
          <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <Button
              size="sm"
              variant="outline"
              onClick={() => probeMutation.mutate()}
              disabled={probeMutation.isPending}
            >
              <RefreshCw className={`h-3 w-3 mr-1 ${probeMutation.isPending ? 'animate-spin' : ''}`} />
              Probe
            </Button>
          </div>
        </div>

        {expanded && (
          <div className="mt-4 pt-4 border-t" onClick={(e) => e.stopPropagation()}>
            {!healthData ? (
              <Skeleton className="h-32 w-full" />
            ) : healthData.history.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">No health data yet. Run a probe.</p>
            ) : (
              <div>
                <p className="text-sm font-medium mb-2">Engagement Rate (last 30 days)</p>
                <ResponsiveContainer width="100%" height={120}>
                  <LineChart data={healthData.history.slice(0, 30).reverse()}>
                    <CartesianGrid strokeDasharray="3 3" className="opacity-20" />
                    <XAxis
                      dataKey="timestamp"
                      tickFormatter={(v: string) => v.slice(5, 10)}
                      tick={{ fontSize: 10 }}
                    />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip
                      labelFormatter={(v: string) => v.slice(0, 10)}
                      formatter={(v: number) => [`${(v * 100).toFixed(2)}%`, 'Engagement']}
                    />
                    <Line
                      type="monotone"
                      dataKey="engagement_rate"
                      stroke="#8b5cf6"
                      strokeWidth={2}
                      dot={false}
                    />
                  </LineChart>
                </ResponsiveContainer>

                {/* Latest metric summary */}
                {healthData.latest && (
                  <div className="mt-3 grid grid-cols-3 gap-3 text-center">
                    <div className="p-2 rounded bg-muted">
                      <p className="text-xs text-muted-foreground">Hashtag Visible</p>
                      <p className="text-sm font-bold">
                        {healthData.latest.hashtag_visible === null ? '—'
                          : healthData.latest.hashtag_visible ? '✓ Yes' : '✗ No'}
                      </p>
                    </div>
                    <div className="p-2 rounded bg-muted">
                      <p className="text-xs text-muted-foreground">Captchas (7d)</p>
                      <p className="text-sm font-bold">{healthData.latest.captcha_count_7d}</p>
                    </div>
                    <div className="p-2 rounded bg-muted">
                      <p className="text-xs text-muted-foreground">Checkpoints (7d)</p>
                      <p className="text-sm font-bold">{healthData.latest.checkpoint_count_7d}</p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function HealthPage() {
  const { data: profiles = [], isLoading } = useQuery({
    queryKey: ['profiles'],
    queryFn: api.profiles.list,
  });

  const alertProfiles = profiles.filter(
    (p) => p.status === 'quarantined' || p.status === 'banned'
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Health Monitor</h1>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Activity className="h-4 w-4" />
          Probes run daily per account
        </div>
      </div>

      {/* Alert bar */}
      {alertProfiles.length > 0 && (
        <Card className="border-red-500/50 bg-red-500/5">
          <CardContent className="p-4 flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 text-red-500 shrink-0" />
            <div>
              <p className="font-medium text-red-600">
                {alertProfiles.length} account{alertProfiles.length > 1 ? 's' : ''} need attention
              </p>
              <p className="text-sm text-muted-foreground">
                {alertProfiles.map((p) => p.name).join(', ')}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Profile health cards */}
      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}
        </div>
      ) : profiles.length === 0 ? (
        <Card>
          <CardContent className="p-12 text-center">
            <Activity className="h-10 w-10 mx-auto mb-3 text-muted-foreground opacity-50" />
            <p className="text-muted-foreground">No profiles to monitor yet.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {profiles.map((profile) => (
            <ProfileHealthCard key={profile.id} profile={profile} />
          ))}
        </div>
      )}
    </div>
  );
}
