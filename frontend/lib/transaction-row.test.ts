// What the shared transaction row says: title, second line, and which rows of an
// account show which balance. The rendered row is lib/transaction-row-dom.test.tsx.

import { test, expect, describe } from 'bun:test';
import { rowTitle, rowDateLabel, rowSubtitle, transferPeers, type RowWords } from '@/lib/transaction-row';
import { runningBalances, selectTransactions } from '@/lib/select';
import { effectiveCategory } from '@/lib/category-style';
import { DEFAULT_CATEGORY_HEX } from '@/lib/colors';
import type { Tx } from '@/lib/store';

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

describe('rowSubtitle', () => {
  const sub = (t: Tx, ctx: Parameters<typeof title>[1] = {}, opts = {}) =>
    rowSubtitle(t, title(t, ctx), { date: 'Dec 20', transferWord: 'Transfer', ...opts });

  test('merchant, date, time', () => {
    expect(sub(tx(), { category: 'Groceries' })).toBe('Target · Dec 20 · 12:00');
  });

  test('the date is left out when the section above already names the day', () => {
    expect(sub(tx(), { category: 'Groceries' }, { date: null })).toBe('Target · 12:00');
  });

  test('never prints the merchant twice', () => {
    expect(sub(tx({ category: null }))).toBe('Dec 20 · 12:00');
    // The category can be called what the merchant is called.
    expect(sub(tx({ merchant: 'groceries ' }), { category: 'Groceries' })).toBe('Dec 20 · 12:00');
  });

  test('a transfer described only as "Transfer" does not repeat its type; a real description stays', () => {
    const t = tx({ kind: 'transfer', category: null, merchant: 'Transfer' });
    expect(sub(t, { peer: 'Savings' })).toBe('Dec 20 · 12:00');
    expect(sub({ ...t, merchant: 'Transfer to Savings', note: 'Transfer to Savings' }, { peer: 'Savings' })).toBe('Dec 20 · 12:00');
    // The arriving leg is titled "From …", so the description still adds something.
    expect(sub({ ...t, amount: 12, merchant: 'Transfer to Savings' }, { peer: 'Checking' })).toBe('Transfer to Savings · Dec 20 · 12:00');
    expect(sub({ ...t, merchant: 'Holiday pot' }, { peer: 'Savings' })).toBe('Holiday pot · Dec 20 · 12:00');
  });

  test('the note ends the line, unless it is the title already', () => {
    expect(sub(tx({ note: 'weekly shop' }), { category: 'Groceries' })).toBe('Target · Dec 20 · 12:00 · weekly shop');
    expect(sub(tx({ category: null, merchant: '', note: 'weekly shop' }))).toBe('Dec 20 · 12:00');
  });

  test('no time, no empty separator', () => {
    expect(sub(tx({ time: undefined }), { category: 'Groceries' })).toBe('Target · Dec 20');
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
