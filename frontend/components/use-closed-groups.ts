'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';

// Which foldable groups the user has closed, remembered on this device for each
// page and ledger, as the native app does (`AccountGroupCollapse`): never in the
// ledger. The closed ones are stored, so a new group starts open.

const listeners = new Set<() => void>();
/** Stands in for storage that refuses a write: the choice lasts until a reload. */
const unsaved = new Map<string, string>();

function read(key: string): string {
  const held = unsaved.get(key);
  if (held !== undefined) return held;
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value);
  }
  for (const cb of listeners) cb();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  window.addEventListener('storage', cb); // another tab
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', cb);
  };
}

function parse(raw: string): string[] {
  try {
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Pass the result to GroupCard: `open={isOpen(id)} onOpenChange={(o) => setOpen(id, o)}`. */
export function useClosedGroups(page: 'accounts', ledgerId: string) {
  const key = `finch.${page}.closedGroups.${ledgerId}`;
  const raw = useSyncExternalStore(subscribe, () => read(key), () => '');
  const closed = useMemo(() => new Set(parse(raw)), [raw]);
  const setOpen = useCallback((id: string, open: boolean) => {
    const others = parse(read(key)).filter((other) => other !== id);
    write(key, JSON.stringify(open ? others : [...others, id]));
  }, [key]);
  return { isOpen: (id: string) => !closed.has(id), setOpen };
}
