import type { Exec } from '../../core/repo';
import type { MutationOutcome } from '../../core/locked-entries';
import type { ActionName, Args } from '@/shared/api/actions';
import { I18nError } from '@/shared/i18n-error';
import { editTransaction } from './edit-transaction';
import { restoreDeleted } from './undo-delete';
import { setExchangeRate, deleteExchangeRate } from './system';
import { setMobileTabIds, setDisplayCurrency } from '../_shared/mobile-tabs';
import { mergeBackupConfig } from '../_shared/backup-config';
import { isCalendarDate } from '../_shared/accepted';
import { takeUndo } from '../_shared/undo-offer';
import { resetDb } from '../_shared/reset-tables';
import { setBudgetOrder, setLedgerOrder, setTrackedCurrencies } from '../_shared/manual-order';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void | MutationOutcome>;

const str = (v: unknown) => String(v);

/** A list argument for the order / tracked-currency setters: it must be an
 *  array of strings. Unlike the older mobile-tabs handler, malformed input is
 *  refused rather than coerced — a missing or mistyped field used to become
 *  `[]` and wipe the stored value. The native setters fail on a type mismatch
 *  too. */
function stringList(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    throw new I18nError('error.invalidArgs', {}, 'Invalid arguments for this action');
  }
  return v;
}

/** An order names real rows exactly once. The native projection tolerates a
 *  stale id on READ (a row deleted after the last drag); a WRITE that names one
 *  is a client bug, so it is refused here rather than stored. */
function assertOrderIds(ids: string[], known: Set<string>): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (!known.has(id)) {
      throw new I18nError('error.order.unknownId', { id }, `Unknown id "${id}"`);
    }
    if (seen.has(id)) {
      throw new I18nError('error.order.duplicateId', { id }, `The order repeats "${id}"`);
    }
    seen.add(id);
  }
}

export const handlers = {
  editTransaction,
  undoDelete: async (exec, args: Args['undoDelete']) => {
    const deleted = takeUndo(exec, args.token);
    if (deleted) await restoreDeleted(exec, deleted);
  },
  setExchangeRate: async (exec, args: Args['setExchangeRate']) => {
    const date = str(args.date);
    const currency = str(args.currency).trim().toUpperCase();
    const rate = Number(args.rate);
    // The rate of a day that was stored may still be put right.
    const stored = async () => (await exec('SELECT 1 FROM exchange_rates WHERE date = ? AND currency = ?', [date, currency])).length > 0;
    if (!isCalendarDate(date) && !(await stored())) throw new I18nError('error.fx.dateFormat', {}, 'Date must be YYYY-MM-DD');
    if (!currency) throw new I18nError('error.required.currency', {}, 'Currency is required');
    if (!(rate > 0 && Number.isFinite(rate))) throw new I18nError('error.fx.rateGt0', {}, 'Rate must be greater than 0');
    if (currency === 'USD') throw new I18nError('error.fx.usdHub', {}, 'USD is the hub currency and is not stored');
    return setExchangeRate(exec, {
      date,
      currency,
      rate,
      source: args.source ? str(args.source) : null,
    });
  },
  deleteExchangeRate: (exec, args: Args['deleteExchangeRate']) =>
    deleteExchangeRate(exec, str(args.date), str(args.currency).toUpperCase()),
  setMobileTabIds: (exec, args: Args['setMobileTabIds']) =>
    setMobileTabIds(exec, stringList(args.ids)),
  setDisplayCurrency: (exec, args: Args['setDisplayCurrency']) =>
    setDisplayCurrency(exec, str(args.ledgerId), str(args.currency)),
  setBudgetOrder: async (exec, args: Args['setBudgetOrder']) => {
    const budgetIds = stringList(args.budgetIds);
    const ledgerId = typeof args.ledgerId === 'string' ? args.ledgerId.trim() : '';
    if (!ledgerId) throw new I18nError('error.required.ledgerId', {}, 'ledgerId is required');
    if (!(await exec('SELECT 1 FROM ledgers WHERE id = ?', [ledgerId])).length) {
      throw new I18nError('error.notFound.ledger', {}, 'Ledger not found');
    }
    const known = new Set(
      (await exec('SELECT id FROM budgets WHERE ledger_id = ?', [ledgerId])).map((r) => String(r.id)),
    );
    assertOrderIds(budgetIds, known);
    await setBudgetOrder(exec, ledgerId, budgetIds);
  },
  setLedgerOrder: async (exec, args: Args['setLedgerOrder']) => {
    const ledgerIds = stringList(args.ledgerIds);
    const known = new Set((await exec('SELECT id FROM ledgers')).map((r) => String(r.id)));
    assertOrderIds(ledgerIds, known);
    await setLedgerOrder(exec, ledgerIds);
  },
  setTrackedCurrencies: (exec, args: Args['setTrackedCurrencies']) =>
    setTrackedCurrencies(exec, stringList(args.codes)),
  setBackupFrequency: async (exec, args: Args['setBackupFrequency']) => {
    const ms = Number(args.frequencyMs);
    const next = Number.isFinite(ms) ? Math.trunc(ms) : 60 * 60 * 1000;
    await mergeBackupConfig(exec, { frequencyMs: next });
  },
  setBackupRetention: async (exec, args: Args['setBackupRetention']) => {
    const n = Number(args.retention);
    const next = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 14;
    await mergeBackupConfig(exec, { retention: next });
  },
  reset: (exec, _args: Args['reset']) => resetDb(exec),
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;
