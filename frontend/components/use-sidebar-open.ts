'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { SIDEBAR_ATTRIBUTE, SIDEBAR_COLLAPSED, SIDEBAR_STORAGE_KEY } from '@/lib/sidebar-state';

const listeners = new Set<() => void>();

const read = () => document.documentElement.getAttribute(SIDEBAR_ATTRIBUTE) !== SIDEBAR_COLLAPSED;

function show(open: boolean): void {
  if (open) document.documentElement.removeAttribute(SIDEBAR_ATTRIBUTE);
  else document.documentElement.setAttribute(SIDEBAR_ATTRIBUTE, SIDEBAR_COLLAPSED);
  for (const cb of listeners) cb();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  // Another tab changed it.
  const onStorage = (e: StorageEvent) => {
    if (e.key === SIDEBAR_STORAGE_KEY) show(e.newValue !== SIDEBAR_COLLAPSED);
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', onStorage);
  };
}

/** Open until the user collapses it (lib/sidebar-state.ts). What it looks like
 *  comes from the attribute; this is for what it says: labels, `aria-expanded`. */
export function useSidebarOpen(): [open: boolean, toggle: () => void] {
  const open = useSyncExternalStore(subscribe, read, () => true);
  const toggle = useCallback(() => {
    const next = !read();
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? 'open' : SIDEBAR_COLLAPSED);
    } catch {
      /* disabled storage: the choice lasts until the page is reloaded */
    }
    show(next);
  }, []);
  return [open, toggle];
}
