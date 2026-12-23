// What a row says about the rows it is tied to (#905): half of a transfer
// between ledgers names the other ledger, and a row of a purchase split across
// cards says so. A purchase split across cards is either one entry per card
// (an iOS grid, tied by `groupId`) or one entry with a leg per card, which the
// web writes too (#908). A transfer is never "part of one purchase".

import { test, expect, describe } from 'bun:test';
import { createTranslator } from 'use-intl';
import en from '@/shared/messages/en.json';
import zhCN from '@/shared/messages/zh-CN.json';
import { freshDb, seededDb } from '@/backend/db/core/test-utils';
import { stageIosRowsScenario, IOS_ROWS } from '@/backend/db/core/ios-shaped';
import { postEntry, postTransfer } from '@/backend/db/core/entries';
import { projectState } from '@/backend/db/state';
import { rowLinker, rowLinkText, type RowLink } from './row-link';
import type { Tx } from '@/shared/types/transactions';

async function iosState() {
  const { exec } = await freshDb();
  await stageIosRowsScenario(exec);
  return projectState(exec);
}

const linksByEntry = (transactions: Tx[], ledgers: { id: string; name: string }[]) => {
  const link = rowLinker(transactions, ledgers);
  return new Map(transactions.map((t) => [t.entryId!, link(t)]));
};

const render = (locale: string, messages: Record<string, unknown>, link: RowLink | null) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rowLinkText(link, createTranslator({ locale, messages, namespace: 'rowLink' } as any));

describe('on an iOS-shaped file', () => {
  test('each half of a transfer between ledgers names the other ledger, in its direction', async () => {
    const { transactions, ledgers } = await iosState();
    const links = linksByEntry(transactions, ledgers);
    // il-out leaves Home (l1) for Travel; il-in arrives in Travel from Home.
    expect(links.get(IOS_ROWS.halves.out)).toEqual({ kind: 'transferTo', ledger: 'Travel' });
    expect(links.get(IOS_ROWS.halves.in)).toEqual({ kind: 'transferFrom', ledger: 'Home' });
  });

  test('each row of a split purchase says so, and an ordinary row says nothing', async () => {
    const { transactions, ledgers } = await iosState();
    const links = linksByEntry(transactions, ledgers);
    for (const id of IOS_ROWS.grid) expect(links.get(id)).toEqual({ kind: 'splitPurchase' });
    expect(links.get(IOS_ROWS.plain)).toBeNull();
  });

  test('the labels read the same as iOS, in English and Chinese', async () => {
    const { transactions, ledgers } = await iosState();
    const links = linksByEntry(transactions, ledgers);
    const out = links.get(IOS_ROWS.halves.out)!;
    const inn = links.get(IOS_ROWS.halves.in)!;
    const grid = links.get(IOS_ROWS.grid[0])!;
    expect([out, inn, grid].map((l) => render('en', en, l))).toEqual([
      'Transfer to Travel',
      'Transfer from Home',
      'Part of one purchase',
    ]);
    expect([out, inn, grid].map((l) => render('zh-CN', zhCN, l))).toEqual([
      '转账至「Travel」',
      '来自「Home」的转账',
      '属于同一笔消费',
    ]);
    expect(render('en', en, null)).toBeNull();
  });

  test('a half whose partner is gone says it is between ledgers, naming none', async () => {
    const { transactions, ledgers } = await iosState();
    // A file from an older iOS build, whose ledger delete took the other half.
    const alone = transactions.filter((t) => t.entryId !== IOS_ROWS.halves.in);
    const out = linksByEntry(alone, ledgers).get(IOS_ROWS.halves.out)!;
    expect(out).toEqual({ kind: 'betweenLedgers' });
    expect(render('en', en, out)).toBe('Between ledgers');
    expect(render('zh-CN', zhCN, out)).toBe('跨账本');
    // The other half is there but its ledger isn't: the same, not a wrong name.
    const noTravel = ledgers.filter((l) => l.id !== IOS_ROWS.ledgers.travel);
    expect(linksByEntry(transactions, noTravel).get(IOS_ROWS.halves.out)).toEqual({ kind: 'betweenLedgers' });
  });
});

test('on a web-made file, each payment of a split purchase says so, and nothing else gets a label', async () => {
  const { exec } = await seededDb();
  // Two accounts and a spending category of one ledger, in one currency.
  const [a, b] = await exec(
    `SELECT a.id, a.ledger_id FROM accounts a JOIN ledgers l ON l.id = a.ledger_id
      WHERE a.currency = l.base_currency AND a.is_active = 1 ORDER BY a.ledger_id, a.id LIMIT 2`,
  );
  expect(a.ledger_id).toBe(b.ledger_id);
  const [cat] = await exec("SELECT id FROM categories WHERE ledger_id = ? AND kind = 'expense' LIMIT 1", [String(a.ledger_id)]);
  const transfer = await postTransfer(exec, { fromAccountId: String(a.id), toAccountId: String(b.id), fromAmount: 40, date: '2026-05-02' });
  const purchase = await postEntry(exec, {
    ledgerId: String(a.ledger_id), date: '2026-05-03', description: 'Market run', kind: 'expense', skipRules: true,
    legs: [
      { accountId: String(a.id), amount: -60 },
      { accountId: String(b.id), amount: -40 },
      { categoryId: String(cat.id), amountBase: 100 },
    ],
  });

  const { transactions, ledgers } = await projectState(exec);
  const link = rowLinker(transactions, ledgers);
  const labelled = transactions.filter((t) => link(t) !== null);
  // Both payment rows of the purchase, one per card, and no other row: not the
  // transfer's two halves, though they too are one entry with two account legs.
  expect(labelled.map((t) => t.entryId)).toEqual([purchase.entryId, purchase.entryId]);
  expect(new Set(labelled.map((t) => t.account))).toEqual(new Set([String(a.id), String(b.id)]));
  expect(labelled.map(link)).toEqual([{ kind: 'splitPurchase' }, { kind: 'splitPurchase' }]);
  expect(transactions.filter((t) => t.entryId === transfer.entryId)).toHaveLength(2);
  expect(render('en', en, link(labelled[0]))).toBe('Part of one purchase');
});

test('a transfer is never part of one purchase, whatever ties its rows', () => {
  const row = (over: Partial<Tx>): Tx => ({
    id: 'p', entryId: 'e', merchant: 'm', category: null, amount: -40, account: 'a1',
    date: '2026-05-02', pending: false, ledgerId: 'personal', ...over,
  });
  const link = rowLinker([], []);
  // A transfer row is one entry with two account legs; a file from before the
  // projection stamped `kind` says it only by its transfer group.
  expect(link(row({ kind: 'transfer', transferGroupId: 'e', accountLegCount: 2 }))).toBeNull();
  expect(link(row({ transferGroupId: 'e', accountLegCount: 2 }))).toBeNull();
  expect(link(row({ kind: 'transfer', accountLegCount: 2, groupId: 'g' }))).toBeNull();
  // The same shapes on a purchase are each part of one.
  expect(link(row({ kind: 'expense', accountLegCount: 2 }))).toEqual({ kind: 'splitPurchase' });
  expect(link(row({ kind: 'expense', accountLegCount: 1, groupId: 'g' }))).toEqual({ kind: 'splitPurchase' });
  expect(link(row({ kind: 'refund', accountLegCount: 2 }))).toEqual({ kind: 'splitPurchase' });
  expect(link(row({ kind: 'expense', accountLegCount: 1 }))).toBeNull();
  expect(link(row({}))).toBeNull();
});
