'use client';

import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../../components/ui/dialog';
import { Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/use-toast';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { Plus, Trash2, Calendar, Sparkles, Loader2, List, ChevronLeft, ChevronRight, AlertTriangle, Upload, Image, Film, FolderOpen, X, Check } from 'lucide-react';
import { StatusBadge } from '../../components/StatusBadge';
import type { CreatePostInput } from '@ghoststack/shared';

async function generateCaptionsWithAI(
  topic: string,
  _platform: string,
  _apiKey: string
): Promise<string[]> {
  // Use the backend proxy at /api/posts/atomize-caption so the user's
  // Anthropic key never touches the browser AND we avoid the CORS block
  // that prevents calling api.anthropic.com directly.
  const result = await api.posts.atomizeCaption(topic, 4);
  return result.variants;
}

const POST_TYPE_OPTIONS = [
  { value: 'feed', label: 'Feed Post (Image)' },
  { value: 'reel', label: 'Reel (Video)' },
  { value: 'story', label: 'Story' },
  { value: 'short', label: 'YouTube Short' },
  { value: 'video', label: 'YouTube Video' },
];

const STATUS_COLORS: Record<string, string> = {
  scheduled: 'bg-blue-500/10 text-blue-600 border-blue-500/30',
  queued: 'bg-purple-500/10 text-purple-600 border-purple-500/30',
  posting: 'bg-yellow-500/10 text-yellow-600 border-yellow-500/30',
  posted: 'bg-green-500/10 text-green-600 border-green-500/30',
  failed: 'bg-red-500/10 text-red-600 border-red-500/30',
  blocked: 'bg-orange-500/10 text-orange-600 border-orange-500/30',
};

const POST_TYPE_COLORS: Record<string, string> = {
  feed: 'bg-blue-500',
  reel: 'bg-purple-500',
  story: 'bg-pink-500',
  short: 'bg-red-500',
  video: 'bg-orange-500',
};

function CalendarView({
  posts,
  profiles,
  month,
  year,
  onPrev,
  onNext,
  onDelete,
  onReschedule,
}: {
  posts: { id: string; profile_id: string; post_type: string; status: string; scheduled_at: string; caption?: string; title?: string }[];
  profiles: { id: string; name: string }[];
  month: number;
  year: number;
  onPrev: () => void;
  onNext: () => void;
  onDelete: (id: string) => void;
  onReschedule: (id: string, newScheduledAt: string) => void;
}) {
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthName = new Date(year, month, 1).toLocaleString('default', { month: 'long', year: 'numeric' });
  const cells: (number | null)[] = [...Array(firstDay).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  while (cells.length % 7 !== 0) cells.push(null);

  const postsByDay = new Map<number, typeof posts>();
  for (const p of posts) {
    const d = new Date(p.scheduled_at);
    if (d.getMonth() === month && d.getFullYear() === year) {
      const day = d.getDate();
      if (!postsByDay.has(day)) postsByDay.set(day, []);
      postsByDay.get(day)!.push(p);
    }
  }

  const today = new Date();

  function handleDrop(day: number) {
    if (!draggedId) return;
    const post = posts.find((p) => p.id === draggedId);
    if (!post) return;
    // Keep the original time, move to the new date
    const orig = new Date(post.scheduled_at);
    const newDate = new Date(year, month, day, orig.getHours(), orig.getMinutes(), 0);
    onReschedule(draggedId, newDate.toISOString());
    setDraggedId(null);
    setDropTarget(null);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <Button variant="ghost" size="icon" onClick={onPrev}><ChevronLeft className="h-4 w-4" /></Button>
        <span className="font-semibold text-sm">{monthName}</span>
        <Button variant="ghost" size="icon" onClick={onNext}><ChevronRight className="h-4 w-4" /></Button>
      </div>
      <div className="grid grid-cols-7 text-center text-xs text-muted-foreground font-medium pb-1">
        {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((d) => <div key={d}>{d}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-px bg-border rounded-md overflow-hidden border border-border">
        {cells.map((day, idx) => {
          const isToday = day !== null && today.getDate() === day && today.getMonth() === month && today.getFullYear() === year;
          const dayPosts = day ? (postsByDay.get(day) ?? []) : [];
          const isDropTarget = day !== null && dropTarget === day;
          return (
            <div
              key={idx}
              className={`min-h-[80px] bg-background p-1 transition-colors ${!day ? 'bg-muted/30' : ''} ${isDropTarget ? 'bg-primary/10 ring-1 ring-inset ring-primary/40' : ''}`}
              onDragOver={(e) => { if (day) { e.preventDefault(); setDropTarget(day); } }}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(e) => { e.preventDefault(); if (day) handleDrop(day); }}
            >
              {day && (
                <>
                  <span className={`text-xs font-medium inline-flex items-center justify-center w-5 h-5 rounded-full ${isToday ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
                    {day}
                  </span>
                  <div className="mt-1 space-y-0.5">
                    {dayPosts.slice(0, 3).map((p) => {
                      const profile = profiles.find((pr) => pr.id === p.profile_id);
                      const canDrag = ['scheduled', 'draft'].includes(p.status);
                      return (
                        <div
                          key={p.id}
                          draggable={canDrag}
                          onDragStart={() => canDrag && setDraggedId(p.id)}
                          onDragEnd={() => { setDraggedId(null); setDropTarget(null); }}
                          className={`flex items-center gap-1 rounded px-1 py-0.5 text-white text-[10px] leading-tight group ${POST_TYPE_COLORS[p.post_type] ?? 'bg-gray-500'} ${p.status === 'posted' ? 'opacity-60' : ''} ${canDrag ? 'cursor-grab active:cursor-grabbing' : ''} ${draggedId === p.id ? 'opacity-40' : ''}`}
                          title={`${profile?.name ?? ''} · ${p.post_type} · ${p.caption ?? p.title ?? ''}${canDrag ? ' (drag to reschedule)' : ''}`}
                        >
                          <span className="truncate flex-1">{profile?.name?.slice(0, 8) ?? '?'}</span>
                          {canDrag && (
                            <button
                              type="button"
                              className="opacity-0 group-hover:opacity-100 shrink-0"
                              onClick={(e) => { e.stopPropagation(); onDelete(p.id); }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {dayPosts.length > 3 && (
                      <span className="text-[10px] text-muted-foreground px-1">+{dayPosts.length - 3} more</span>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2 pt-1">
        {Object.entries(POST_TYPE_COLORS).map(([type, color]) => (
          <span key={type} className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className={`inline-block w-2 h-2 rounded-full ${color}`} />
            {type}
          </span>
        ))}
        {draggedId && (
          <span className="text-xs text-primary font-medium ml-auto">Drop on a day to reschedule</span>
        )}
      </div>
    </div>
  );
}

// ── Media Picker ─────────────────────────────────────────────────────────────

interface MediaFile {
  filename: string;
  mime_type: string;
  size_human: string;
  server_path: string;
  url: string;
  uploaded_at: string;
}

function MediaPicker({
  selected,
  onSelect,
}: {
  selected: string[];
  onSelect: (paths: string[]) => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [showBrowser, setShowBrowser] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const { data: mediaData, isLoading: mediaLoading } = useQuery({
    queryKey: ['media'],
    queryFn: api.media.list,
    enabled: showBrowser,
  });

  const deleteMutation = useMutation({
    mutationFn: (filename: string) => api.media.delete(filename),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['media'] }); },
  });

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const file = files[0];
    setUploadProgress(0);
    try {
      const result = await api.media.upload(file, (pct) => setUploadProgress(pct));
      onSelect([...selected, result.server_path]);
      qc.invalidateQueries({ queryKey: ['media'] });
      toast({ title: 'Uploaded', description: result.filename });
    } catch (e: unknown) {
      toast({ title: 'Upload failed', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setUploadProgress(null);
    }
  }

  const files: MediaFile[] = (mediaData?.files ?? []) as MediaFile[];

  return (
    <div className="space-y-2">
      <Label>Media Files</Label>

      {/* Drop zone */}
      <div
        className={`relative border-2 border-dashed rounded-lg p-4 text-center transition-colors cursor-pointer ${isDragging ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50'}`}
        onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => { e.preventDefault(); setIsDragging(false); handleFiles(e.dataTransfer.files); }}
        onClick={() => document.getElementById('media-file-input')?.click()}
      >
        <input
          id="media-file-input"
          type="file"
          className="hidden"
          aria-label="Upload media file"
          title="Upload media file"
          accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm"
          onChange={(e) => handleFiles(e.target.files)}
        />
        {uploadProgress !== null ? (
          <div className="space-y-2">
            <Loader2 className="h-5 w-5 animate-spin mx-auto text-primary" />
            <p className="text-sm text-muted-foreground">Uploading… {uploadProgress}%</p>
            <progress
              className="w-full h-1.5 rounded-full [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary"
              aria-label="Upload progress"
              value={uploadProgress ?? 0}
              max={100}
            />
          </div>
        ) : (
          <div className="space-y-1">
            <Upload className="h-6 w-6 mx-auto text-muted-foreground" />
            <p className="text-sm text-muted-foreground">Drop a file here or click to upload</p>
            <p className="text-xs text-muted-foreground/60">JPG, PNG, GIF, WebP, MP4, MOV, WebM</p>
          </div>
        )}
      </div>

      {/* Browse existing files */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full text-xs"
        onClick={() => setShowBrowser(!showBrowser)}
      >
        <FolderOpen className="h-3.5 w-3.5 mr-1.5" />
        {showBrowser ? 'Hide Library' : 'Browse Library'}
        {files.length > 0 && <Badge variant="secondary" className="ml-1.5 text-xs py-0 px-1">{files.length}</Badge>}
      </Button>

      {/* File browser */}
      {showBrowser && (
        <div className="border rounded-lg overflow-hidden">
          {mediaLoading ? (
            <div className="p-4 space-y-2">
              {[1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
            </div>
          ) : files.length === 0 ? (
            <p className="text-sm text-center text-muted-foreground p-6">No files uploaded yet.</p>
          ) : (
            <div className="divide-y max-h-56 overflow-y-auto">
              {files.map((f) => {
                const isVideo = f.mime_type.startsWith('video/');
                const isSelected = selected.includes(f.server_path);
                return (
                  <div
                    key={f.filename}
                    className={`flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-muted/60 transition-colors ${isSelected ? 'bg-primary/5' : ''}`}
                    onClick={() => {
                      if (isSelected) {
                        onSelect(selected.filter((p) => p !== f.server_path));
                      } else {
                        onSelect([...selected, f.server_path]);
                      }
                    }}
                  >
                    <div className="shrink-0 text-muted-foreground">
                      {isVideo ? <Film className="h-4 w-4" /> : <Image className="h-4 w-4" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium truncate">{f.filename}</p>
                      <p className="text-xs text-muted-foreground">{f.size_human}</p>
                    </div>
                    {isSelected && <Check className="h-4 w-4 text-primary shrink-0" />}
                    <button
                      type="button"
                      title={`Delete ${f.filename}`}
                      aria-label={`Delete ${f.filename}`}
                      className="shrink-0 p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                      onClick={(e) => { e.stopPropagation(); deleteMutation.mutate(f.filename); }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Selected files summary */}
      {selected.length > 0 && (
        <div className="space-y-1">
          {selected.map((p, i) => (
            <div key={i} className="flex items-center gap-2 text-xs bg-muted/50 rounded px-2 py-1.5">
              <span className="flex-1 truncate font-mono text-muted-foreground">{p.split(/[/\\]/).pop()}</span>
              <button
                type="button"
                title="Remove file"
                aria-label="Remove file"
                onClick={() => onSelect(selected.filter((_, j) => j !== i))}
              >
                <X className="h-3 w-3 text-muted-foreground hover:text-destructive" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function SchedulerPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedProfileId, setSelectedProfileId] = useState<string>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [viewMode, setViewMode] = useState<'table' | 'calendar'>('table');
  const now = new Date();
  const [calMonth, setCalMonth] = useState(now.getMonth());
  const [calYear, setCalYear] = useState(now.getFullYear());
  const [form, setForm] = useState<Partial<CreatePostInput>>({
    post_type: 'feed',
    media_paths: [],
    hashtags: [],
    tags: [],
  });
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiCaptions, setAiCaptions] = useState<string[]>([]);
  const [aiTopic, setAiTopic] = useState('');

  const { data: profiles = [] } = useQuery({
    queryKey: ['profiles'],
    queryFn: api.profiles.list,
  });

  // P1-43: if the selected profile no longer exists (deleted in another tab,
  // or just deleted in this session), fall back to 'all'. Without this, the
  // scheduler keeps querying posts for the dead id, the create form posts
  // to a non-existent profile (orchestrator 500 / FK violation), and the
  // credentials cache holds decrypted data for a profile the user thinks is gone.
  useEffect(() => {
    if (selectedProfileId === 'all') return;
    if (profiles.length === 0) return;
    const stillExists = profiles.some((p) => p.id === selectedProfileId);
    if (!stillExists) {
      setSelectedProfileId('all');
      qc.removeQueries({ queryKey: ['credentials', selectedProfileId] });
      qc.removeQueries({ queryKey: ['posts', selectedProfileId] });
    }
  }, [profiles, selectedProfileId, qc]);

  const { data: posts = [], isLoading } = useQuery({
    queryKey: ['posts', selectedProfileId],
    queryFn: selectedProfileId !== 'all' ? () => api.posts.listByProfile(selectedProfileId) : api.posts.listAll,
    refetchInterval: 15000,
  });

  const createMutation = useMutation({
    mutationFn: (data: CreatePostInput) => api.posts.create(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['posts'] });
      setShowCreate(false);
      toast({ title: 'Post scheduled' });
    },
    onError: (err: Error) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const deleteMutation = useMutation({
    mutationFn: api.posts.delete,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['posts'] });
      toast({ title: 'Post cancelled' });
    },
  });

  const rescheduleMutation = useMutation({
    mutationFn: ({ id, scheduledAt }: { id: string; scheduledAt: string }) =>
      api.posts.reschedule(id, scheduledAt),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['posts'] });
      toast({ title: 'Post rescheduled' });
    },
    onError: (err: Error) => toast({ title: 'Reschedule failed', description: err.message, variant: 'destructive' }),
  });

  const scheduledCount = posts.filter((p) => p.status === 'scheduled' || p.status === 'queued').length;
  const postedCount = posts.filter((p) => p.status === 'posted').length;

  const selectedProfile = profiles.find((p) => p.id === form.profile_id);
  const POSTING_ALLOWED_PHASES = ['day8_14', 'ready'];
  const STORY_ONLY_PHASES = ['day4_7'];
  const warmupBlocked = selectedProfile && !POSTING_ALLOWED_PHASES.includes(selectedProfile.warmup_phase);
  const warmupStoryOnly = selectedProfile && STORY_ONLY_PHASES.includes(selectedProfile.warmup_phase);
  const selectedPostType = form.post_type ?? 'feed';
  const warmupWillReject = warmupBlocked && !(warmupStoryOnly && selectedPostType === 'story');

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Scheduler</h1>
        <div className="flex items-center gap-2">
          <div className="flex border rounded-md overflow-hidden">
            <Button
              variant={viewMode === 'table' ? 'default' : 'ghost'}
              size="sm"
              className="rounded-none h-8 px-3"
              onClick={() => setViewMode('table')}
            >
              <List className="h-3.5 w-3.5 mr-1" /> List
            </Button>
            <Button
              variant={viewMode === 'calendar' ? 'default' : 'ghost'}
              size="sm"
              className="rounded-none h-8 px-3"
              onClick={() => setViewMode('calendar')}
            >
              <Calendar className="h-3.5 w-3.5 mr-1" /> Calendar
            </Button>
          </div>
          <Button onClick={() => setShowCreate(true)}>
            <Plus className="h-4 w-4 mr-2" /> Schedule Post
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Scheduled', value: scheduledCount },
          { label: 'Posted', value: postedCount },
          { label: 'Failed', value: posts.filter((p) => p.status === 'failed' || p.status === 'blocked').length },
        ].map(({ label, value }) => (
          <Card key={label}>
            <CardContent className="p-4">
              <p className="text-2xl font-bold">{value}</p>
              <p className="text-sm text-muted-foreground">{label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Profile filter */}
      <div className="flex items-center gap-3">
        <Label className="whitespace-nowrap">Filter by profile:</Label>
        <Select value={selectedProfileId} onValueChange={setSelectedProfileId}>
          <SelectTrigger className="w-64">
            <SelectValue placeholder="All profiles" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All profiles</SelectItem>
            {profiles.map((p) => (
              <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Posts view */}
      {viewMode === 'calendar' ? (
        <Card>
          <CardContent className="p-4">
            {isLoading ? (
              <div className="space-y-3">
                {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}
              </div>
            ) : (
              <CalendarView
                posts={posts}
                profiles={profiles}
                month={calMonth}
                year={calYear}
                onPrev={() => {
                  if (calMonth === 0) { setCalMonth(11); setCalYear(calYear - 1); }
                  else setCalMonth(calMonth - 1);
                }}
                onNext={() => {
                  if (calMonth === 11) { setCalMonth(0); setCalYear(calYear + 1); }
                  else setCalMonth(calMonth + 1);
                }}
                onDelete={(id) => deleteMutation.mutate(id)}
                onReschedule={(id, scheduledAt) => rescheduleMutation.mutate({ id, scheduledAt })}
              />
            )}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="p-6 space-y-3">
                {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
              </div>
            ) : posts.length === 0 ? (
              <div className="p-12 text-center">
                <Calendar className="h-10 w-10 mx-auto mb-3 text-muted-foreground opacity-50" />
                <p className="text-muted-foreground mb-4">No posts scheduled.</p>
                <Button onClick={() => setShowCreate(true)}>
                  <Plus className="h-4 w-4 mr-2" /> Schedule your first post
                </Button>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Profile</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Scheduled</TableHead>
                    <TableHead>Posted</TableHead>
                    <TableHead>Caption</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {posts.map((post) => {
                    const profile = profiles.find((p) => p.id === post.profile_id);
                    return (
                      <TableRow key={post.id}>
                        <TableCell className="font-medium">
                          {profile?.name ?? post.profile_id.slice(0, 8)}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="capitalize text-xs">{post.post_type}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={`text-xs border ${STATUS_COLORS[post.status] ?? ''}`}
                          >
                            {post.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm">
                          {new Date(post.scheduled_at).toLocaleString()}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {post.posted_at ? new Date(post.posted_at).toLocaleString() : '—'}
                        </TableCell>
                        <TableCell className="max-w-xs">
                          <p className="text-sm truncate text-muted-foreground">
                            {post.caption ?? post.title ?? '—'}
                          </p>
                        </TableCell>
                        <TableCell className="text-right">
                          {['scheduled', 'draft'].includes(post.status) && (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="text-destructive hover:text-destructive"
                              onClick={() => deleteMutation.mutate(post.id)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Schedule post dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Schedule Post</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Profile</Label>
              <Select
                value={form.profile_id ?? 'none'}
                onValueChange={(v) => setForm({ ...form, profile_id: v === 'none' ? undefined : v })}
              >
                <SelectTrigger><SelectValue placeholder="Select profile" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" disabled>Select a profile…</SelectItem>
                  {profiles.map((p) => {
                    const ready = POSTING_ALLOWED_PHASES.includes(p.warmup_phase);
                    const storyOnly = STORY_ONLY_PHASES.includes(p.warmup_phase);
                    return (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} ({p.platform})
                        {!ready && !storyOnly && ` — ⚠ ${p.warmup_phase}`}
                        {storyOnly && ` — story only (${p.warmup_phase})`}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Post Type</Label>
              <Select
                value={form.post_type}
                onValueChange={(v) => setForm({ ...form, post_type: v as CreatePostInput['post_type'] })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {POST_TYPE_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Scheduled At</Label>
              <Input
                type="datetime-local"
                value={form.scheduled_at
                  ? (() => { const d = new Date(form.scheduled_at); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); })()
                  : ''}
                onChange={(e) => setForm({ ...form, scheduled_at: e.target.value ? new Date(e.target.value).toISOString() : undefined })}
              />
            </div>
            <MediaPicker
              selected={form.media_paths ?? []}
              onSelect={(paths) => setForm({ ...form, media_paths: paths })}
            />
            {['feed', 'reel', 'story'].includes(form.post_type ?? '') && (
              <>
                <div>
                  <Label>Caption</Label>
                  <textarea
                    className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={form.caption ?? ''}
                    onChange={(e) => setForm({ ...form, caption: e.target.value })}
                    placeholder="Your caption here..."
                  />
                  {/* AI Caption Generation */}
                  <div className="mt-2 space-y-2">
                    <div className="flex gap-2">
                      <Input
                        className="text-xs h-8"
                        value={aiTopic}
                        onChange={(e) => setAiTopic(e.target.value)}
                        placeholder="Topic for AI (e.g. 'morning coffee ritual')"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 shrink-0 text-xs"
                        disabled={aiGenerating || !aiTopic.trim()}
                        onClick={async () => {
                          const key = typeof window !== 'undefined' ? localStorage.getItem('gs_claude_key') ?? '' : '';
                          if (!key) {
                            toast({ title: 'No Claude key', description: 'Add your Claude API key in Settings.', variant: 'destructive' });
                            return;
                          }
                          setAiGenerating(true);
                          setAiCaptions([]);
                          try {
                            const captions = await generateCaptionsWithAI(aiTopic, form.post_type ?? 'feed', key);
                            setAiCaptions(captions);
                          } catch (e: unknown) {
                            toast({ title: 'AI failed', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
                          } finally {
                            setAiGenerating(false);
                          }
                        }}
                      >
                        {aiGenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                        <span className="ml-1">Generate</span>
                      </Button>
                    </div>
                    {aiCaptions.length > 0 && (
                      <div className="space-y-1">
                        {aiCaptions.map((c, i) => (
                          <button
                            key={i}
                            type="button"
                            className="w-full text-left text-xs p-2 rounded border border-border hover:bg-muted transition-colors"
                            onClick={() => { setForm({ ...form, caption: c }); setAiCaptions([]); }}
                          >
                            {c}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <div>
                  <Label>Hashtags (comma separated, max 30)</Label>
                  <Input
                    value={(form.hashtags ?? []).join(', ')}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        hashtags: e.target.value.split(',').map((h) => h.trim().replace(/^#/, '')).filter(Boolean),
                      })
                    }
                    placeholder="reels, trending, india"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {(form.hashtags ?? []).length}/30 hashtags
                  </p>
                </div>
              </>
            )}
            {['video', 'short'].includes(form.post_type ?? '') && (
              <>
                <div>
                  <Label>Title</Label>
                  <Input
                    value={form.title ?? ''}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    maxLength={100}
                  />
                </div>
                <div>
                  <Label htmlFor="post-description">Description</Label>
                  <textarea
                    id="post-description"
                    className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    placeholder="Video description…"
                    title="Video description"
                    value={form.description ?? ''}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                  />
                </div>
                <div>
                  <Label>Tags (comma separated)</Label>
                  <Input
                    value={(form.tags ?? []).join(', ')}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean),
                      })
                    }
                  />
                </div>
              </>
            )}
          </div>
          {/* Warmup gate warning */}
          {warmupWillReject && (
            <div className="flex items-start gap-2 p-3 rounded border border-yellow-500/40 bg-yellow-500/5 text-xs">
              <AlertTriangle className="h-4 w-4 text-yellow-600 mt-0.5 shrink-0" />
              <div>
                <p className="font-medium text-yellow-700">Profile not ready for this post type</p>
                <p className="text-yellow-600/80 mt-0.5">
                  {selectedProfile?.name} is in <strong>{selectedProfile?.warmup_phase}</strong> phase.
                  {warmupStoryOnly
                    ? ' Only Stories are allowed in day4_7 — select a different post type.'
                    : ' Feed posts, Reels, and Videos require day8_14 or ready phase. The server will reject this.'}
                </p>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button
              onClick={() => {
                if (!form.profile_id || !form.scheduled_at || !form.media_paths?.length) {
                  toast({ title: 'Missing fields', description: 'Profile, date, and media path are required.', variant: 'destructive' });
                  return;
                }
                if ((form.hashtags ?? []).length > 30) {
                  toast({ title: 'Too many hashtags', description: 'Maximum 30 hashtags allowed.', variant: 'destructive' });
                  return;
                }
                createMutation.mutate(form as CreatePostInput);
              }}
              disabled={createMutation.isPending || !!warmupWillReject}
            >
              {createMutation.isPending ? 'Scheduling…' : 'Schedule'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
