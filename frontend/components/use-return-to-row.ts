'use client';

import { useEffect } from 'react';
import { readStored, writeStored } from '@/lib/stored';

// Which row of a list was opened last, for this tab. A list whose rows open pages of
// their own is drawn anew when you come back; this puts you where you were.
const KEY = 'finch.openedRow';

/** On the item's page: the row it was opened from is the one with this address. */
export function useOpenedFrom(href: string): void {
  useEffect(() => writeStored('sessionStorage', KEY, href), [href]);
}

/** The id at the end of the last opened row's address, if it is in this list. Read it
 *  while the list is first drawn, to unfold what the row is inside of. */
export function openedRowId(listHref: string): string | null {
  const href = typeof window === 'undefined' ? null : readStored('sessionStorage', KEY);
  return href?.startsWith(`${listHref}/`) ? href.slice(listHref.length + 1) : null;
}

/** In the list: bring the row that was opened last into view, focused, once. */
export function useReturnToRow(listHref: string): void {
  useEffect(() => {
    const id = openedRowId(listHref);
    if (id === null) return;
    writeStored('sessionStorage', KEY, null);
    const row = [...document.querySelectorAll<HTMLElement>('a[href]')].find((a) => a.getAttribute('href')?.endsWith(`${listHref}/${id}`));
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
  }, [listHref]);
}
