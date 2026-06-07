import { Badge } from './ui/badge';
import { cn } from '../lib/utils';
import type { ProfileStatus, HealthStatus } from '@ghoststack/shared';

const STATUS_CONFIG: Record<string, { label: string; class: string }> = {
  // Profile statuses
  active:       { label: 'Active',       class: 'bg-green-500/15 text-green-600 border-green-500/30' },
  paused:       { label: 'Paused',       class: 'bg-yellow-500/15 text-yellow-600 border-yellow-500/30' },
  warming:      { label: 'Warming',      class: 'bg-blue-500/15 text-blue-600 border-blue-500/30' },
  quarantined:  { label: 'Quarantined',  class: 'bg-orange-500/15 text-orange-600 border-orange-500/30' },
  banned:       { label: 'Banned',       class: 'bg-red-500/15 text-red-600 border-red-500/30' },
  // Health statuses
  healthy:      { label: '● Healthy',    class: 'bg-green-500/15 text-green-600 border-green-500/30' },
  watch:        { label: '● Watch',      class: 'bg-yellow-500/15 text-yellow-600 border-yellow-500/30' },
  shadowbanned: { label: '● Shadowban',  class: 'bg-red-500/15 text-red-600 border-red-500/30' },
  unknown:      { label: '● Unknown',    class: 'bg-gray-500/15 text-gray-500 border-gray-500/30' },
};

interface Props {
  status: ProfileStatus | HealthStatus | string;
  className?: string;
}

export function StatusBadge({ status, className }: Props) {
  const config = STATUS_CONFIG[status] ?? { label: status, class: 'bg-muted text-muted-foreground' };
  return (
    <Badge
      variant="outline"
      className={cn('text-xs font-medium border', config.class, className)}
    >
      {config.label}
    </Badge>
  );
}
