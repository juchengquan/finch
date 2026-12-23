'use client';

import { useSyncExternalStore } from 'react';
import { localNow, localToday } from '@/shared/local-today';

// Re-check once a minute, so a page left open past midnight moves to the new day.
// One timer however many rows ask.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  timer ??= setInterval(() => listeners.forEach((l) => l()), 60_000);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
};

/** The user's local date (YYYY-MM-DD), or null while rendering on the server and
 *  during hydration — the server's clock and time zone aren't the user's, and
 *  reading the clock there would make the two renders disagree. Callers fall back
 *  to something deterministic for that first paint. */
export function useToday(): string | null {
  return useSyncExternalStore(subscribe, localToday, () => null);
}

/** The user's local date and time to the minute (YYYY-MM-DD HH:MM), null as above. */
export function useNow(): string | null {
  return useSyncExternalStore(subscribe, localNow, () => null);
}
