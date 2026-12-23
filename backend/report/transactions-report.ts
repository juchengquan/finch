// Lays the report data out as a printable A4 PDF: a header, the income/
// expense totals, the account and category summaries, then the transaction
// list, paginated with repeating table headers.
//
// Text is Noto Sans SC (backend/report/font.ts), so every script the font covers
// prints as itself: Chinese merchant, account and category names included.
// Nothing is monospaced any more, so columns are laid out in points measured
// with the font's own metrics: right-aligned (numeric) columns keep their full
// width, and the left-aligned text columns share what is left.

import { PdfDocument, PdfPage, PAGE_HEIGHT, PAGE_WIDTH } from './pdf';
import { measureText, FontWeight } from './font';
import { fill, reportLabels, normalizeReportLocale, ReportLabels } from './labels';
import { minorUnits } from '@/shared/currency';
import { roundToMinorUnits } from '@/shared/round';
import type { ReportSummaryRow, TransactionsReport } from '@/backend/db/domain/_app/report.types';

const MARGIN = 42;
const RIGHT = PAGE_WIDTH - MARGIN;
/** Keep this much clear at the bottom for the footer. */
const BOTTOM = 62;

const SIZE = 8;
const ROW_H = SIZE + 3.4;
/** Space between table columns, in points. */
const GAP = 6;

interface Column {
  header: string;
  /** Smallest width the column may shrink to, in points. */
  min: number;
  align?: 'right';
  /** Relative share of leftover width (left-aligned columns only). */
  grow?: number;
}

/** Column widths in points. Numeric columns are sized to their widest value and
 *  never shrink; text columns start at their content width and then give up (or
 *  take up) space to fit the page. */
function columnWidths(cols: Column[], rows: string[][]): number[] {
  const available = RIGHT - MARGIN - GAP * (cols.length - 1);
  const wanted = cols.map((c, i) =>
    Math.max(measureText(c.header, SIZE, 'bold'), ...rows.map((r) => measureText(r[i] ?? '', SIZE))),
  );
  const fixed = cols.map((c) => c.align === 'right');
  const widths = cols.map((c, i) => (fixed[i] ? wanted[i] : Math.max(c.min, wanted[i])));

  const total = () => widths.reduce((s, w) => s + w, 0);
  if (total() > available) {
    // Shrink the text columns proportionally to the room above their minimum.
    const over = total() - available;
    const room = cols.map((c, i) => (fixed[i] ? 0 : Math.max(0, widths[i] - c.min)));
    const roomTotal = room.reduce((s, r) => s + r, 0);
    if (roomTotal > 0) {
      cols.forEach((_, i) => {
        widths[i] -= Math.min(room[i], (over * room[i]) / roomTotal);
      });
    }
    // Still too wide (very long numbers): scale everything, and let the cell
    // truncation keep the text inside its column.
    const after = total();
    if (after > available) {
      for (let i = 0; i < widths.length; i++) widths[i] *= available / after;
    }
  } else if (total() < available) {
    const growers = cols.map((c, i) => (fixed[i] ? -1 : i)).filter((i) => i >= 0);
    const weight = growers.reduce((s, i) => s + (cols[i].grow ?? 1), 0);
    const extra = available - total();
    for (const i of growers) widths[i] += (extra * (cols[i].grow ?? 1)) / weight;
  }
  return widths;
}

/** `value` cut to `width` points with an ellipsis; whole code points only. */
function fitText(value: string, width: number, weight: FontWeight = 'regular'): string {
  if (measureText(value, SIZE, weight) <= width) return value;
  const chars = Array.from(value);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measureText(`${chars.slice(0, mid).join('')}…`, SIZE, weight) <= width) lo = mid;
    else hi = mid - 1;
  }
  return lo === 0 ? '' : `${chars.slice(0, lo).join('')}…`;
}

/** Money in the ledger's base currency, signed and grouped in the active
 *  report locale, to the currency's own minor units: "-1,234.50 USD",
 *  "1,235 JPY", "-1,234.568 BHD". */
export function formatMoney(value: number, currency: string, locale?: string): string {
  const digits = minorUnits(currency);
  const abs = Math.abs(value).toLocaleString(normalizeReportLocale(locale), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${value < 0 ? '-' : ''}${abs} ${currency}`;
}

/** The date range as the report states it. */
export function formatPeriod(from: string | null, to: string | null, locale?: string): string {
  const l = reportLabels(locale);
  if (!from && !to) return l.allTime;
  return fill(l.range, { from: from ?? l.beginning, to: to ?? l.today });
}

class Layout {
  private page: PdfPage;
  private y: number;

  constructor(
    private readonly doc: PdfDocument,
    private readonly labels: ReportLabels,
  ) {
    this.page = doc.addPage();
    this.y = MARGIN + 14;
  }

  private newPage(): void {
    this.page = this.doc.addPage();
    this.y = MARGIN + 6;
    this.page.text(MARGIN, this.y, this.labels.continued, { size: 9, gray: 0.45 });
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

  private row(cells: string[], cols: Column[], widths: number[], weight: FontWeight): void {
    let x = MARGIN;
    cells.forEach((cell, i) => {
      const value = fitText(cell, widths[i], weight);
      const w = measureText(value, SIZE, weight);
      const tx = cols[i].align === 'right' ? x + widths[i] - w : x;
      this.page.text(tx, this.y, value, { size: SIZE, bold: weight === 'bold' });
      x += widths[i] + GAP;
    });
  }

  table(columns: Column[], rows: string[][]): void {
    const widths = columnWidths(columns, rows);
    const header = (): void => {
      this.row(columns.map((c) => c.header), columns, widths, 'bold');
      this.y += 2;
      this.page.rule(MARGIN, this.y, RIGHT, { gray: 0.8, width: 0.4 });
      this.y += SIZE + 3;
    };
    this.ensure(ROW_H * 2);
    header();
    if (rows.length === 0) {
      this.page.text(MARGIN, this.y, this.labels.none, { size: 9, gray: 0.5 });
      this.y += 13;
      return;
    }
    for (const cells of rows) {
      if (this.y > PAGE_HEIGHT - BOTTOM) {
        this.newPage();
        header();
      }
      this.row(cells, columns, widths, 'regular');
      this.y += ROW_H;
    }
  }
}

export function renderTransactionsReportPdf(report: TransactionsReport, locale?: string): Uint8Array {
  const { ledger, from, to, generatedAt, totals } = report;
  const l = reportLabels(locale);
  const period = formatPeriod(from, to, locale);
  const doc = new PdfDocument({
    title: `finch · ${l.transactionsTitle} · ${ledger.name}`,
    author: 'finch',
    subject: `${l.transactionsTitle} · ${period}`,
    footerLeft: `finch · ${ledger.name} · ${period} · ${fill(l.generated, { when: generatedAt })}`,
  });
  const layout = new Layout(doc, l);

  layout.text('finch', { size: 20, bold: true });
  layout.text(l.transactionsTitle, { size: 14, bold: true });
  layout.gap(2);
  layout.text(`${ledger.name} · ${ledger.currency}`, { size: 10 });
  layout.text(fill(l.period, { period }), { size: 10, gray: 0.35 });
  layout.text(fill(l.generated, { when: generatedAt }), { size: 9, gray: 0.45 });

  layout.heading(l.summary);
  const totalsCols: Column[] = [
    { header: l.total, min: 60 },
    { header: l.amount, min: 60, align: 'right' },
  ];
  const totalRows = [
    [l.income, formatMoney(totals.income, ledger.currency, locale)],
    [l.expenses, formatMoney(totals.expenses, ledger.currency, locale)],
  ];
  if (totals.adjustments !== 0) totalRows.push([l.adjustments, formatMoney(totals.adjustments, ledger.currency, locale)]);
  // Net is the by-account total; when a cross-currency transfer leaves FX
  // residue the income/expense/adjustment rows do not foot to it on their own.
  const transferFx = roundToMinorUnits(
    totals.net - totals.income + totals.expenses - totals.adjustments,
    ledger.currency,
  );
  if (transferFx !== 0) totalRows.push([l.transferFx, formatMoney(transferFx, ledger.currency, locale)]);
  totalRows.push([l.net, formatMoney(totals.net, ledger.currency, locale)]);
  layout.table(totalsCols, totalRows);
  const pending = report.transactions.filter((t) => t.status === 'pending').length;
  if (pending > 0) {
    layout.text(fill(pending === 1 ? l.pendingOne : l.pendingMany, { count: pending }), {
      size: 8.5,
      gray: 0.45,
    });
  }

  layout.heading(l.byAccount);
  layout.table(
    [
      { header: l.account, min: 60, grow: 2 },
      { header: l.entries, min: 30, align: 'right' },
      { header: l.net, min: 60, align: 'right' },
    ],
    report.byAccount.map((r) => [r.name ?? '', String(r.entries), formatMoney(r.amount, ledger.currency, locale)]),
  );

  layout.heading(l.byCategory);
  const summaryRow = (r: ReportSummaryRow): string[] => [
    r.name ?? l.uncategorized,
    r.kind ?? '',
    String(r.entries),
    formatMoney(r.amount, ledger.currency, locale),
  ];
  layout.table(
    [
      { header: l.category, min: 50, grow: 2 },
      { header: l.kind, min: 30 },
      { header: l.entries, min: 30, align: 'right' },
      { header: l.amount, min: 60, align: 'right' },
    ],
    report.byCategory.map(summaryRow),
  );

  layout.heading(l.transactions);
  layout.table(
    [
      { header: l.date, min: 42 },
      { header: l.account, min: 45, grow: 1 },
      { header: l.description, min: 60, grow: 3 },
      { header: l.category, min: 40, grow: 1 },
      { header: l.amount, min: 55, align: 'right' },
    ],
    report.transactions.map((t) => [
      t.date,
      t.accounts,
      `${t.description}${t.status === 'pending' ? ` ${l.pending}` : ''}`,
      t.category || t.kind.charAt(0).toUpperCase() + t.kind.slice(1),
      formatMoney(t.amount, ledger.currency, locale),
    ]),
  );

  return doc.build();
}
