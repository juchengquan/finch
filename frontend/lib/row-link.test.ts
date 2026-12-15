// What a row says about the rows it is tied to (#905): half of a transfer
// between ledgers names the other ledger, and a row of a purchase split across
// cards says so. Both shapes are written only by iOS; a web-made file has
// neither, so no row in one gets a label.

import { test, expect, describe } from 'bun:test';
import { createTranslator } from 'use-intl';
import en from '@/messages/en.json';
import zhCN from '@/messages/zh-CN.json';
import { freshDb, seededDb } from './db/core/test-utils';
import { stageIosRowsScenario, IOS_ROWS } from './db/core/ios-shaped';
import { postEntry, postTransfer } from './db/core/entries';
import { projectState } from './db/state';
import { rowLinker, rowLinkText, type RowLink } from './row-link';
import type { Tx } from '@/lib/store';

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
      'Part of a split purchase',
    ]);
    expect([out, inn, grid].map((l) => render('zh-CN', zhCN, l))).toEqual([
      '转账至 Travel 账本',
      '来自 Home 账本的转账',
      '属于一笔拆分消费',
    ]);
    expect(render('en', en, null)).toBeNull();
  });

  test('a half whose partner is gone gets no label rather than a wrong ledger', async () => {
    const { transactions, ledgers } = await iosState();
    const alone = transactions.filter((t) => t.entryId !== IOS_ROWS.halves.in);
    const links = linksByEntry(alone, ledgers);
    expect(links.get(IOS_ROWS.halves.out)).toBeNull();
  });
});

test('on a web-made file, no row gets a label, its own transfers and split payments included', async () => {
  const { exec } = await seededDb();
  // Two accounts and a spending category of one ledger, in one currency.
  const [a, b] = await exec(
    `SELECT a.id, a.ledger_id FROM accounts a JOIN ledgers l ON l.id = a.ledger_id
      WHERE a.currency = l.base_currency AND a.is_active = 1 ORDER BY a.ledger_id, a.id LIMIT 2`,
  );
  expect(a.ledger_id).toBe(b.ledger_id);
  const [cat] = await exec("SELECT id FROM categories WHERE ledger_id = ? AND kind = 'expense' LIMIT 1", [String(a.ledger_id)]);
  await postTransfer(exec, { fromAccountId: String(a.id), toAccountId: String(b.id), fromAmount: 40, date: '2026-05-02' });
  await postEntry(exec, {
    ledgerId: String(a.ledger_id), date: '2026-05-03', description: 'Market run', kind: 'expense', skipRules: true,
    legs: [
      { accountId: String(a.id), amount: -60 },
      { accountId: String(b.id), amount: -40 },
      { categoryId: String(cat.id), amountBase: 100 },
    ],
  });

  const { transactions, ledgers } = await projectState(exec);
  expect(transactions.some((t) => t.transferGroupId)).toBe(true);
  expect(transactions.some((t) => (t.accountLegCount ?? 1) > 1 && !t.transferGroupId)).toBe(true);
  const link = rowLinker(transactions, ledgers);
  expect(transactions.filter((t) => link(t) !== null)).toEqual([]);
});
