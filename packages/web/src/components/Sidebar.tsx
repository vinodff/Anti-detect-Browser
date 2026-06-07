'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  Users,
  Globe,
  Calendar,
  Activity,
  Settings,
  Ghost,
  HardDrive,
} from 'lucide-react';
import { cn } from '../lib/utils';

const navItems = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/profiles', label: 'Profiles', icon: Users },
  { href: '/proxies', label: 'Proxies', icon: Globe },
  { href: '/scheduler', label: 'Scheduler', icon: Calendar },
  { href: '/media', label: 'Media', icon: HardDrive },
  { href: '/health', label: 'Health', icon: Activity },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function Sidebar() {
  const pathname = usePathname();

  return (
    <aside className="w-56 shrink-0 border-r bg-card flex flex-col h-full">
      {/* Logo */}
      <div className="flex items-center gap-2 px-4 py-5 border-b">
        <Ghost className="h-6 w-6 text-primary" />
        <span className="font-bold text-lg tracking-tight">GhostStack</span>
      </div>

      {/* Nav */}
      <nav className="flex-1 p-3 space-y-1">
        {navItems.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className={cn(
              'flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors',
              pathname === href
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
          >
            <Icon className="h-4 w-4" />
            {label}
          </Link>
        ))}
      </nav>

      {/* Version */}
      <div className="p-4 border-t">
        <p className="text-xs text-muted-foreground">GhostStack v1.0</p>
      </div>
    </aside>
  );
}
