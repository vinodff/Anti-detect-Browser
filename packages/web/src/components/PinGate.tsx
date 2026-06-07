'use client';

import { useState, useEffect, useRef } from 'react';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Lock } from 'lucide-react';

const SESSION_KEY = 'gs_pin_unlocked';
const PIN_KEY = 'gs_dashboard_pin';

export function PinGate({ children }: { children: React.ReactNode }) {
  const [pinRequired, setPinRequired] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const storedPin = localStorage.getItem(PIN_KEY);
    if (!storedPin) return; // no PIN set — bypass gate

    const unlocked = sessionStorage.getItem(SESSION_KEY);
    if (unlocked === 'true') return; // already unlocked this session

    setPinRequired(true);
    setTimeout(() => inputRef.current?.focus(), 100);
  }, []);

  if (!pinRequired) return <>{children}</>;

  function attempt() {
    const storedPin = localStorage.getItem(PIN_KEY);
    if (pinInput === storedPin) {
      sessionStorage.setItem(SESSION_KEY, 'true');
      setPinRequired(false);
    } else {
      setError('Incorrect PIN');
      setPinInput('');
      inputRef.current?.focus();
    }
  }

  return (
    <div className="flex h-screen items-center justify-center bg-background">
      <div className="w-full max-w-xs space-y-6 text-center">
        <div className="flex justify-center">
          <div className="p-4 rounded-full bg-muted">
            <Lock className="h-8 w-8 text-muted-foreground" />
          </div>
        </div>
        <div>
          <h1 className="text-xl font-bold">GhostStack</h1>
          <p className="text-sm text-muted-foreground mt-1">Enter your dashboard PIN to continue</p>
        </div>
        <div className="space-y-3">
          <Input
            ref={inputRef}
            type="password"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={12}
            placeholder="PIN"
            value={pinInput}
            onChange={(e) => { setPinInput(e.target.value); setError(''); }}
            onKeyDown={(e) => e.key === 'Enter' && attempt()}
            className="text-center text-lg tracking-widest"
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <Button className="w-full" onClick={attempt} disabled={!pinInput}>
            Unlock
          </Button>
        </div>
      </div>
    </div>
  );
}
