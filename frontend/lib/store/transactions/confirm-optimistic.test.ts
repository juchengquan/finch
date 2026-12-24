// The optimistic half of confirming (#1044): the rows the store shows as
// confirmed before the server answers are the rows the server confirms, in every
// ledger. Each case runs the store action on the projected ledger and the same
// action on that ledger's database, and compares the two.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { finchAnswer } from '@/lib/answer.fixtures';
import { applyMutation } from '@/backend/db/mutate';
import { seededDb } from '@/backend/db/core/test-utils';
import { projectState } from '@/backend/db/state';
import type { Exec } from '@/backend/db/core/repo';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';

const g = globalThis as { window?: EventTarget };
let realFetch: typeof fetch;
let before: ReturnType<typeof useFinanceStore.getState>;
let calls: { action: string; args: Record<string, unknown> }[];

beforeEach(() => {
  before = useFinanceStore.getState();
  realFetch = globalThis.fetch;
  g.window = new EventTarget();
  calls = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)));
    return finchAnswer('{}', { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  delete g.window;
  globalThis.fetch = realFetch;
  useFinanceStore.setState(before, true);
});

const transactions = async (exec: Exec) => (await projectState(exec)).transactions as Tx[];
/** What confirming decides about a row: its status, and the merchant it shows. */
const view = (rows: Tx[]) =>
  Object.fromEntries(rows.map((t) => [t.id, `${t.pending ? 'pending' : 'confirmed'} · ${t.merchant} · ${t.counterpartyId ?? '-'}`]));

/** Two pending pairs (one dated later), an ordinary pending row in each ledger,
 *  and a pending transfer inside one ledger. */
async function ledger(): Promise<{ exec: Exec; rows: Tx[]; half: (account: string, date: string) => Tx; leg: Tx }> {
  const { exec } = await seededDb();
  for (const date of ['2026-05-20', '2026-06-20']) {
    await applyMutation(exec, 'createInterledgerTransfer', {
      fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 100, toAmount: 134.1, date, status: 'pending',
    });
  }
  for (const [ledgerId, accountId] of [['personal', 'cc'], ['family', 'f-visa']]) {
    await applyMutation(exec, 'addTransaction', {
      ledgerId, accountId, amount: -10, merchant: `Lunch ${ledgerId}`, date: '2026-05-20', status: 'pending', skipRules: true,
    });
  }
  await applyMutation(exec, 'createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 40, date: '2026-05-20' });
  const [xfer] = await exec("SELECT id FROM entries WHERE kind = 'transfer' ORDER BY rowid DESC LIMIT 1");
  await applyMutation(exec, 'updateTransaction', { id: String(xfer.id), patch: { status: 'pending' } });
  const rows = await transactions(exec);
  return {
    exec,
    rows,
    half: (account, date) => rows.find((t) => t.kind === 'interledger' && t.account === account && t.date === date)!,
    leg: rows.find((t) => t.entryId === String(xfer.id))!,
  };
}

/** Run `act` on the store, then what it sent on the database: same rows. */
async function expectSameAsServer(exec: Exec, rows: Tx[], act: () => void): Promise<Tx[]> {
  useFinanceStore.setState({ transactions: rows });
  act();
  const shown = useFinanceStore.getState().transactions;
  await new Promise((r) => setTimeout(r, 10));
  expect(calls).toHaveLength(1);
  await applyMutation(exec, calls[0].action, calls[0].args);
  expect(view(shown)).toEqual(view(await transactions(exec)));
  return shown;
}
const pendingIn = (rows: Tx[]) => rows.filter((t) => t.pending && t.kind === 'interledger').map((t) => `${t.ledgerId} ${t.date}`).sort();

const LATER = ['family 2026-06-20', 'personal 2026-06-20'];

for (const account of ['chk', 'f-dbs']) {
  test(`confirmPending on the ${account} half flips both, as the server does`, async () => {
    const { exec, rows, half } = await ledger();
    const shown = await expectSameAsServer(exec, rows, () =>
      useFinanceStore.getState().confirmPending(half(account, '2026-05-20').id));
    expect(pendingIn(shown)).toEqual(LATER);
  });

  test(`confirmPendingWithMatch on the ${account} half flips both and names only that one`, async () => {
    const { exec, rows, half } = await ledger();
    useFinanceStore.setState({ counterparties: (await projectState(exec)).counterparties as never });
    const shown = await expectSameAsServer(exec, rows, () =>
      useFinanceStore.getState().confirmPendingWithMatch(half(account, '2026-05-20').id, { kind: 'existing', id: 'cp-05' }));
    expect(pendingIn(shown)).toEqual(LATER);
    expect(shown.filter((t) => t.kind === 'interledger' && t.counterpartyId === 'cp-05')).toHaveLength(1);
  });
}

for (const ledgerId of ['personal', 'family']) {
  test(`confirmAllPending in ${ledgerId} with a day flips the due pair in both ledgers`, async () => {
    const { exec, rows } = await ledger();
    const shown = await expectSameAsServer(exec, rows, () =>
      useFinanceStore.getState().confirmAllPending(ledgerId, '2026-05-25'));
    expect(pendingIn(shown)).toEqual(LATER);
    const other = ledgerId === 'personal' ? 'family' : 'personal';
    expect(shown.find((t) => t.merchant === `Lunch ${other}`)!.pending).toBe(true);
  });

  test(`confirmAllPending in ${ledgerId} without one flips both pairs`, async () => {
    const { exec, rows } = await ledger();
    const shown = await expectSameAsServer(exec, rows, () =>
      useFinanceStore.getState().confirmAllPending(ledgerId));
    expect(pendingIn(shown)).toEqual([]);
  });
}

test('confirmPendingWithMatch names every leg of the entry, as the server does', async () => {
  const { exec, rows, leg } = await ledger();
  useFinanceStore.setState({ counterparties: (await projectState(exec)).counterparties as never });
  const shown = await expectSameAsServer(exec, rows, () =>
    useFinanceStore.getState().confirmPendingWithMatch(leg.id, { kind: 'existing', id: 'cp-05' }));
  expect(shown.filter((t) => t.entryId === leg.entryId).map((t) => t.counterpartyId)).toEqual(['cp-05', 'cp-05']);
});

// The server puts the merchant on a pending row only.
for (const [name, resolution] of [
  ['an existing merchant', { kind: 'existing', id: 'cp-05' }],
  ['a new merchant', { kind: 'new', name: 'Wise' }],
] as const) {
  test(`confirmPendingWithMatch with ${name} leaves a row that is already confirmed as it was`, async () => {
    for (const pick of ['half', 'row', 'transfer'] as const) {
      calls = [];
      const { exec, rows: before, half, leg } = await ledger();
      const target = pick === 'half' ? half('chk', '2026-05-20')
        : pick === 'transfer' ? leg : before.find((t) => t.merchant === 'Lunch personal')!;
      await exec("UPDATE entries SET status = 'confirmed' WHERE id = ?", [target.entryId!]);
      const rows = await transactions(exec);
      useFinanceStore.setState({ counterparties: (await projectState(exec)).counterparties as never });

      const shown = await expectSameAsServer(exec, rows, () =>
        useFinanceStore.getState().confirmPendingWithMatch(target.id, resolution));

      expect(shown.find((t) => t.id === target.id)!.merchant).toBe(target.merchant);
      // The half still pending is confirmed all the same.
      if (pick === 'half') expect(pendingIn(shown)).toEqual(LATER);
    }
  });
}

test('an ordinary row, and an ordinary transfer, flip only themselves', async () => {
  for (const pick of ['row', 'transfer'] as const) {
    calls = [];
    const { exec, rows, leg } = await ledger();
    const target = pick === 'transfer' ? leg : rows.find((t) => t.merchant === 'Lunch personal')!;
    const shown = await expectSameAsServer(exec, rows, () => useFinanceStore.getState().confirmPending(target.id));
    const flipped = shown.filter((t) => !t.pending && rows.find((r) => r.id === t.id)!.pending);
    expect(flipped).toHaveLength(pick === 'transfer' ? 2 : 1);
    expect(pendingIn(shown)).toHaveLength(4);
  }
});
