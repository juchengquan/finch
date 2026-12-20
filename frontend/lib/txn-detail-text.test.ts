// What a transaction's detail page says in its hero and on its category line
// (#909). Half of a transfer between ledgers is money moved, not spent or
// received, and its category is iOS's "Between ledgers" equity category, which
// the web's category list leaves out; every other row reads as before.

import { test, expect, describe } from 'bun:test';
import { createTranslator } from 'use-intl';
import en from '@/messages/en.json';
import zhCN from '@/messages/zh-CN.json';
import { freshDb } from './db/core/test-utils';
import { stageIosRowsScenario, stageInterledgerHalf, stageGroup, IOS_ROWS } from './db/core/ios-shaped';
import { postSimple, postEntry } from './db/core/entries';
import { projectState } from './db/state';
import { rowLinker, rowLinkText } from './row-link';
import { txnDetailText, type TxnDetailText } from './txn-detail-text';
import type { Tx } from '@/lib/store';

/** The row's category name, as the page's category list gives it. */
const categoryNamer = (categories: { id: string; name: string }[]) => {
  const byId = new Map(categories.map((c) => [c.id, c.name]));
  return (tx: Tx) => (tx.category != null ? byId.get(tx.category) ?? null : null);
};

const translators = (locale: string, messages: Record<string, unknown>) => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  detail: createTranslator({ locale, messages, namespace: 'txnDetail' } as any),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  link: createTranslator({ locale, messages, namespace: 'rowLink' } as any),
});

/** The iOS rows, plus an ordinary income and a refund of the Coffee. */
async function textsByEntry(locale: string, messages: Record<string, unknown>) {
  const { exec } = await freshDb();
  await stageIosRowsScenario(exec);
  await postSimple(exec, {
    id: 'e-income', ledgerId: 'l1', accountId: 'a1', amount: 500, date: '2026-05-05', time: '10:00',
    description: 'Salary', skipRules: true,
  });
  await postSimple(exec, {
    id: 'e-refund', ledgerId: 'l1', accountId: 'a1', amount: 5, date: '2026-05-06', time: '10:00',
    description: 'Coffee', kind: 'refund', categoryId: 'c1', refundedEntryId: IOS_ROWS.plain, skipRules: true,
  });
  const { transactions, ledgers, categories } = await projectState(exec);
  const link = rowLinker(transactions, ledgers);
  const name = categoryNamer(categories);
  const t = translators(locale, messages);
  return new Map<string, TxnDetailText>(
    transactions.map((tx) => [tx.entryId!, txnDetailText(tx, rowLinkText(link(tx), t.link), name(tx), t.detail, t.link)]),
  );
}

describe('half of a transfer between ledgers', () => {
  test('heads itself as a transfer in its direction, and its category line says between ledgers', async () => {
    const texts = await textsByEntry('en', en);
    expect(texts.get(IOS_ROWS.halves.out)).toEqual({ label: 'Transfer to Travel', sublabel: null, category: 'Between ledgers' });
    expect(texts.get(IOS_ROWS.halves.in)).toEqual({ label: 'Transfer from Home', sublabel: null, category: 'Between ledgers' });
  });

  test('says neither "You spent at", "You received from" nor "Uncategorized", in English or Chinese', async () => {
    for (const [locale, messages] of [['en', en], ['zh-CN', zhCN]] as const) {
      const texts = await textsByEntry(locale, messages);
      const forbidden = [
        messages.txnDetail.heroLabels.spent,
        messages.txnDetail.heroLabels.received,
        messages.txnDetail.rows.uncategorized,
      ];
      for (const id of Object.values(IOS_ROWS.halves)) {
        const said = Object.values(texts.get(id)!).join(' | ');
        for (const f of forbidden) expect(said).not.toContain(f);
      }
    }
    const zh = await textsByEntry('zh-CN', zhCN);
    expect(zh.get(IOS_ROWS.halves.out)).toEqual({ label: '转账至「Travel」', sublabel: null, category: '跨账本' });
    expect(zh.get(IOS_ROWS.halves.in)).toEqual({ label: '来自「Home」的转账', sublabel: null, category: '跨账本' });
  });

  test('a half whose other half is gone still reads as between ledgers', async () => {
    const t = translators('en', en);
    const { exec } = await freshDb();
    await stageIosRowsScenario(exec);
    const { transactions, ledgers } = await projectState(exec);
    const alone = transactions.filter((tx) => tx.entryId !== IOS_ROWS.halves.in);
    const out = alone.find((tx) => tx.entryId === IOS_ROWS.halves.out)!;
    expect(txnDetailText(out, rowLinkText(rowLinker(alone, ledgers)(out), t.link), null, t.detail, t.link))
      .toEqual({ label: 'Between ledgers', sublabel: null, category: 'Between ledgers' });
  });

  test('a half with no link at all reads as between ledgers too', async () => {
    const t = translators('en', en);
    const { exec } = await freshDb();
    await stageIosRowsScenario(exec);
    await stageInterledgerHalf(exec, {
      id: 'il-unlinked', ledgerId: 'l1', date: '2026-05-07', time: '09:00', description: 'Travel · Travel Card',
      linkId: null, legs: [{ accountId: 'a1', amount: -10 }, { categoryId: 'il-cat-l1', amount: 10 }],
    });
    const { transactions, ledgers } = await projectState(exec);
    const half = transactions.find((tx) => tx.entryId === 'il-unlinked')!;
    expect(half.kind).toBe('interledger');
    expect(rowLinker(transactions, ledgers)(half)).toBeNull();
    expect(txnDetailText(half, null, null, t.detail, t.link))
      .toEqual({ label: 'Between ledgers', sublabel: null, category: 'Between ledgers' });
  });
});

describe('every other row reads as before', () => {
  test('an expense, an income and a refund keep their hero, and their category stays a picker', async () => {
    const texts = await textsByEntry('en', en);
    expect(texts.get(IOS_ROWS.plain)).toEqual({ label: 'You spent at', sublabel: null, category: null });
    expect(texts.get('e-income')).toEqual({ label: 'You received from', sublabel: null, category: null });
    expect(texts.get('e-refund')).toEqual({ label: 'Refund from', sublabel: null, category: null });
    const zh = await textsByEntry('zh-CN', zhCN);
    expect(zh.get(IOS_ROWS.plain)!.label).toBe('你支出于');
    expect(zh.get('e-income')!.label).toBe('你收到来自');
  });

});

// A split purchase (one entry per card, tied by group_id) is editable on the
// web now (#953), so a card reads like any ordinary row: its link label says it
// is part of one purchase, and its category stays a picker (or, across several
// categories, the page's "Split across N categories" line).
describe('a row of a split purchase', () => {
  test('says so under its name, and its category stays a picker', async () => {
    const texts = await textsByEntry('en', en);
    expect(texts.get('g-a')).toEqual({ label: 'You spent at', sublabel: 'Part of one purchase', category: null });
    expect(texts.get('g-b')).toEqual({ label: 'You spent at', sublabel: 'Part of one purchase', category: null });
  });

  test('with no category its category stays a picker too', async () => {
    const t = translators('en', en);
    const { exec } = await freshDb();
    await stageIosRowsScenario(exec);
    const { transactions } = await projectState(exec);
    const card = { ...transactions.find((tx) => tx.entryId === 'g-a')!, category: null };
    expect(txnDetailText(card, null, null, t.detail, t.link).category).toBeNull();
    const zh = translators('zh-CN', zhCN);
    expect(txnDetailText(card, null, null, zh.detail, zh.link).category).toBeNull();
  });

  test('across several categories leaves the split summary to the page, as an ordinary split row does', async () => {
    const { exec } = await freshDb();
    await stageIosRowsScenario(exec);
    await postEntry(exec, {
      id: 'g-c', ledgerId: 'l1', date: '2026-05-04', time: '12:02', description: 'Market', kind: 'expense',
      legs: [{ accountId: 'a1', amount: -30 }, { categoryId: 'c1', amountBase: 20 }, { categoryId: 'c2', amountBase: 10 }],
      counterpartyId: null, skipRules: true,
    });
    await stageGroup(exec, IOS_ROWS.group, [...IOS_ROWS.grid, 'g-c']);
    const { transactions, categories } = await projectState(exec);
    const card = transactions.find((tx) => tx.entryId === 'g-c')!;
    expect(card.splits).toHaveLength(2);
    const t = translators('en', en);
    expect(txnDetailText(card, null, categoryNamer(categories)(card), t.detail, t.link).category).toBeNull();
  });
});
