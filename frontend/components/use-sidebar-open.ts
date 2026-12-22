'use client';

import { useCallback, useSyncExternalStore } from 'react';

// Whether the desktop sidebar is open, remembered on this device (like the
// theme and the language, never in the ledger).

const STORAGE_KEY = 'finch.sidebar';
const listeners = new Set<() => void>();
/** Holds the choice when storage is unavailable, so the button still works. */
let fallback = true;

function read(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === null ? fallback : raw !== 'collapsed';
  } catch {
    return fallback;
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) cb();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', onStorage);
  };
}

/** Open until the user collapses it; the server render assumes open. */
export function useSidebarOpen(): [open: boolean, toggle: () => void] {
  const open = useSyncExternalStore(subscribe, read, () => true);
  const toggle = useCallback(() => {
    const next = !read();
    fallback = next;
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? 'open' : 'collapsed');
    } catch {
      /* disabled storage: the choice lasts until the page is reloaded */
    }
    for (const cb of listeners) cb();
  }, []);
  return [open, toggle];
}
