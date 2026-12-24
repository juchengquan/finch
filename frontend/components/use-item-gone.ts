'use client';

import { useState } from 'react';
import { useGoOn } from '@/components/use-hold-back';

/**
 * For the page of one item (a category, a ledger). True once an item that was on
 * screen is no longer there, deleted here or on another device: the page goes to
 * `listHref`, draw nothing meanwhile. An item that was never there is a stale link,
 * and stays false: say so.
 */
export function useItemGone(id: string, exists: boolean, listHref: string): boolean {
  const [shownId, setShownId] = useState<string | null>(null);
  if (exists && shownId !== id) setShownId(id);
  const gone = !exists && shownId === id;
  useGoOn(gone, listHref);
  return gone;
}
