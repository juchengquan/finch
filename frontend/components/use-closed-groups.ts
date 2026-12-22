'use client';

import { useCallback, useMemo } from 'react';
import { useStored } from '@/components/use-stored';
import { readStored, writeStored } from '@/lib/stored';

function parse(raw: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Which foldable groups of a list the user has closed, remembered on this device
 * for each ledger, as the native app does (`AccountGroupCollapse`): never in the
 * ledger. The closed ones are stored, so a new group starts open.
 *
 * `list` names the list ('accounts', 'budgets'). Pass the result to GroupCard:
 * `open={isOpen(id)} onOpenChange={(open) => setOpen(id, open)}`.
 */
export function useClosedGroups(list: string, ledgerId: string) {
  const key = `finch.${list}.closedGroups.${ledgerId}`;
  const [raw] = useStored('localStorage', key);
  const closed = useMemo(() => new Set(parse(raw)), [raw]);
  const setOpen = useCallback((id: string, open: boolean) => {
    const others = parse(readStored('localStorage', key)).filter((other) => other !== id);
    writeStored('localStorage', key, JSON.stringify(open ? others : [...others, id]));
  }, [key]);
  return { isOpen: (id: string) => !closed.has(id), setOpen };
}
