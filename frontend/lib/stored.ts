// Small choices the browser remembers and the ledger never holds: in
// `localStorage` for this device, in `sessionStorage` for this tab alone.
// components/use-stored.ts is the hook.

export type Area = 'localStorage' | 'sessionStorage';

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

/** The keys that start with `prefix` and hold a value. */
export function storedKeys(area: Area, prefix: string): string[] {
  const held = [...unsaved.keys()].filter((k) => k.startsWith(`${area}:${prefix}`)).map((k) => k.slice(area.length + 1));
  let saved: string[] = [];
  try {
    const store = window[area];
    saved = Array.from({ length: store.length }, (_, i) => store.key(i) ?? '').filter((k) => k.startsWith(prefix));
  } catch {
    /* disabled storage holds nothing */
  }
  return [...new Set([...held, ...saved])].filter((key) => readStored(area, key) !== null);
}
