'use client';

import { useCallback, useSyncExternalStore } from 'react';

// Small choices the browser remembers and the ledger never holds: in
// `localStorage` for this device, in `sessionStorage` for this tab alone.

type Area = 'localStorage' | 'sessionStorage';

const listeners = new Set<() => void>();
/** Stands in for storage that refuses a write: the value lasts until a reload. */
const unsaved = new Map<string, string | null>();

export function readStored(area: Area, key: string): string | null {
  const held = unsaved.get(`${area}:${key}`);
  if (held !== undefined) return held;
  try {
    return window[area].getItem(key);
  } catch {
    return null;
  }
}

/** Save a value, or forget it with null. */
export function writeStored(area: Area, key: string, value: string | null): void {
  try {
    if (value === null) window[area].removeItem(key);
    else window[area].setItem(key, value);
    unsaved.delete(`${area}:${key}`);
  } catch {
    unsaved.set(`${area}:${key}`, value);
  }
  for (const cb of listeners) cb();
}

export function subscribeStored(cb: () => void): () => void {
  listeners.add(cb);
  window.addEventListener('storage', cb); // another tab, for localStorage
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', cb);
  };
}

/** A stored value and its setter; null when unset, and until hydration is over. */
export function useStored(area: Area, key: string): [string | null, (value: string | null) => void] {
  const value = useSyncExternalStore(subscribeStored, () => readStored(area, key), () => null);
  const set = useCallback((next: string | null) => writeStored(area, key, next), [area, key]);
  return [value, set];
}
