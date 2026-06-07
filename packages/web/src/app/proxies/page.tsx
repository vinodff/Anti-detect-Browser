'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Card, CardContent } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../../components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/use-toast';
import { Plus, Trash2, RefreshCw, Shield, Wifi } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { CreateProxyInput } from '@ghoststack/shared';

const TIER_CONFIG = {
  mobile_carrier: { label: 'Mobile Carrier', color: 'text-green-600 bg-green-500/10 border-green-500/30' },
  residential: { label: 'Residential', color: 'text-yellow-600 bg-yellow-500/10 border-yellow-500/30' },
  datacenter: { label: 'Datacenter', color: 'text-red-600 bg-red-500/10 border-red-500/30' },
};

function HealthBar({ score }: { score: number }) {
  const color = score > 80 ? 'bg-green-500' : score > 50 ? 'bg-yellow-500' : 'bg-red-500';
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 bg-muted rounded-full overflow-hidden">
        <div className={`h-full rounded-full transition-all ${color}`} style={{ width: `${score}%` }} />
      </div>
      <span className="text-xs text-muted-foreground">{score}</span>
    </div>
  );
}

const EMPTY_FORM: CreateProxyInput = {
  type: 'http',
  host: '',
  port: 3128,
  username: '',
  password: '',
  geo_country: 'IN',
  geo_city: '',
  carrier: '',
  trust_tier: 'residential',
};

export default function ProxiesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<CreateProxyInput>(EMPTY_FORM);

  const { data: proxies = [], isLoading } = useQuery({
    queryKey: ['proxies'],
    queryFn: api.proxies.list,
    refetchInterval: 60000,
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ['profiles'],
    queryFn: api.profiles.list,
  });

  const createMutation = useMutation({
    mutationFn: api.proxies.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['proxies'] });
      setShowCreate(false);
      setForm(EMPTY_FORM);
      toast({ title: 'Proxy added' });
    },
    onError: (err: Error) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const deleteMutation = useMutation({
    mutationFn: api.proxies.delete,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['proxies'] });
      toast({ title: 'Proxy removed' });
    },
  });

  const checkMutation = useMutation({
    mutationFn: api.proxies.check,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['proxies'] });
      toast({ title: 'Health check started', description: 'Proxy health check job queued — results update shortly.' });
    },
    onError: (err: Error) => toast({ title: 'Check failed', description: err.message, variant: 'destructive' }),
  });

  const unassigned = proxies.filter((p) => !p.assigned_profile_id);
  const assigned = proxies.filter((p) => p.assigned_profile_id);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Proxies</h1>
        <Button onClick={() => setShowCreate(true)}>
          <Plus className="h-4 w-4 mr-2" /> Add Proxy
        </Button>
      </div>

      {/* Summary stats */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Total', value: proxies.length, icon: Wifi },
          { label: 'Active', value: proxies.filter((p) => p.status === 'active').length, icon: Shield },
          { label: 'Assigned', value: assigned.length, icon: Shield },
        ].map(({ label, value, icon: Icon }) => (
          <Card key={label}>
            <CardContent className="p-4 flex items-center gap-3">
              <Icon className="h-5 w-5 text-muted-foreground" />
              <div>
                <p className="text-xl font-bold">{value}</p>
                <p className="text-xs text-muted-foreground">{label}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Proxy table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : proxies.length === 0 ? (
            <div className="p-12 text-center">
              <Wifi className="h-10 w-10 mx-auto mb-3 text-muted-foreground opacity-50" />
              <p className="text-muted-foreground mb-4">No proxies configured.</p>
              <p className="text-sm text-muted-foreground mb-4">
                Add mobile carrier proxies for best account survival rates.
              </p>
              <Button onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4 mr-2" /> Add First Proxy
              </Button>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Host:Port</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Trust Tier</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Health</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Assigned To</TableHead>
                  <TableHead>Last Checked</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {proxies.map((proxy) => {
                  const assignedProfile = profiles.find((p) => p.id === proxy.assigned_profile_id);
                  const tier = TIER_CONFIG[proxy.trust_tier] ?? { label: proxy.trust_tier, color: 'text-gray-600 bg-gray-500/10 border-gray-500/30' };
                  return (
                    <TableRow key={proxy.id}>
                      <TableCell className="font-mono text-sm">
                        {proxy.host}:{proxy.port}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="uppercase text-xs">{proxy.type}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={cn('text-xs border', tier.color)}>
                          {tier.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">{proxy.geo_city}, {proxy.geo_country}</TableCell>
                      <TableCell><HealthBar score={proxy.health_score} /></TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={proxy.status === 'active' ? 'text-green-600' : 'text-red-600'}
                        >
                          {proxy.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        {assignedProfile ? assignedProfile.name : (
                          <span className="text-muted-foreground italic">Unassigned</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {proxy.last_checked_at
                          ? new Date(proxy.last_checked_at).toLocaleString()
                          : 'Never'}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => checkMutation.mutate(proxy.id)}
                            disabled={checkMutation.isPending}
                            title="Check health"
                          >
                            <RefreshCw className={cn('h-4 w-4', checkMutation.isPending && 'animate-spin')} />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="text-destructive hover:text-destructive"
                            onClick={() => deleteMutation.mutate(proxy.id)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Add proxy dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Proxy</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Type</Label>
                <Select
                  value={form.type}
                  onValueChange={(v) => setForm({ ...form, type: v as CreateProxyInput['type'] })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="http">HTTP</SelectItem>
                    <SelectItem value="https">HTTPS</SelectItem>
                    <SelectItem value="socks5">SOCKS5</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Trust Tier</Label>
                <Select
                  value={form.trust_tier}
                  onValueChange={(v) => setForm({ ...form, trust_tier: v as CreateProxyInput['trust_tier'] })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="mobile_carrier">Mobile Carrier ★★★</SelectItem>
                    <SelectItem value="residential">Residential ★★</SelectItem>
                    <SelectItem value="datacenter">Datacenter ★</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <Label>Host</Label>
                <Input
                  value={form.host}
                  onChange={(e) => setForm({ ...form, host: e.target.value })}
                  placeholder="proxy.example.com"
                />
              </div>
              <div>
                <Label>Port</Label>
                <Input
                  type="number"
                  value={form.port}
                  onChange={(e) => setForm({ ...form, port: parseInt(e.target.value) || 3128 })}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Username (optional)</Label>
                <Input
                  value={form.username ?? ''}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                />
              </div>
              <div>
                <Label>Password (optional)</Label>
                <Input
                  type="password"
                  value={form.password ?? ''}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Country</Label>
                <Input
                  value={form.geo_country}
                  onChange={(e) => setForm({ ...form, geo_country: e.target.value })}
                  placeholder="IN"
                />
              </div>
              <div>
                <Label>City</Label>
                <Input
                  value={form.geo_city}
                  onChange={(e) => setForm({ ...form, geo_city: e.target.value })}
                  placeholder="Hyderabad"
                />
              </div>
            </div>
            <div>
              <Label>Carrier (optional)</Label>
              <Input
                value={form.carrier ?? ''}
                onChange={(e) => setForm({ ...form, carrier: e.target.value })}
                placeholder="Jio / Airtel / Vi"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button
              onClick={() => createMutation.mutate(form)}
              disabled={!form.host || !form.geo_city || createMutation.isPending}
            >
              {createMutation.isPending ? 'Adding…' : 'Add Proxy'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
