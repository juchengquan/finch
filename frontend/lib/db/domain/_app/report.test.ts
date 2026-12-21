import { test, expect } from 'bun:test';
import { seededAndAudited } from '@/lib/db/core/test-utils';
import { transactionsReport } from '@/lib/db/queries/report';
import { renderTransactionsReportPdf, formatMoney, formatPeriod } from '@/lib/report/transactions-report';
import { validatePdf } from '@/lib/report/pdf-test-utils';
import type { TransactionsReport } from '@/lib/db/domain/_app/report.types';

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
  expect(text).toContain('-12,345,678.90 JPY');
  expect(text).not.toContain('-12,345,678.9...');
});

test('report: formatting helpers', () => {
  expect(formatMoney(-1234.5, 'USD')).toBe('-1,234.50 USD');
  expect(formatMoney(0, 'SGD')).toBe('0.00 SGD');
  expect(formatPeriod(null, null)).toBe('All time');
  expect(formatPeriod('2026-05-01', null)).toBe('2026-05-01 to today');
  expect(formatPeriod(null, '2026-05-31')).toBe('beginning to 2026-05-31');
});
