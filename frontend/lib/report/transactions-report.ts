// Lays the report data out as a printable A4 PDF: a header, the income/
// expense totals, the account and category summaries, then the transaction
// list, paginated with repeating table headers.
//
// Tables are monospaced (Courier): with a fixed character width every column
// lines up exactly, so the layout needs no font-metrics table.

import { PdfDocument, PdfPage, PAGE_HEIGHT, PAGE_WIDTH } from './pdf';
import type { ReportSummaryRow, TransactionsReport } from '@/lib/db/domain/_app/report.types';

const MARGIN = 42;
const RIGHT = PAGE_WIDTH - MARGIN;
/** Keep this much clear at the bottom for the footer. */
const BOTTOM = 62;

const MONO_SIZE = 8;
const CHAR_W = MONO_SIZE * 0.6; // Courier: 600/1000 em
const ROW_H = MONO_SIZE + 3.4;
/** How many characters one table line can hold inside the margins. */
const MAX_CHARS = Math.floor((RIGHT - MARGIN) / CHAR_W);

interface Column {
  header: string;
  chars: number;
  align?: 'right';
}

/** Right-aligned (numeric) cells are never truncated: their column grows to
 *  the widest value. If the line no longer fits, the space comes out of the
 *  widest left-aligned text columns instead. */
function fitColumns(cols: Column[], rows: string[][]): Column[] {
  const out = cols.map((c) => ({ ...c }));
  out.forEach((c, i) => {
    if (c.align === 'right') {
      c.chars = Math.max(c.chars, c.header.length, ...rows.map((r) => (r[i] ?? '').length));
    }
  });
  const total = () => out.reduce((s, c) => s + c.chars, 0) + (out.length - 1);
  const shrinkable = out
    .map((c, i) => ({ i, chars: c.chars }))
    .filter(({ i }) => out[i].align !== 'right')
    .sort((a, b) => b.chars - a.chars);
  for (const { i } of shrinkable) {
    const over = total() - MAX_CHARS;
    if (over <= 0) break;
    out[i].chars -= Math.min(over, Math.max(0, out[i].chars - 12));
  }
  return out;
}

const pad = (value: string, chars: number, align?: 'right'): string => {
  if (align === 'right') return value.padStart(chars);
  return value.length > chars ? (chars > 3 ? `${value.slice(0, chars - 3)}...` : value.slice(0, chars)) : value.padEnd(chars);
};

const line = (cells: string[], cols: Column[]): string =>
  cells.map((c, i) => pad(c, cols[i].chars, cols[i].align)).join(' ');

/** Money in the ledger's base currency, signed and grouped: "-1,234.50 USD". */
export function formatMoney(value: number, currency: string): string {
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value < 0 ? '-' : ''}${abs} ${currency}`;
}

/** The date range as the report states it. */
export function formatPeriod(from: string | null, to: string | null): string {
  if (!from && !to) return 'All time';
  return `${from ?? 'beginning'} to ${to ?? 'today'}`;
}

class Layout {
  private page: PdfPage;
  private y: number;

  constructor(private readonly doc: PdfDocument) {
    this.page = doc.addPage();
    this.y = MARGIN + 14;
  }

  private newPage(): void {
    this.page = this.doc.addPage();
    this.y = MARGIN + 6;
    this.page.text(MARGIN, this.y, 'finch · Transactions report (continued)', { size: 9, gray: 0.45 });
    this.y += 16;
  }

  private ensure(height: number): void {
    if (this.y + height > PAGE_HEIGHT - BOTTOM) this.newPage();
  }

  text(value: string, opts: { size?: number; bold?: boolean; gray?: number } = {}): void {
    this.ensure((opts.size ?? 10) + 2);
    this.page.text(MARGIN, this.y, value, opts);
    this.y += (opts.size ?? 10) + 4;
  }

  gap(height: number): void {
    this.y += height;
  }

  heading(title: string): void {
    this.ensure(34);
    this.y += 8;
    this.page.text(MARGIN, this.y, title, { size: 11, bold: true });
    this.y += 5;
    this.page.rule(MARGIN, this.y, RIGHT, { gray: 0.55, width: 0.7 });
    this.y += 12;
  }

  table(columns: Column[], rows: string[][]): void {
    const cols = fitColumns(columns, rows);
    this.ensure(ROW_H * 2);
    this.page.text(MARGIN, this.y, line(cols.map((c) => c.header), cols), { size: MONO_SIZE, monoBold: true });
    this.y += 2;
    this.page.rule(MARGIN, this.y, RIGHT, { gray: 0.8, width: 0.4 });
    this.y += MONO_SIZE + 3;
    if (rows.length === 0) {
      this.page.text(MARGIN, this.y, 'None.', { size: 9, gray: 0.5 });
      this.y += 13;
      return;
    }
    for (const row of rows) {
      if (this.y > PAGE_HEIGHT - BOTTOM) {
        this.newPage();
        this.page.text(MARGIN, this.y, line(cols.map((c) => c.header), cols), { size: MONO_SIZE, monoBold: true });
        this.y += 2;
        this.page.rule(MARGIN, this.y, RIGHT, { gray: 0.8, width: 0.4 });
        this.y += MONO_SIZE + 3;
      }
      this.page.text(MARGIN, this.y, line(row, cols), { size: MONO_SIZE });
      this.y += ROW_H;
    }
  }
}

const ACCOUNT_COLS: Column[] = [
  { header: 'Account', chars: 46 },
  { header: 'Entries', chars: 8, align: 'right' },
  { header: 'Net', chars: 16, align: 'right' },
];

const CATEGORY_COLS: Column[] = [
  { header: 'Category', chars: 38 },
  { header: 'Kind', chars: 8 },
  { header: 'Entries', chars: 8, align: 'right' },
  { header: 'Amount', chars: 16, align: 'right' },
];

const summaryRow = (row: ReportSummaryRow, currency: string): string[] => [
  row.name,
  row.kind ?? '',
  String(row.entries),
  formatMoney(row.amount, currency),
];

const TRANSACTION_COLS: Column[] = [
  { header: 'Date', chars: 10 },
  { header: 'Account', chars: 18 },
  { header: 'Description', chars: 40 },
  { header: 'Category', chars: 20 },
  { header: 'Amount', chars: 13, align: 'right' },
];

export function renderTransactionsReportPdf(report: TransactionsReport): Uint8Array {
  const { ledger, from, to, generatedAt, totals } = report;
  const doc = new PdfDocument({
    title: `finch · Transactions report · ${ledger.name}`,
    author: 'finch',
    subject: `Transactions ${formatPeriod(from, to)}`,
    footerLeft: `finch · ${ledger.name} · ${formatPeriod(from, to)} · generated ${generatedAt}`,
  });
  const l = new Layout(doc);

  l.text('finch', { size: 20, bold: true });
  l.text('Transactions report', { size: 14, bold: true });
  l.gap(2);
  l.text(`${ledger.name} · ${ledger.currency}`, { size: 10 });
  l.text(`Period: ${formatPeriod(from, to)}`, { size: 10, gray: 0.35 });
  l.text(`Generated: ${generatedAt}`, { size: 9, gray: 0.45 });

  l.heading('Summary');
  const totalsCols: Column[] = [
    { header: 'Total', chars: 18 },
    { header: 'Amount', chars: 16, align: 'right' },
  ];
  const totalRows = [
    ['Income', formatMoney(totals.income, ledger.currency)],
    ['Expenses', formatMoney(totals.expenses, ledger.currency)],
  ];
  if (totals.adjustments !== 0) totalRows.push(['Adjustments', formatMoney(totals.adjustments, ledger.currency)]);
  totalRows.push(['Net', formatMoney(totals.net, ledger.currency)]);
  l.table(totalsCols, totalRows);
  const pending = report.transactions.filter((t) => t.status === 'pending').length;
  if (pending > 0) {
    l.text(
      `${pending} pending transaction${pending === 1 ? '' : 's'} listed below ${pending === 1 ? 'is' : 'are'} excluded from the summary.`,
      { size: 8.5, gray: 0.45 },
    );
  }

  l.heading('By account');
  l.table(
    ACCOUNT_COLS,
    report.byAccount.map((r) => [r.name, String(r.entries), formatMoney(r.amount, ledger.currency)]),
  );

  l.heading('By category');
  l.table(CATEGORY_COLS, report.byCategory.map((r) => summaryRow(r, ledger.currency)));

  l.heading('Transactions');
  l.table(
    TRANSACTION_COLS,
    report.transactions.map((t) => [
      t.date,
      t.accounts,
      `${t.description}${t.status === 'pending' ? ' [pending]' : ''}`,
      t.category || t.kind.charAt(0).toUpperCase() + t.kind.slice(1),
      formatMoney(t.amount, ledger.currency),
    ]),
  );

  return doc.build();
}
