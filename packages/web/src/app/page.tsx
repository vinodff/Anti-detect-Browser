'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Skeleton } from '../components/ui/skeleton';
import { StatusBadge } from '../components/StatusBadge';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import { Users, Globe, Calendar, AlertTriangle } from 'lucide-react';

export default function DashboardPage() {
  const { data: overview, isLoading } = useQuery({
    queryKey: ['health-overview'],
    queryFn: api.health.overview,
    refetchInterval: 30000,
  });

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Card key={i}><CardContent className="p-6"><Skeleton className="h-16 w-full" /></CardContent></Card>
          ))}
        </div>
      </div>
    );
  }

  const stats = [
    {
      label: 'Total Profiles',
      value: overview?.total_profiles ?? 0,
      sub: `${overview?.active ?? 0} active`,
      icon: Users,
      color: 'text-blue-500',
    },
    {
      label: 'Proxies',
      value: (overview?.proxies_healthy ?? 0) + (overview?.proxies_failed ?? 0),
      sub: `${overview?.proxies_healthy ?? 0} healthy`,
      icon: Globe,
      color: 'text-green-500',
    },
    {
      label: 'Posts This Week',
      value: overview?.posts_this_week ?? 0,
      sub: 'scheduled & posted',
      icon: Calendar,
      color: 'text-purple-500',
    },
    {
      label: 'Needs Attention',
      value: (overview?.quarantined ?? 0) + (overview?.banned ?? 0),
      sub: `${overview?.quarantined ?? 0} quarantined`,
      icon: AlertTriangle,
      color: 'text-red-500',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <p className="text-sm text-muted-foreground">
          Last updated: {new Date().toLocaleTimeString()}
        </p>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map(({ label, value, sub, icon: Icon, color }) => (
          <Card key={label}>
            <CardContent className="p-6 flex items-start gap-4">
              <div className={`p-2 rounded-lg bg-muted`}>
                <Icon className={`h-5 w-5 ${color}`} />
              </div>
              <div>
                <p className="text-2xl font-bold">{value}</p>
                <p className="text-sm font-medium text-foreground">{label}</p>
                <p className="text-xs text-muted-foreground">{sub}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Posts per day chart */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Posts — Last 7 Days</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={overview?.posts_per_day ?? []}>
                <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                <XAxis
                  dataKey="date"
                  tickFormatter={(v: string) => v.slice(5)}
                  tick={{ fontSize: 12 }}
                />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip
                  labelFormatter={(v: string) => v}
                  formatter={(v: number) => [v, 'Posts']}
                />
                <Bar dataKey="count" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Recent activity */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent Activity</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2 max-h-52 overflow-y-auto">
              {(overview?.recent_jobs ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-8">No recent activity</p>
              )}
              {(overview?.recent_jobs ?? []).map((job) => (
                <div key={job.job_id} className="flex items-center justify-between text-sm py-1 border-b last:border-0">
                  <div className="flex items-center gap-2">
                    <StatusBadge status={job.status} />
                    <span className="font-medium">{job.job_type}</span>
                    {job.message && (
                      <span className="text-muted-foreground truncate max-w-32">{job.message}</span>
                    )}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {new Date(job.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Profile status breakdown */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Account Status Overview</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-3">
            {[
              { label: 'Active', count: overview?.active ?? 0, status: 'active' },
              { label: 'Warming Up', count: (overview?.total_profiles ?? 0) - (overview?.active ?? 0) - (overview?.paused ?? 0) - (overview?.quarantined ?? 0) - (overview?.banned ?? 0), status: 'warming' },
              { label: 'Paused', count: overview?.paused ?? 0, status: 'paused' },
              { label: 'Quarantined', count: overview?.quarantined ?? 0, status: 'quarantined' },
              { label: 'Banned', count: overview?.banned ?? 0, status: 'banned' },
            ].map(({ label, count, status }) => (
              <div key={status} className="flex items-center gap-2 px-4 py-2 rounded-lg border bg-card">
                <StatusBadge status={status} />
                <span className="text-2xl font-bold">{count}</span>
                <span className="text-sm text-muted-foreground">{label}</span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
