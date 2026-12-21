// The data behind the PDF report (app/api/export/report): one ledger's
// transactions over a date range, plus the account and category summaries.
// Amounts are in the ledger's base currency; every row here comes from the
// entry/posting model, so nothing is double counted.

import type { Exec, Row } from '../core/repo';
import type {
  ReportFilter,
  ReportLedger,
  ReportSummaryRow,
  ReportTransaction,
  TransactionsReport,
} from '@/lib/db/domain/_app/report.types';

const str = (v: unknown): string => (v == null ? '' : String(v));
const amount = (v: unknown): number => Number(v ?? 0);

/** The ledger's date clause, shared by the three queries. */
function dateClause(filter: ReportFilter, bind: (string | number)[]): string {
  const parts: string[] = [];
  if (filter.from) {
    parts.push('e.date >= ?');
    bind.push(filter.from);
  }
  if (filter.to) {
    parts.push('e.date <= ?');
    bind.push(filter.to);
  }
  return parts.length ? ` AND ${parts.join(' AND ')}` : '';
}

async function resolveLedger(exec: Exec, ledgerId?: string): Promise<ReportLedger | null> {
  const rows = ledgerId
    ? await exec('SELECT id, name, base_currency AS currency FROM ledgers WHERE id = ?', [ledgerId])
    : await exec('SELECT id, name, base_currency AS currency FROM ledgers ORDER BY is_default DESC, name LIMIT 1');
  if (!rows.length) return null;
  const r = rows[0];
  return { id: str(r.id), name: str(r.name), currency: str(r.currency) };
}

/** The report for one ledger (the default one when no id is given), or null
 *  when the asked-for ledger does not exist. */
export async function transactionsReport(
  exec: Exec,
  filter: ReportFilter = {},
  generatedAt: string = new Date().toISOString(),
): Promise<TransactionsReport | null> {
  const ledger = await resolveLedger(exec, filter.ledgerId);
  if (!ledger) return null;

  const bind: (string | number)[] = [ledger.id];
  const dates = dateClause(filter, bind);

  const txRows: Row[] = await exec(
    `SELECT e.id, e.date, e.time, e.kind, e.status, COALESCE(e.description, '') AS description,
            (SELECT GROUP_CONCAT(name, ', ') FROM (
               SELECT DISTINCT a.name AS name
                 FROM postings p JOIN accounts a ON a.id = p.account_id
                WHERE p.entry_id = e.id)) AS accounts,
            (SELECT GROUP_CONCAT(name, ', ') FROM (
               SELECT DISTINCT c.name AS name
                 FROM postings p JOIN categories c ON c.id = p.category_id
                WHERE p.entry_id = e.id AND c.kind != 'equity')) AS category,
            (SELECT COALESCE(SUM(p.amount_base), 0)
               FROM postings p
              WHERE p.entry_id = e.id AND p.account_id IS NOT NULL) AS amount
       FROM entries e
      WHERE e.ledger_id = ? AND e.kind != 'opening'${dates}
      ORDER BY e.date, e.time, e.created_at`,
    bind,
  );

  const transactions: ReportTransaction[] = txRows.map((r) => {
    const category = str(r.category);
    return {
      date: str(r.date),
      time: str(r.time),
      description: str(r.description) || category || str(r.kind),
      kind: str(r.kind),
      status: str(r.status),
      accounts: str(r.accounts),
      category,
      amount: amount(r.amount),
    };
  });

  const accountRows: Row[] = await exec(
    `SELECT a.name AS name, COUNT(DISTINCT e.id) AS entries, COALESCE(SUM(p.amount_base), 0) AS amount
       FROM postings p
       JOIN entries e ON e.id = p.entry_id
       JOIN accounts a ON a.id = p.account_id
      WHERE e.ledger_id = ? AND e.kind != 'opening'${dates}
      GROUP BY a.id, a.name
      ORDER BY a.name`,
    bind,
  );

  const categoryRows: Row[] = await exec(
    `SELECT c.name AS name, c.kind AS kind, COUNT(DISTINCT e.id) AS entries,
            COALESCE(SUM(p.amount_base), 0) AS amount
       FROM postings p
       JOIN entries e ON e.id = p.entry_id
       JOIN categories c ON c.id = p.category_id
      WHERE e.ledger_id = ? AND e.kind != 'opening' AND c.kind != 'equity'${dates}
      GROUP BY c.id, c.name, c.kind
      ORDER BY c.kind, ABS(SUM(p.amount_base)) DESC, c.name`,
    bind,
  );

  const byAccount: ReportSummaryRow[] = accountRows.map((r) => ({
    name: str(r.name),
    entries: Number(r.entries ?? 0),
    amount: amount(r.amount),
  }));
  const byCategory: ReportSummaryRow[] = categoryRows.map((r) => ({
    name: str(r.name),
    kind: str(r.kind),
    entries: Number(r.entries ?? 0),
    amount: amount(r.amount),
  }));

  // Expense category legs are positive (the spend), income ones negative.
  // `0 - x` rather than `-x` so an empty ledger gives 0, not -0.
  const expenses = byCategory.filter((r) => r.kind === 'expense').reduce((s, r) => s + r.amount, 0);
  const income = 0 - byCategory.filter((r) => r.kind === 'income').reduce((s, r) => s + r.amount, 0);

  return {
    ledger,
    from: filter.from ?? null,
    to: filter.to ?? null,
    generatedAt,
    transactions,
    byAccount,
    byCategory,
    totals: { income, expenses, net: income - expenses },
  };
}
