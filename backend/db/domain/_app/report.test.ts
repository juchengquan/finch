import { test, expect } from 'bun:test';
import { seededAndAudited, freshDb } from '@/backend/db/core/test-utils';
import { applyMutation } from '@/backend/db/mutate';
import { transactionsReport } from '@/backend/db/queries/report';
import { renderTransactionsReportPdf, formatMoney, formatPeriod } from '@/backend/report/transactions-report';
import { validatePdf } from '@/backend/report/pdf-test-utils';
import type { TransactionsReport } from '@/backend/db/domain/_app/report.types';

const AT = '2026-12-21T10:00:00.000Z';

test('report: one ledger over a date range, with account and category summaries', async () => {
  const exec = await seededAndAudited();
  const report = await transactionsReport(exec, { ledgerId: 'personal', from: '2025-06-01', to: '2025-06-30' }, AT);
  expect(report).not.toBeNull();
  if (!report) return;

  expect(report.ledger).toEqual({ id: 'personal', name: 'Personal', currency: 'USD' });
  expect(report.from).toBe('2025-06-01');
  expect(report.to).toBe('2025-06-30');
  expect(report.generatedAt).toBe(AT);

  expect(report.transactions.length).toBeGreaterThan(0);
  expect(report.transactions.every((t) => t.date >= '2025-06-01' && t.date <= '2025-06-30')).toBe(true);
  expect(report.byAccount.length).toBeGreaterThan(0);
  expect(report.byCategory.length).toBeGreaterThan(0);
});

test('report: the seeded year pins the figures, not just their relationships', async () => {
  const exec = await seededAndAudited();
  const report = await transactionsReport(exec, { ledgerId: 'personal' }, AT);
  expect(report).not.toBeNull();
  if (!report) return;

  // 12 confirmed payrolls of 2,900; the 13th (5,800) is pending and excluded.
  expect(report.totals.income).toBe(34800);
  expect(report.totals.expenses).toBe(26769.41);
  expect(report.totals.adjustments).toBe(0);
  expect(report.totals.net).toBe(8030.59);

  // The summary reconciles with the account table, as the entry model says it must.
  const byAccount = report.byAccount.reduce((s, r) => s + r.amount, 0);
  expect(byAccount).toBeCloseTo(report.totals.net, 6);

  // Pending rows stay in the list, flagged, but not in the totals.
  const pending = report.transactions.filter((t) => t.status === 'pending');
  expect(pending.length).toBe(4);
  expect(report.transactions.length).toBe(126);
  expect(report.totals.income).not.toBe(40600); // would be the pending-inclusive income
});

test('report: date bounds are inclusive on both ends', async () => {
  const exec = await seededAndAudited();
  const onDay = await transactionsReport(exec, { ledgerId: 'personal', from: '2025-06-25', to: '2025-06-25' }, AT);
  expect(onDay).not.toBeNull();
  if (!onDay) return;
  expect(onDay.transactions.length).toBeGreaterThan(0);
  expect(onDay.transactions.every((t) => t.date === '2025-06-25')).toBe(true);
  expect(onDay.transactions.some((t) => t.description === 'Acme Payroll')).toBe(true);

  const after = await transactionsReport(exec, { ledgerId: 'personal', from: '2025-06-26' }, AT);
  expect(after?.transactions.some((t) => t.date === '2025-06-25')).toBe(false);
  const before = await transactionsReport(exec, { ledgerId: 'personal', to: '2025-06-24' }, AT);
  expect(before?.transactions.some((t) => t.date === '2025-06-25')).toBe(false);
});

test('report: an empty range is a valid, all-zero report', async () => {
  const exec = await seededAndAudited();
  const report = await transactionsReport(exec, { ledgerId: 'personal', from: '1999-01-01', to: '1999-12-31' }, AT);
  expect(report).not.toBeNull();
  if (!report) return;
  expect(report.transactions).toEqual([]);
  expect(report.byAccount).toEqual([]);
  expect(report.byCategory).toEqual([]);
  expect(report.totals).toEqual({ income: 0, expenses: 0, adjustments: 0, net: 0 });
});

test('report: no ledger id means the default ledger; an unknown id is null', async () => {
  const exec = await seededAndAudited();
  const fallback = await transactionsReport(exec, {}, AT);
  expect(fallback?.ledger.id).toBe('personal');
  expect(await transactionsReport(exec, { ledgerId: 'nope' }, AT)).toBeNull();
});

test('report: money without a category is a row, so the categories add up to the totals', async () => {
  const exec = await seededAndAudited();
  const scope = { ledgerId: 'personal', from: '2025-06-01', to: '2025-06-30' };
  const before = (await transactionsReport(exec, scope, AT))!;
  const gone = before.byCategory.find((r) => r.kind === 'expense')!;
  const [{ id }] = await exec('SELECT id FROM categories WHERE name = ? AND ledger_id = ?', [gone.name, 'personal']);
  await applyMutation(exec, 'deleteCategory', { id: String(id) });

  const report = (await transactionsReport(exec, scope, AT))!;
  const row = report.byCategory.find((r) => r.name === null && r.kind === 'expense');
  expect(row).toEqual({ name: null, kind: 'expense', entries: gone.entries, amount: gone.amount });
  const sum = (kind: string) => report.byCategory.filter((r) => r.kind === kind).reduce((s, r) => s + r.amount, 0);
  expect(sum('expense')).toBeCloseTo(report.totals.expenses, 6);
  expect(-sum('income')).toBeCloseTo(report.totals.income, 6);
  expect(report.totals).toEqual(before.totals);

  expect(validatePdf(renderTransactionsReportPdf(report)).text).toContain('Uncategorized');
  expect(validatePdf(renderTransactionsReportPdf(report, 'zh-CN')).text).toContain('未分类');
});

const fixture = (patch: Partial<TransactionsReport> = {}): TransactionsReport => ({
  ledger: { id: 'personal', name: 'Personal', currency: 'USD' },
  from: null,
  to: null,
  generatedAt: AT,
  transactions: [],
  byAccount: [],
  byCategory: [],
  totals: { income: 0, expenses: 0, adjustments: 0, net: 0 },
  ...patch,
});

test('report: renders a valid PDF for the seeded ledger and for an empty range', async () => {
  const exec = await seededAndAudited();
  const full = await transactionsReport(exec, { ledgerId: 'personal' }, AT);
  expect(full).not.toBeNull();
  if (!full) return;
  const { text, pageCount } = validatePdf(renderTransactionsReportPdf(full));
  expect(pageCount).toBeGreaterThan(0);
  expect(text).toContain('Transactions report');
  expect(text).toContain('By account');
  expect(text).toContain('By category');
  expect(text).toContain('Personal');
  expect(text).toContain('34,800.00 USD');
  expect(text).toContain('pending transaction');
  expect(text).not.toContain('40,600.00 USD');

  const empty = await transactionsReport(exec, { ledgerId: 'personal', from: '1999-01-01', to: '1999-12-31' }, AT);
  expect(empty).not.toBeNull();
  if (!empty) return;
  const emptyText = validatePdf(renderTransactionsReportPdf(empty)).text;
  expect(emptyText).toContain('None.');
  expect(emptyText).toContain('1999-01-01 to 1999-12-31');
});

test('report: a cross-currency transfer nets by account, residue included', async () => {
  const { exec } = await freshDb();
  await exec("INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES ('l1','L','USD',1,datetime('now'),datetime('now'))");
  await exec("INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('a1','l1','Checking','cash','USD',0,0,1,1,datetime('now'),datetime('now'))");
  await exec("INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('a2','l1','Euro','cash','EUR',0,1,1,1,datetime('now'),datetime('now'))");
  await applyMutation(exec, 'setExchangeRate', { date: '2026-05-16', currency: 'EUR', rate: 1.1 });
  await applyMutation(exec, 'createTransfer', {
    fromAccountId: 'a1', toAccountId: 'a2', fromAmount: 100, toAmount: 90, date: '2026-05-16',
  });

  const report = await transactionsReport(exec, { ledgerId: 'l1' }, AT);
  expect(report).not.toBeNull();
  if (!report) return;
  // Account legs: -100 USD out, +90 EUR = +99 USD in, so the accounts lost 1
  // USD to the FX residue leg (which is a category leg, not an account leg).
  const byAccount = report.byAccount.reduce((s, r) => s + r.amount, 0);
  expect(byAccount).toBeCloseTo(-1, 6);
  expect(report.totals.income).toBe(0);
  expect(report.totals.expenses).toBe(0);
  expect(report.totals.net).toBeCloseTo(-1, 6);

  // The summary rows foot to Net: the transfer FX residue gets its own row.
  const { text } = validatePdf(renderTransactionsReportPdf(report, 'en'));
  expect(text).toContain('Transfer / FX');
  expect(text).toContain('-1.00 USD');
});

test('report: a long amount is never truncated', () => {
  const report = fixture({
    ledger: { id: 'tokyo', name: 'Tokyo', currency: 'JPY' },
    transactions: [
      {
        date: '2026-05-01',
        time: '09:00',
        description: 'A very long merchant description that has to give way before the amount does',
        kind: 'expense',
        status: 'confirmed',
        accounts: 'Some very long account name',
        category: 'A rather long category name',
        amount: -12345678.9,
      },
    ],
    byAccount: [{ name: 'Some very long account name', entries: 1, amount: -12345678.9 }],
    byCategory: [{ name: 'A rather long category name', kind: 'expense', entries: 1, amount: 12345678.9 }],
    totals: { income: 0, expenses: 12345678.9, adjustments: 0, net: -12345678.9 },
  });
  const { text } = validatePdf(renderTransactionsReportPdf(report));
  expect(text).toContain('-12,345,679 JPY');
  expect(text).not.toContain('-12,345,679.9');
});

test('report: non-Latin names print as themselves, and labels follow the locale', () => {
  const report = fixture({
    ledger: { id: 'cn', name: '家庭账本', currency: 'CNY' },
    from: '2026-01-01',
    to: '2026-01-31',
    byAccount: [{ name: '招商银行', entries: 2, amount: -12.5 }],
    byCategory: [{ name: '餐饮', kind: 'expense', entries: 2, amount: 12.5 }],
    transactions: [
      {
        date: '2026-01-02',
        time: '08:00',
        description: '星巴克',
        kind: 'expense',
        status: 'pending',
        accounts: '信用卡',
        category: '餐饮',
        amount: -12.5,
      },
    ],
    totals: { income: 0, expenses: 12.5, adjustments: 0, net: -12.5 },
  });

  const en = validatePdf(renderTransactionsReportPdf(report)).text;
  for (const shown of ['家庭账本', '招商银行', '星巴克', '信用卡', '餐饮']) expect(en).toContain(shown);
  expect(en).toContain('By account');
  expect(en).toContain('By category');
  expect(en).toContain('[pending]');
  expect(en).toContain('Period: 2026-01-01 to 2026-01-31');

  const zh = validatePdf(renderTransactionsReportPdf(report, 'zh-CN')).text;
  for (const shown of ['家庭账本', '招商银行', '星巴克']) expect(zh).toContain(shown);
  expect(zh).toContain('按账户');
  expect(zh).toContain('按类别');
  expect(zh).toContain('汇总');
  expect(zh).toContain('期间:2026-01-01 至 2026-01-31');
  expect(zh).toContain('[待处理]');
  expect(zh).not.toContain('By account');

  // Any other tag is English.
  expect(validatePdf(renderTransactionsReportPdf(report, 'fr-FR')).text).toContain('By account');
});

test('report: money formatting uses the currency minor units', () => {
  expect(formatMoney(1234.5, 'JPY', 'en')).toBe('1,235 JPY');
  expect(formatMoney(-1234.5678, 'BHD', 'en')).toBe('-1,234.568 BHD');
  expect(formatMoney(1234.5, 'USD')).toBe('1,234.50 USD');
  // zh-CN and en share grouping/separators; locale visibility is covered by
  // the zh-CN PDF label assertions above.
});

test('report: a JPY PDF prints whole yen and zh-CN labels the income row', () => {
  const report = fixture({
    ledger: { id: 'tokyo', name: '东京', currency: 'JPY' },
    totals: { income: 34800, expenses: 1200.4, adjustments: 0, net: 33599.6 },
  });
  const en = validatePdf(renderTransactionsReportPdf(report, 'en')).text;
  expect(en).toContain('34,800 JPY');
  expect(en).toContain('1,200 JPY');
  expect(en).not.toContain('34,800.00 JPY');
  const zh = validatePdf(renderTransactionsReportPdf(report, 'zh-CN')).text;
  expect(zh).toContain('收入');
  expect(zh).toContain('34,800 JPY');
});

test('report: formatting helpers', () => {
  expect(formatMoney(-1234.5, 'USD')).toBe('-1,234.50 USD');
  expect(formatMoney(0, 'SGD')).toBe('0.00 SGD');
  expect(formatPeriod(null, null)).toBe('All time');
  expect(formatPeriod('2026-05-01', null)).toBe('2026-05-01 to today');
  expect(formatPeriod(null, '2026-05-31')).toBe('beginning to 2026-05-31');
  expect(formatPeriod(null, null, 'zh-CN')).toBe('全部时间');
  expect(formatPeriod('2026-05-01', '2026-05-31', 'zh-CN')).toBe('2026-05-01 至 2026-05-31');
});
