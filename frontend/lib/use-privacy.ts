'use client';

import { useCallback } from 'react';
import { useStored } from '@/components/use-stored';
import { MONEY_MASK } from '@/lib/money-mask';
import { readStored } from '@/lib/stored';

// Privacy mode is a client-only, per-device preference (like saved searches
// and the locale): when on, every money formatter renders a mask instead of
// the figure, so the app can be shown on a train without broadcasting
// balances. Persisted to localStorage — never the DB, never exports.

/** What every masked amount renders as (re-exported from lib/money-mask). */
export { MONEY_MASK };

const STORAGE_KEY = 'finch.privacy';

/** '1' is on; anything else (missing, legacy junk) is off. */
export function parsePrivacyRaw(raw: string | null): boolean {
  return raw === '1';
}

/**
 * The privacy toggle, on lib/stored.ts: a browser that refuses storage keeps the
 * choice until a reload instead of ignoring it. SSR-safe: off until hydration is
 * over, so the first render matches the server's.
 */
export function usePrivacy() {
  const [raw, store] = useStored('localStorage', STORAGE_KEY);
  const setPrivacy = useCallback((on: boolean) => store(on ? '1' : '0'), [store]);
  const toggle = useCallback(() => setPrivacy(!parsePrivacyRaw(readStored('localStorage', STORAGE_KEY))), [setPrivacy]);
  return { privacy: parsePrivacyRaw(raw), setPrivacy, toggle };
}
