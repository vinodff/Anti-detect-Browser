'use client';

import './globals.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '../lib/queryClient';
import { Sidebar } from '../components/Sidebar';
import { Toaster } from '../components/ui/toaster';
import { PinGate } from '../components/PinGate';
import { OrchestratorHealthBanner } from '../components/OrchestratorHealthBanner';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <title>GhostStack</title>
        <meta name="description" content="Self-hosted multi-account manager" />
      </head>
      <body className="bg-background text-foreground">
        <QueryClientProvider client={queryClient}>
          <PinGate>
            <div className="flex flex-col h-screen overflow-hidden">
              <OrchestratorHealthBanner />
              <div className="flex flex-1 overflow-hidden">
                <Sidebar />
                <main className="flex-1 overflow-y-auto p-6">
                  {children}
                </main>
              </div>
            </div>
          </PinGate>
          <Toaster />
        </QueryClientProvider>
      </body>
    </html>
  );
}
