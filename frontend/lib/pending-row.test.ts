// Pending-row confirm resolution: a no-match row confirms as a typed new
// merchant, and an ambiguous row uses the candidate the user clicked — never a
// silent top suggestion.

import { test, expect } from 'bun:test';
import type { Match } from '@/lib/matcher/counterparty';
import { pendingConfirmResolution, groupPendingItems } from '@/components/pending-row';
import type { Tx } from '@/lib/store';

const candidate = (id: string, name: string, verified = true) => ({
  id, name, verified, score: 0.8, reason: 'full-token-match' as const,
});

test('a typed name confirms a no-match row as a new merchant', () => {
  const match: Match = { kind: 'none', suggestedName: 'Blue Bottle' };
  expect(pendingConfirmResolution(match, null, '  My Shop  ')).toEqual({ kind: 'new', name: 'My Shop' });
  expect(pendingConfirmResolution(match, null, '')).toBeNull();
  expect(pendingConfirmResolution(match, null, '   ')).toBeNull();
});

test('an ambiguous row confirms with the top candidate until one is clicked', () => {
  const match: Match = {
    kind: 'ambiguous',
    candidates: [candidate('cp-1', 'Coffee'), candidate('cp-2', 'Cafe')],
  };
  expect(pendingConfirmResolution(match, null, ''))
    .toEqual({ kind: 'existing', id: 'cp-1', name: 'Coffee' });
  // Clicking the second candidate resolves to it, not the top suggestion.
  expect(pendingConfirmResolution(match, { kind: 'existing', id: 'cp-2', name: 'Cafe' }, ''))
    .toEqual({ kind: 'existing', id: 'cp-2', name: 'Cafe' });
});

test('a verified or unverified single match resolves to its candidate', () => {
  const verified: Match = { kind: 'verified', candidate: candidate('cp-1', 'Coffee') };
  const unverified: Match = { kind: 'unverified', candidate: candidate('cp-2', 'Cafe', false) };
  expect(pendingConfirmResolution(verified, null, '')).toEqual({ kind: 'existing', id: 'cp-1', name: 'Coffee' });
  expect(pendingConfirmResolution(unverified, null, '')).toEqual({ kind: 'existing', id: 'cp-2', name: 'Cafe' });
});


test('a pending transfer entry renders as one grouped item across its two legs', () => {
  const leg = (over: Partial<Tx>): Tx => ({
    id: 'p', merchant: 'Transfer', category: null, amount: -50, account: 'a1',
    date: '2026-05-25', pending: true, kind: 'transfer', ledgerId: 'personal',
    entryId: 'e-xfer', transferGroupId: 'e-xfer', accountLegCount: 2, ...over,
  });
  const out = leg({ id: 'p-out', account: 'a1', amount: -50 });
  const inn = leg({ id: 'p-in', account: 'a2', amount: 50 });
  const single: Tx = { ...leg({ id: 'p-single' }), kind: 'expense', amount: -12, entryId: 'e-one', transferGroupId: undefined };
  const items = groupPendingItems([out, single, inn]);
  expect(items.map((i) => i.kind)).toEqual(['transfer', 'single']);
  expect(items[0]).toMatchObject({ kind: 'transfer', key: 'transfer:e-xfer' });
  if (items[0].kind === 'transfer') expect(items[0].legs.map((l) => l.id)).toEqual(['p-out', 'p-in']);
  expect(items[1]).toMatchObject({ kind: 'single', key: 'p-single' });
});
