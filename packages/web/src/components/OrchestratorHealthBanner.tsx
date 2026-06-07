'use client';

import { useQuery } from '@tanstack/react-query';
import { pingOrchestrator } from '../lib/api';
import { AlertCircle } from 'lucide-react';

// Shows a persistent banner when the orchestrator API is unreachable.
// The user otherwise sees only opaque "Failed to fetch" toasts when they
// click something — this surfaces the underlying problem proactively.
export function OrchestratorHealthBanner(): JSX.Element | null {
  const { data: isOnline } = useQuery({
    queryKey: ['orchestrator-health'],
    queryFn: pingOrchestrator,
    refetchInterval: 8000,
    retry: false,
    staleTime: 0,
  });

  if (isOnline !== false) return null;

  return (
    <div className="bg-red-500/15 border-b border-red-500/40 px-4 py-2 flex items-center gap-2 text-sm text-red-700 dark:text-red-300">
      <AlertCircle className="h-4 w-4 shrink-0" />
      <span>
        <strong>Orchestrator unreachable</strong> on{' '}
        <code className="px-1 rounded bg-red-500/20">localhost:3001</code>.
        Start it with{' '}
        <code className="px-1 rounded bg-red-500/20">npm run dev</code> in{' '}
        <code className="px-1 rounded bg-red-500/20">packages/orchestrator</code>.
      </span>
    </div>
  );
}
