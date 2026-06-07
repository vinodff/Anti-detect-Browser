'use client';

import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/use-toast';
import { Upload, Trash2, Image, Film, RefreshCw, HardDrive } from 'lucide-react';

interface MediaFile {
  filename: string;
  mime_type: string;
  size_bytes: number;
  size_human: string;
  path: string;
  server_path: string;
  url: string;
  uploaded_at: string;
}

export default function MediaPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [previewFile, setPreviewFile] = useState<MediaFile | null>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['media'],
    queryFn: api.media.list,
    refetchInterval: 0,
  });

  const deleteMutation = useMutation({
    mutationFn: (filename: string) => api.media.delete(filename),
    onSuccess: (_, filename) => {
      qc.invalidateQueries({ queryKey: ['media'] });
      if (previewFile?.filename === filename) setPreviewFile(null);
      toast({ title: 'Deleted' });
    },
    onError: () => toast({ title: 'Delete failed', variant: 'destructive' }),
  });

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setUploadProgress(0);
    let uploaded = 0;
    let failed = 0;
    for (const file of Array.from(files)) {
      try {
        await api.media.upload(file, (pct) => setUploadProgress(pct));
        uploaded++;
      } catch (e: unknown) {
        failed++;
        toast({
          title: `Failed: ${file.name}`,
          description: e instanceof Error ? e.message : 'Upload error',
          variant: 'destructive',
        });
      }
    }
    setUploading(false);
    setUploadProgress(0);
    qc.invalidateQueries({ queryKey: ['media'] });
    if (uploaded > 0) toast({ title: `${uploaded} file${uploaded > 1 ? 's' : ''} uploaded` });
    if (failed > 0) toast({ title: `${failed} upload${failed > 1 ? 's' : ''} failed`, variant: 'destructive' });
  }

  const files: MediaFile[] = (data?.files ?? []) as MediaFile[];
  const totalSize = files.reduce((s, f) => s + f.size_bytes, 0);
  const humanTotal = totalSize < 1024 ** 3
    ? `${(totalSize / 1024 ** 2).toFixed(1)} MB`
    : `${(totalSize / 1024 ** 3).toFixed(2)} GB`;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Media Library</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {files.length} files · {humanTotal} used
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
          <Button onClick={() => fileInputRef.current?.click()} disabled={uploading}>
            <Upload className="h-4 w-4 mr-2" />
            {uploading ? `Uploading ${uploadProgress}%` : 'Upload'}
          </Button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        multiple
        aria-label="Upload media files"
        title="Upload media files"
        accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm"
        onChange={(e) => handleFiles(e.target.files)}
      />

      {/* Drop zone */}
      <div
        className={`border-2 border-dashed rounded-xl p-10 text-center transition-colors ${isDragging ? 'border-primary bg-primary/5' : 'border-border'}`}
        onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => { e.preventDefault(); setIsDragging(false); handleFiles(e.dataTransfer.files); }}
      >
        {uploading ? (
          <div className="space-y-3 max-w-xs mx-auto">
            <Upload className="h-8 w-8 mx-auto text-primary animate-pulse" />
            <p className="text-sm font-medium">Uploading… {uploadProgress}%</p>
            <progress
              className="w-full h-2 rounded-full [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary"
              aria-label="Upload progress"
              value={uploadProgress}
              max={100}
            />
          </div>
        ) : (
          <div className="space-y-2">
            <HardDrive className="h-8 w-8 mx-auto text-muted-foreground" />
            <p className="text-sm font-medium">Drop files here to upload</p>
            <p className="text-xs text-muted-foreground">JPG · PNG · GIF · WebP · MP4 · MOV · WebM — max 500 MB each</p>
          </div>
        )}
      </div>

      {/* File grid */}
      {isLoading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="aspect-square rounded-lg" />
          ))}
        </div>
      ) : files.length === 0 ? (
        <Card>
          <CardContent className="p-12 text-center">
            <Image className="h-10 w-10 mx-auto mb-3 text-muted-foreground opacity-40" />
            <p className="text-muted-foreground">No files uploaded yet.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {files.map((f) => {
            const isVideo = f.mime_type.startsWith('video/');
            const isSelected = previewFile?.filename === f.filename;
            return (
              <div
                key={f.filename}
                className={`group relative rounded-lg border overflow-hidden cursor-pointer transition-all hover:shadow-md ${isSelected ? 'ring-2 ring-primary border-primary' : 'border-border'}`}
                onClick={() => setPreviewFile(isSelected ? null : f)}
              >
                {/* Thumbnail */}
                <div className="aspect-square bg-muted flex items-center justify-center overflow-hidden">
                  {isVideo ? (
                    <Film className="h-10 w-10 text-muted-foreground" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api'}/media/file/${encodeURIComponent(f.filename)}`}
                      alt={f.filename}
                      className="object-cover w-full h-full"
                      loading="lazy"
                    />
                  )}
                </div>

                {/* Info bar */}
                <div className="p-2 bg-background">
                  <p className="text-xs font-medium truncate" title={f.filename}>{f.filename}</p>
                  <div className="flex items-center justify-between mt-0.5">
                    <Badge variant="outline" className="text-[10px] py-0 px-1">
                      {isVideo ? 'video' : 'image'}
                    </Badge>
                    <span className="text-[10px] text-muted-foreground">{f.size_human}</span>
                  </div>
                </div>

                {/* Delete overlay */}
                <button
                  type="button"
                  title={`Delete ${f.filename}`}
                  aria-label={`Delete ${f.filename}`}
                  className="absolute top-1.5 right-1.5 p-1 rounded bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-destructive"
                  onClick={(e) => { e.stopPropagation(); deleteMutation.mutate(f.filename); }}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Preview panel */}
      {previewFile && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium truncate">{previewFile.filename}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="rounded overflow-hidden bg-muted max-h-80 flex items-center justify-center">
              {previewFile.mime_type.startsWith('video/') ? (
                // eslint-disable-next-line jsx-a11y/media-has-caption
                <video
                  controls
                  className="max-h-80 max-w-full"
                  src={`${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api'}/media/file/${encodeURIComponent(previewFile.filename)}`}
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api'}/media/file/${encodeURIComponent(previewFile.filename)}`}
                  alt={previewFile.filename}
                  className="max-h-80 max-w-full object-contain"
                />
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
              <div><span className="font-medium text-foreground">Type:</span> {previewFile.mime_type}</div>
              <div><span className="font-medium text-foreground">Size:</span> {previewFile.size_human}</div>
              <div className="col-span-2"><span className="font-medium text-foreground">Server path:</span> <code className="font-mono bg-muted px-1 rounded text-[10px]">{previewFile.server_path}</code></div>
              <div><span className="font-medium text-foreground">Uploaded:</span> {new Date(previewFile.uploaded_at).toLocaleString()}</div>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="destructive"
                onClick={() => deleteMutation.mutate(previewFile.filename)}
                disabled={deleteMutation.isPending}
              >
                <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
