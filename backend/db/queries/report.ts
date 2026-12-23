// The data behind the PDF report (backend/api/export/report): one ledger's
// transactions over a date range, plus the account and category summaries.
// Amounts are in the ledger's base currency; every row here comes from the
// entry/posting model, so nothing is double counted.
//
// The summaries and totals count CONFIRMED entries only (the same rule the
// app selectors use); the transaction list keeps pending rows so they are
// visible, flagged as pending in the report.

import type { Exec, Row } from '../core/repo';
import { roundToMinorUnits } from '@/shared/round';
import type {
  ReportFilter,
  ReportLedger,
  ReportSummaryRow,
  ReportTransaction,
  TransactionsReport,
} from '@/backend/db/domain/_app/report.types';

const str = (v: unknown): string => (v == null ? '' : String(v));
const amount = (v: unknown): number => Number(v ?? 0);

/** The ledger's date clause (inclusive), shared by the queries. */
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

  // The list: one row per entry, pending included, newest last (a statement's
  // reading order). Amount = the entry's account legs, so a same-currency
  // transfer nets to 0, a cross-currency one leaves its FX residue, and a
  // purchase is negative cash out.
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

  // Summaries: confirmed only, matching the app's selectors.
  const confirmed = `${dates} AND e.status = 'confirmed'`;

  const accountRows: Row[] = await exec(
    `SELECT a.name AS name, COUNT(DISTINCT e.id) AS entries, COALESCE(SUM(p.amount_base), 0) AS amount
       FROM postings p
       JOIN entries e ON e.id = p.entry_id
       JOIN accounts a ON a.id = p.account_id
      WHERE e.ledger_id = ? AND e.kind != 'opening'${confirmed}
      GROUP BY a.id, a.name
      ORDER BY a.name`,
    bind,
  );

  // A leg with neither an account nor a category is money whose category was deleted,
  // or never chosen: a row of its own, so the rows add up to the totals.
  const categoryRows: Row[] = await exec(
    `SELECT c.name AS name,
            COALESCE(c.kind, CASE e.kind WHEN 'income' THEN 'income' ELSE 'expense' END) AS cat_kind,
            COUNT(DISTINCT e.id) AS entries, COALESCE(SUM(p.amount_base), 0) AS amount
       FROM postings p
       JOIN entries e ON e.id = p.entry_id
       LEFT JOIN categories c ON c.id = p.category_id
      WHERE e.ledger_id = ? AND e.kind != 'opening' AND p.account_id IS NULL
        AND (c.kind != 'equity' OR (c.id IS NULL AND e.kind IN ('income', 'expense', 'refund')))${confirmed}
      GROUP BY c.id, c.name, cat_kind
      ORDER BY cat_kind, ABS(SUM(p.amount_base)) DESC, c.name`,
    bind,
  );

  // Totals from the account legs by entry kind (netWorthExplained's shape):
  // income is the cash that came in even when the entry has no category. Net is
  // derived from the account legs themselves below, so it matches By account
  // even when a cross-currency transfer leaves an FX residue category leg.
  const kindRows: Row[] = await exec(
    `SELECT e.kind AS kind, COALESCE(SUM(p.amount_base), 0) AS amount
       FROM postings p
       JOIN entries e ON e.id = p.entry_id
      WHERE e.ledger_id = ? AND e.kind != 'opening' AND p.account_id IS NOT NULL${confirmed}
      GROUP BY e.kind`,
    bind,
  );

  const byAccount: ReportSummaryRow[] = accountRows.map((r) => ({
    name: str(r.name),
    entries: Number(r.entries ?? 0),
    amount: amount(r.amount),
  }));
  const byCategory: ReportSummaryRow[] = categoryRows.map((r) => ({
    name: r.name == null ? null : str(r.name),
    kind: str(r.cat_kind),
    entries: Number(r.entries ?? 0),
    amount: amount(r.amount),
  }));

  let income = 0;
  let expenses = 0;
  let adjustments = 0;
  for (const r of kindRows) {
    const kind = str(r.kind);
    const value = amount(r.amount);
    if (kind === 'income') income += value;
    // The account leg is negative for a spend and positive for a refund, so
    // subtracting nets a refund against the period's expenses.
    else if (kind === 'expense' || kind === 'refund') expenses -= value;
    else if (kind === 'adjustment' || kind === 'interledger') adjustments += value;
  }
  const cur = ledger.currency;
  income = roundToMinorUnits(income, cur);
  expenses = roundToMinorUnits(expenses, cur);
  adjustments = roundToMinorUnits(adjustments, cur);
  const net = roundToMinorUnits(byAccount.reduce((s, r) => s + r.amount, 0), cur);

  return {
    ledger,
    from: filter.from ?? null,
    to: filter.to ?? null,
    generatedAt,
    transactions,
    byAccount,
    byCategory,
    totals: {
      income,
      expenses,
      adjustments,
      // Equals the by-account total (account legs only, FX residue included in
      // their sum).
      net,
    },
  };
}
