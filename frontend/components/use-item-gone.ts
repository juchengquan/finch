'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * For the page of one item (a category, a ledger). True once an item that was on
 * screen is no longer there, deleted here or on another device: the page goes to
 * `listHref`, draw nothing meanwhile. An item that was never there is a stale link,
 * and stays false: say so.
 */
export function useItemGone(id: string, exists: boolean, listHref: string): boolean {
  const router = useRouter();
  const [shownId, setShownId] = useState<string | null>(null);
  if (exists && shownId !== id) setShownId(id);
  const gone = !exists && shownId === id;
  useEffect(() => {
    if (gone) router.replace(listHref);
  }, [gone, router, listHref]);
  return gone;
}
