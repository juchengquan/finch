'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { readStored, subscribeStored, writeStored, type Area } from '@/lib/stored';

/**
 * A stored value and its setter; null when unset, and until hydration is over.
 *
 * What is kept outlives the page, so keep only what the user chose or typed, never
 * a figure the app worked out: that has to be read fresh each time. And end it when
 * the thing it is about is gone (see lib/reconcile-session.ts).
 */
export function useStored(area: Area, key: string): [string | null, (value: string | null) => void] {
  const value = useSyncExternalStore(subscribeStored, () => readStored(area, key), () => null);
  const set = useCallback((next: string | null) => writeStored(area, key, next), [area, key]);
  return [value, set];
}
