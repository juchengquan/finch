// What the shared transaction row says: title, second line, and which rows of an
// account show which balance. The rendered row is lib/transaction-row-dom.test.tsx.

import { test, expect, describe } from 'bun:test';
import { generatedTexts, rowAmount, rowTitle, rowDateLabel, rowParts, transferPeers, type RowWords } from '@/lib/transaction-row';
import { freshDb } from '@/backend/db/core/test-utils';
import { applyMutation } from '@/backend/db/mutate';
import { projectState } from '@/backend/db/state';
import { runningBalances, selectTransactions } from '@/shared/select';
import { effectiveCategory } from '@/lib/category-style';
import { DEFAULT_CATEGORY_HEX } from '@/lib/colors';
import type { Tx } from '@/shared/types/transactions';

const words: RowWords = {
  transfer: 'Transfer',
  adjustment: 'Adjustment',
  uncategorized: 'Uncategorized',
  to: (name) => `To ${name}`,
  from: (name) => `From ${name}`,
};

const tx = (over: Partial<Tx> = {}): Tx => ({
  id: 't1', entryId: 'e1', merchant: 'Target', category: 'food', amount: -12, account: 'chk', date: '2026-12-20', time: '12:00:00',
  kind: 'expense', ledgerId: 'personal', ...over,
});

const title = (t: Tx, ctx: { category?: string; peer?: string; link?: string } = {}) =>
  rowTitle(t, { category: ctx.category ?? null, peer: ctx.peer ?? null, link: ctx.link ?? null }, words);

describe('rowTitle', () => {
  test('a categorised row is named by its category', () => {
    expect(title(tx(), { category: 'Groceries' })).toEqual({ text: 'Groceries', from: 'category' });
  });

  test('without a category, a transfer says where the money went, by the sign of its leg', () => {
    const t = tx({ kind: 'transfer', category: null });
    expect(title(t, { peer: 'Savings' })).toEqual({ text: 'To Savings', from: 'type' });
    expect(title({ ...t, amount: 12 }, { peer: 'Checking' })).toEqual({ text: 'From Checking', from: 'type' });
    expect(title(t)).toEqual({ text: 'Transfer', from: 'type' });
  });

  test('half of a transfer between ledgers uses its link text', () => {
    expect(title(tx({ kind: 'interledger', category: null }), { link: 'Transfer to Travel' }))
      .toEqual({ text: 'Transfer to Travel', from: 'link' });
  });

  test('an adjustment is named by its type, never by its description', () => {
    expect(title(tx({ kind: 'adjustment', category: null, merchant: 'Balance adjustment' })))
      .toEqual({ text: 'Adjustment', from: 'type' });
  });

  test('other uncategorised rows fall back to the merchant, then the note', () => {
    const t = tx({ category: null });
    expect(title(t)).toEqual({ text: 'Target', from: 'merchant' });
    expect(title({ ...t, merchant: '  ', note: 'weekly shop' })).toEqual({ text: 'weekly shop', from: 'note' });
    expect(title({ ...t, merchant: '' })).toEqual({ text: 'Uncategorized', from: 'none' });
    // A purchase's link ("Part of one purchase") is a badge, not a name.
    expect(title(t, { link: 'Part of one purchase' }).text).toBe('Target');
  });

  test('a row with no stored kind is judged by its transfer link', () => {
    expect(title(tx({ kind: undefined, transferGroupId: 'g', category: null }), { peer: 'Savings' }).text).toBe('To Savings');
  });
});

describe('rowParts', () => {
  /** The pieces in the order they are shown. `own` is the row's account. */
  const sub = (t: Tx, ctx: Parameters<typeof title>[1] = {}, date: string | null = 'Dec 20') => {
    const own = t.account === 'sav' ? 'Savings' : 'Checking';
    const p = rowParts(t, title(t, ctx), { date, accounts: { own, peer: ctx.peer ?? null } });
    return [p.merchant, p.when, p.note].filter(Boolean).join(' · ');
  };

  test('merchant, date, time', () => {
    expect(sub(tx(), { category: 'Groceries' })).toBe('Target · Dec 20 · 12:00');
  });

  test('the date is left out when the section above already names the day', () => {
    expect(sub(tx(), { category: 'Groceries' }, null)).toBe('Target · 12:00');
  });

  test('never prints the merchant twice', () => {
    expect(sub(tx({ category: null }))).toBe('Dec 20 · 12:00');
    // The category can be called what the merchant is called.
    expect(sub(tx({ merchant: 'groceries ' }), { category: 'Groceries' })).toBe('Dec 20 · 12:00');
  });

  const out = tx({ kind: 'transfer', category: null, merchant: 'Transfer to Savings' });
  const into = tx({ kind: 'transfer', category: null, merchant: 'Transfer from Checking', account: 'sav', amount: 12 });

  test('a description the engine wrote is left out on both sides of a transfer', () => {
    expect(sub(out, { peer: 'Savings' })).toBe('Dec 20 · 12:00');
    expect(sub({ ...out, merchant: 'Transfer' }, { peer: 'Savings' })).toBe('Dec 20 · 12:00');
    expect(sub(into, { peer: 'Checking' })).toBe('Dec 20 · 12:00');
  });

  test('a person’s own words on a transfer always stay, however they end', () => {
    expect(sub({ ...out, note: 'Emergency fund to Savings' }, { peer: 'Savings' })).toBe('Dec 20 · 12:00 · Emergency fund to Savings');
    expect(sub({ ...out, merchant: 'Rent money to Savings' }, { peer: 'Savings' })).toBe('Rent money to Savings · Dec 20 · 12:00');
    expect(sub({ ...out, note: 'transfer to savings!' }, { peer: 'Savings' })).toContain('transfer to savings!');
    // Written for another pair of accounts, so not this row's generated text.
    expect(sub({ ...out, merchant: 'Transfer to Holiday pot' }, { peer: 'Savings' })).toContain('Transfer to Holiday pot');
  });

  test('a purchase called "Transfer to Savings" keeps its merchant', () => {
    expect(sub(tx({ merchant: 'Transfer to Savings' }), { category: 'Fees' })).toBe('Transfer to Savings · Dec 20 · 12:00');
  });

  test('the same in Chinese: the stored English is left out, whatever the title says', () => {
    const zh: RowWords = { transfer: '转账', adjustment: '调整', uncategorized: '未分类', to: (n) => `转至 ${n}`, from: (n) => `来自 ${n}` };
    const parts = (t: Tx, own: string, peer: string | null) =>
      rowParts(t, rowTitle(t, { category: null, peer, link: null }, zh), { date: '12月20日', accounts: { own, peer } });
    expect(parts(out, 'Checking', 'Savings')).toEqual({ merchant: '', when: '12月20日 · 12:00', note: '' });
    expect(parts(into, 'Savings', 'Checking').merchant).toBe('');
    for (const merchant of ['Balance adjustment', 'Reconciliation adjustment']) {
      expect(parts(tx({ kind: 'adjustment', category: null, merchant }), 'Checking', null).merchant).toBe('');
    }
  });

  test('the note comes last, unless its words are on the row already', () => {
    expect(sub(tx({ note: 'weekly shop' }), { category: 'Groceries' })).toBe('Target · Dec 20 · 12:00 · weekly shop');
    expect(sub(tx({ category: null, merchant: '', note: 'weekly shop' }))).toBe('Dec 20 · 12:00');
  });

  test('no time, no empty separator', () => {
    expect(sub(tx({ time: undefined }), { category: 'Groceries' })).toBe('Target · Dec 20');
  });
});

// The texts are the engine's own: if it starts writing others, this fails rather
// than rows quietly repeating themselves.
test('generatedTexts covers what the engine stores for transfers and adjustments', async () => {
  const { exec } = await freshDb();
  await applyMutation(exec, 'createLedger', { id: 'l1', name: 'Book', base: 'USD' } as never);
  for (const [id, name] of [['chk', 'Checking'], ['sav', 'Savings']]) {
    await applyMutation(exec, 'createAccount', { id, name, type: 'savings', currency: 'USD', ledgerId: 'l1', openingBalance: 100 } as never);
  }
  await applyMutation(exec, 'createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 5, toAmount: 5, date: '2026-12-01' } as never);
  await applyMutation(exec, 'adjustAccountBalance', { accountId: 'chk', targetBalance: 50 } as never);
  await applyMutation(exec, 'reconcileAccount', { accountId: 'sav', statementBalance: 60, statementDate: '2026-12-02', postAdjustment: true } as never);
  const state = await projectState(exec);
  const names = new Map(state.accounts.map((a) => [a.id, a.name]));
  const peers = transferPeers(state.transactions);
  const rows = state.transactions.filter((t) => t.kind === 'transfer' || t.kind === 'adjustment');
  expect(rows.map((t) => t.kind).sort()).toEqual(['adjustment', 'adjustment', 'transfer', 'transfer']);
  for (const t of rows) {
    const peer = peers.get(t.id);
    expect(generatedTexts(t, { own: names.get(t.account)!, peer: peer ? names.get(peer)! : null })).toContain(t.merchant);
  }
});

describe('rowAmount', () => {
  // ¥1,200 of ramen on a euro account in a dollar ledger.
  const ramen = tx({ amount: -8.04, nativeAmount: -1200, currency: 'JPY', accountAmount: -7.4 });

  test('display is the ledger figure; typed and account name their own currency', () => {
    expect(rowAmount(ramen, 'display', 'EUR')).toEqual({ value: -8.04 });
    expect(rowAmount(ramen, 'typed', 'EUR')).toEqual({ value: -1200, currency: 'JPY' });
    expect(rowAmount(ramen, 'account', 'EUR')).toEqual({ value: -7.4, currency: 'EUR' });
  });

  test('a row not yet back from the server never passes one currency off as another', () => {
    const fresh = { ...ramen, accountAmount: undefined };
    expect(rowAmount(fresh, 'account', 'EUR')).toEqual({ value: -8.04 });
    expect(rowAmount(fresh, 'account', 'JPY')).toEqual({ value: -1200, currency: 'JPY' });
    expect(rowAmount(tx(), 'typed', 'USD')).toEqual({ value: -12 });
  });
});

describe('rowDateLabel', () => {
  const label = (date: string, today: string | null = '2026-12-22', locale = 'en-US') =>
    rowDateLabel(date, today, locale, { today: 'Today', yesterday: 'Yesterday' });

  test('today and yesterday by name, this year without the year', () => {
    expect(label('2026-12-22')).toBe('Today');
    expect(label('2026-12-21')).toBe('Yesterday');
    expect(label('2026-12-20')).toBe('Dec 20');
    expect(label('2025-12-20')).toBe('Dec 20, 2025');
  });

  test('yesterday across a month and a year end', () => {
    expect(label('2026-02-28', '2026-03-01')).toBe('Yesterday');
    expect(label('2025-12-31', '2026-01-01')).toBe('Yesterday');
  });

  test('before today is known the full date is shown rather than guessed', () => {
    expect(label('2026-12-22', null)).toBe('Dec 22, 2026');
  });

  test('follows the language', () => {
    expect(label('2026-12-20', '2026-12-22', 'zh-CN')).toBe('12月20日');
  });
});

describe('transferPeers', () => {
  test('each leg names the other account; three legs name none', () => {
    const legs = [
      tx({ id: 'out', entryId: 'e-tr', kind: 'transfer', account: 'chk' }),
      tx({ id: 'in', entryId: 'e-tr', kind: 'transfer', account: 'sav', amount: 12 }),
      tx({ id: 'a', entryId: 'e-3', kind: 'transfer', account: 'chk' }),
      tx({ id: 'b', entryId: 'e-3', kind: 'transfer', account: 'sav' }),
      tx({ id: 'c', entryId: 'e-3', kind: 'transfer', account: 'cash' }),
      // A purchase split across two cards has two legs too, and is no transfer.
      tx({ id: 'p1', entryId: 'e-p', account: 'chk' }),
      tx({ id: 'p2', entryId: 'e-p', account: 'sav' }),
    ];
    expect([...transferPeers(legs)]).toEqual([['out', 'sav'], ['in', 'chk']]);
  });
});

describe('runningBalances', () => {
  const rows = [
    tx({ id: 'new', date: '2026-12-20', amount: -10 }),
    tx({ id: 'mid', date: '2026-12-10', amount: 200, kind: 'income' }),
    tx({ id: 'old', date: '2026-12-01', amount: -30 }),
  ];

  test('the newest row shows the account balance, and each older one what it was then', () => {
    expect([...runningBalances(rows, 500)]).toEqual([['new', 500], ['mid', 510], ['old', 310]]);
  });

  test('uses the account currency, not the ledger base', () => {
    const foreign = [
      tx({ id: 'a', amount: -7.4, nativeAmount: -10, accountAmount: -10 }),
      // Typed in USD on an SGD account: only accountAmount moved the balance.
      tx({ id: 'b', date: '2026-12-01', amount: -20, nativeAmount: -20, accountAmount: -27 }),
      tx({ id: 'c', date: '2026-11-01', amount: -1, accountAmount: -1.35 }),
    ];
    expect([...runningBalances(foreign, 100)]).toEqual([['a', 100], ['b', 110], ['c', 137]]);
  });

  test('a pending row has no balance and moves none', () => {
    const withPending = [tx({ id: 'wait', date: '2026-12-21', amount: -99, pending: true }), ...rows];
    const got = runningBalances(withPending, 500);
    expect(got.has('wait')).toBe(false);
    expect(got.get('new')).toBe(500);
  });

  test('two rows of one minute follow the order the list shows them in', () => {
    const same = [tx({ id: 'x', amount: -1, pending: false }), tx({ id: 'y', amount: -2, pending: false })];
    const listed = selectTransactions(same, { ledgerId: 'personal', accountId: 'chk' });
    expect(listed.map((t) => t.id)).toEqual(['x', 'y']);
    expect([...runningBalances(listed, 10)]).toEqual([['x', 10], ['y', 11]]);
  });

  test('does not collect float dust', () => {
    const cents = Array.from({ length: 3 }, (_, i) => tx({ id: `c${i}`, amount: -0.1 }));
    expect([...runningBalances(cents, 0.3).values()]).toEqual([0.3, 0.4, 0.5]);
  });
});

describe('effectiveCategory', () => {
  const cats = [
    { id: 'shop', parentId: null, name: 'Shopping', icon: 'bag', color: '#b273c0' },
    { id: 'home', parentId: 'shop', name: 'Home', icon: null, color: null },
    { id: 'sofa', parentId: 'home', name: 'Furniture', icon: 'sofa', color: null },
    { id: 'plain', parentId: null, name: 'Plain', icon: null, color: null },
    { id: 'x', parentId: 'y', name: 'X', icon: null, color: null },
    { id: 'y', parentId: 'x', name: 'Y', icon: null, color: null },
  ];
  const byId = new Map(cats.map((c) => [c.id, c]));
  const of = (id: string) => effectiveCategory(byId.get(id)!, byId);

  test('icon and colour each come from the nearest ancestor that sets one', () => {
    expect(of('home')).toEqual({ icon: 'bag', color: '#b273c0' });
    expect(of('sofa')).toEqual({ icon: 'sofa', color: '#b273c0' });
  });

  test('nothing set anywhere: no icon, the default colour', () => {
    expect(of('plain')).toEqual({ icon: null, color: DEFAULT_CATEGORY_HEX });
  });

  test('a parent loop in a damaged file ends', () => {
    expect(of('x')).toEqual({ icon: null, color: DEFAULT_CATEGORY_HEX });
  });
});
