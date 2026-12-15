// What a transaction's detail page says in its hero and on its category line
// (#909). Half of a transfer between ledgers is money moved, not spent or
// received, and its category is iOS's "Between ledgers" equity category, which
// the web's category list leaves out; every other row reads as before.

import { test, expect, describe } from 'bun:test';
import { createTranslator } from 'use-intl';
import en from '@/messages/en.json';
import zhCN from '@/messages/zh-CN.json';
import { freshDb } from './db/core/test-utils';
import { stageIosRowsScenario, stageInterledgerHalf, IOS_ROWS } from './db/core/ios-shaped';
import { postSimple } from './db/core/entries';
import { projectState } from './db/state';
import { rowLinker, rowLinkText } from './row-link';
import { txnDetailText, type TxnDetailText } from './txn-detail-text';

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
  const { transactions, ledgers } = await projectState(exec);
  const link = rowLinker(transactions, ledgers);
  const t = translators(locale, messages);
  return new Map<string, TxnDetailText>(
    transactions.map((tx) => [tx.entryId!, txnDetailText(tx, rowLinkText(link(tx), t.link), t.detail, t.link)]),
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
    expect(txnDetailText(out, rowLinkText(rowLinker(alone, ledgers)(out), t.link), t.detail, t.link))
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
    expect(txnDetailText(half, null, t.detail, t.link))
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

  test('a row of a split purchase still says so under its name', async () => {
    const texts = await textsByEntry('en', en);
    for (const id of IOS_ROWS.grid) {
      expect(texts.get(id)).toEqual({ label: 'You spent at', sublabel: 'Part of one purchase', category: null });
    }
  });
});
