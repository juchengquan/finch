import { test, expect } from 'bun:test';
import { seededAndAudited } from '@/lib/db/core/test-utils';
import { transactionsReport } from '@/lib/db/queries/report';
import { renderTransactionsReportPdf, formatMoney, formatPeriod } from '@/lib/report/transactions-report';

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

  // Every transaction is inside the range, and the list is one row per entry.
  expect(report.transactions.length).toBeGreaterThan(0);
  expect(report.transactions.every((t) => t.date >= '2025-06-01' && t.date <= '2025-06-30')).toBe(true);
  expect(new Set(report.transactions.map((t) => `${t.date}|${t.description}|${t.amount}`)).size).toBeGreaterThan(0);

  expect(report.byAccount.length).toBeGreaterThan(0);
  expect(report.byCategory.length).toBeGreaterThan(0);

  // Totals are derived from the category summary, not stored twice.
  const expenses = report.byCategory.filter((r) => r.kind === 'expense').reduce((s, r) => s + r.amount, 0);
  const income = -report.byCategory.filter((r) => r.kind === 'income').reduce((s, r) => s + r.amount, 0);
  expect(report.totals.expenses).toBeCloseTo(expenses, 6);
  expect(report.totals.income).toBeCloseTo(income, 6);
  expect(report.totals.net).toBeCloseTo(income - expenses, 6);
});

test('report: an empty range is a valid, all-zero report', async () => {
  const exec = await seededAndAudited();
  const report = await transactionsReport(exec, { ledgerId: 'personal', from: '1999-01-01', to: '1999-12-31' }, AT);
  expect(report).not.toBeNull();
  if (!report) return;
  expect(report.transactions).toEqual([]);
  expect(report.byAccount).toEqual([]);
  expect(report.byCategory).toEqual([]);
  expect(report.totals).toEqual({ income: 0, expenses: 0, net: 0 });
});

test('report: no ledger id means the default ledger; an unknown id is null', async () => {
  const exec = await seededAndAudited();
  const fallback = await transactionsReport(exec, {}, AT);
  expect(fallback?.ledger.id).toBe('personal');
  expect(await transactionsReport(exec, { ledgerId: 'nope' }, AT)).toBeNull();
});

test('report: renders a valid-looking PDF for data and for an empty range', async () => {
  const exec = await seededAndAudited();
  const full = await transactionsReport(exec, { ledgerId: 'personal' }, AT);
  expect(full).not.toBeNull();
  if (!full) return;
  const bytes = renderTransactionsReportPdf(full);
  const text = Buffer.from(bytes).toString('latin1');
  expect(text.startsWith('%PDF-1.4')).toBe(true);
  expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  expect(text).toContain('Transactions report');
  expect(text).toContain('By account');
  expect(text).toContain('By category');
  expect(text).toContain('Personal');

  const empty = await transactionsReport(exec, { ledgerId: 'personal', from: '1999-01-01', to: '1999-12-31' }, AT);
  expect(empty).not.toBeNull();
  if (!empty) return;
  const emptyText = Buffer.from(renderTransactionsReportPdf(empty)).toString('latin1');
  expect(emptyText).toContain('None.');
  expect(emptyText).toContain('1999-01-01 to 1999-12-31');
});

test('report: formatting helpers', () => {
  expect(formatMoney(-1234.5, 'USD')).toBe('-1,234.50 USD');
  expect(formatMoney(0, 'SGD')).toBe('0.00 SGD');
  expect(formatPeriod(null, null)).toBe('All time');
  expect(formatPeriod('2026-05-01', null)).toBe('2026-05-01 to today');
  expect(formatPeriod(null, '2026-05-31')).toBe('beginning to 2026-05-31');
});
