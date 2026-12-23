import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '@/shared/api/actions';
import { I18nError } from '@/shared/i18n-error';
import {
  ensureInterledgerCategory,
  interledgerPair,
  postEntry,
  postTransfer,
  rebuildEntry,
  type EntryPatch,
} from '../../core/entries';
import { convertToBase } from '../../queries/rates';
import { checkAmount, checkDate, checkTime } from '../_shared/accepted';
import { alreadyAdded, type AddSaid } from '../_shared/caller-id';
import { refuseUnlessOpen } from '../_shared/open-occurrence';
import { newId } from '@/shared/ids';
import { roundToMinorUnits, sameStoredAmount } from '@/shared/round';
import { updateTransfer as qUpdateTransfer } from './queries';
import { deleteTransactionsWhole } from '../transactions/mutations';
import { undoable } from '../_app/undo-delete';
import type { MutationOutcome } from '../../core/locked-entries';
import { TRANSFER_ERROR_CODES } from './errors';
import type { InterledgerTransferInput, InterledgerTransferPatch, TransferPatch } from '@/shared/types/transfers';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void | MutationOutcome>;

const str = (v: unknown) => String(v);

// --- Cross-ledger transfers -------------------------------------------------

/** One end of a cross-ledger transfer, with the names stamped on the partner's
 *  half at write time. */
interface Endpoint {
  accountId: string;
  ledgerId: string;
  ledgerName: string;
  accountName: string;
  currency: string;
}

async function endpoint(exec: Exec, accountId: string): Promise<Endpoint> {
  const [r] = await exec(
    `SELECT a.ledger_id, a.name AS account_name, a.currency, l.name AS ledger_name
       FROM accounts a JOIN ledgers l ON l.id = a.ledger_id WHERE a.id = ?`,
    [accountId],
  );
  if (!r) throw new I18nError('error.notFound.account', {}, 'Account not found');
  return {
    accountId,
    ledgerId: String(r.ledger_id),
    ledgerName: String(r.ledger_name),
    accountName: String(r.account_name),
    currency: String(r.currency),
  };
}

/** "Travel · Travel Card" — the partner's book and account. */
const label = (e: Endpoint) => `${e.ledgerName} · ${e.accountName}`;

/** One half: a single account leg auto-balanced against this ledger's
 *  `interledger` equity category. */
async function postHalf(
  exec: Exec,
  side: Endpoint,
  partner: Endpoint,
  amount: number,
  a: InterledgerTransferInput,
  id?: string,
): Promise<string> {
  const category = await ensureInterledgerCategory(exec, side.ledgerId);
  const { entryId } = await postEntry(exec, {
    id,
    ledgerId: side.ledgerId,
    date: a.date,
    time: a.time ?? null,
    description: label(partner),
    kind: 'interledger',
    status: a.status,
    legs: [{ accountId: side.accountId, amount: roundToMinorUnits(amount, side.currency) }],
    autoBalanceCategoryId: category,
    notes: a.note ?? null,
    counterpartyId: null,
    skipRules: true,
  });
  return entryId;
}

/** Delete both halves of the pair `id` belongs to (deleting either half must
 *  not leave an orphan). Not part of a pair: deletes just what `id` names. A
 *  transfer is a transaction, so it goes the way every other one does. */
const deletePair = (exec: Exec, id: string): Promise<MutationOutcome> =>
  undoable(exec, [id], () => deleteTransactionsWhole(exec, [id]));

/** Both sides of a transfer, as an earlier try would have booked them. */
const saidTransfer = (args: Args['createTransfer'] | Args['createInterledgerTransfer']): AddSaid => ({
  legs: [
    { accountId: str(args.fromAccountId), amount: -Math.abs(Number(args.fromAmount)) },
    // Left out, it was worked out by the server.
    { accountId: str(args.toAccountId), amount: args.toAmount == null ? undefined : Math.abs(Number(args.toAmount)) },
  ],
  date: str(args.date), time: args.time, note: args.note, status: args.status,
});

export const handlers = {
  createTransfer: async (exec, args: Args['createTransfer']) => {
    const scheduled = args.sourceTemplateId
      ? { templateId: str(args.sourceTemplateId), date: str(args.occurrenceDate ?? args.date) }
      : undefined;
    if (await alreadyAdded(exec, args.id, { ...saidTransfer(args), scheduled })) return;
    checkDate(args.date);
    if (args.time) checkTime(args.time);
    if (args.occurrenceDate) checkDate(args.occurrenceDate);
    await refuseUnlessOpen(exec, { ...args, date: str(args.date), accountId: str(args.fromAccountId) });
    const fromId = str(args.fromAccountId);
    const toId = str(args.toAccountId);
    const fromAmount = Math.abs(Number(args.fromAmount));
    const explicitToAmount = args.toAmount != null ? Math.abs(Number(args.toAmount)) : null;
    const date = str(args.date);
    const time = args.time ? str(args.time) : null;
    const note = args.note ? str(args.note) : null;
    const sourceTemplateId = args.sourceTemplateId ? str(args.sourceTemplateId) : null;
    const occurrenceDate = args.occurrenceDate ? str(args.occurrenceDate) : null;

    if (!fromAmount) throw new I18nError('error.transfer.amountGt0', {}, 'Transfer amount must be greater than 0');
    if (fromId === toId) throw new I18nError('error.transfer.sameAccount', {}, 'Pick two different accounts');

    const [from] = await exec('SELECT currency, name FROM accounts WHERE id = ?', [fromId]);
    const [to] = await exec('SELECT currency, name FROM accounts WHERE id = ?', [toId]);
    if (!from || !to) throw new I18nError('error.notFound.account', {}, 'Account not found');

    const fromCurrency = String(from.currency);
    const toCurrency = String(to.currency);
    checkAmount(fromAmount, fromCurrency, { zero: true });
    if (explicitToAmount != null) checkAmount(explicitToAmount, toCurrency, { zero: true });
    // As STORED (#937): 0.004 USD or 0.4 JPY rounds to 0 and would move nothing,
    // and the iPhone refuses it. 0.005 USD and 0.5 JPY still pass, as 0.01 and 1.
    if (!(roundToMinorUnits(fromAmount, fromCurrency) > 0)) {
      throw new I18nError('error.transfer.amountGt0', {}, 'Transfer amount must be greater than 0');
    }
    if (explicitToAmount != null) {
      if (!(roundToMinorUnits(explicitToAmount, toCurrency) > 0)) {
        throw new I18nError('error.transfer.receivedGt0', {}, 'Received amount must be greater than 0');
      }
      // Compared as stored (#928): 10.004 and 10.006 would be 10.00 and 10.01.
      if (fromCurrency === toCurrency && !sameStoredAmount(fromAmount, explicitToAmount, fromCurrency)) {
        throw new I18nError('error.transfer.sameCurrencyMismatch', {}, 'Same-currency transfer amounts must match');
      }
    }

    await postTransfer(exec, {
      id: args.id,
      fromAccountId: fromId,
      toAccountId: toId,
      fromAmount,
      toAmount: explicitToAmount,
      date,
      time,
      note,
      status: args.status,
      sourceTemplateId,
      occurrenceDate,
    });
  },
  updateTransfer: (exec, args: Args['updateTransfer']) =>
    qUpdateTransfer(exec, str(args.id), (args.patch ?? {}) as TransferPatch),
  // Delete both halves when the row is half of a cross-ledger transfer: the
  // pair is one thing, and an orphan would claim money arrived from nowhere.
  deleteTransfer: (exec, args: Args['deleteTransfer']) => deletePair(exec, str(args.id)),

  createInterledgerTransfer: async (exec, args: Args['createInterledgerTransfer']) => {
    if (await alreadyAdded(exec, args.id, saidTransfer(args))) return;
    checkDate(args.date);
    checkTime(args.time);
    const fromId = str(args.fromAccountId);
    const toId = str(args.toAccountId);
    if (fromId === toId) {
      throw new I18nError(TRANSFER_ERROR_CODES.sameAccount, {}, 'Pick two different accounts');
    }
    const from = await endpoint(exec, fromId);
    const to = await endpoint(exec, toId);
    if (from.ledgerId === to.ledgerId) {
      throw new I18nError(
        TRANSFER_ERROR_CODES.sameLedger,
        {},
        'Both accounts are in the same ledger — use an ordinary transfer',
      );
    }
    const fromAmount = Math.abs(Number(args.fromAmount));
    if (!(roundToMinorUnits(fromAmount, from.currency) > 0)) {
      throw new I18nError(TRANSFER_ERROR_CODES.amountGt0, {}, 'Transfer amount must be greater than 0');
    }
    // The caller's received amount wins; absent, derive it from the stored rate.
    // Each book balances alone, so neither number is verifiable against the
    // other — this is record-keeping accuracy, not correctness.
    let toAmount: number;
    if (args.toAmount != null) {
      toAmount = Math.abs(Number(args.toAmount));
    } else {
      toAmount = (await convertToBase(exec, fromAmount, from.currency, to.currency, str(args.date))).amountBase;
    }
    if (!(roundToMinorUnits(toAmount, to.currency) > 0)) {
      throw new I18nError(TRANSFER_ERROR_CODES.receivedGt0, {}, 'Received amount must be greater than 0');
    }
    checkAmount(fromAmount, from.currency);
    checkAmount(toAmount, to.currency);

    const input: InterledgerTransferInput = { ...args, date: str(args.date) };
    const outId = await postHalf(exec, from, to, -fromAmount, input, args.id);
    const inId = await postHalf(exec, to, from, toAmount, input);
    const linkId = newId('xfer');
    await exec('UPDATE entries SET interledger_link_id = ? WHERE id IN (?, ?)', [linkId, outId, inId]);
  },

  updateInterledgerTransfer: async (exec, args: Args['updateInterledgerTransfer']) => {
    const patch = (args.patch ?? {}) as InterledgerTransferPatch;
    const ids = await interledgerPair(exec, str(args.id));
    if (ids.length !== 2) {
      throw new I18nError(TRANSFER_ERROR_CODES.notInterledger, {}, 'Not a cross-ledger transfer');
    }
    interface Half {
      entryId: string;
      ledgerId: string;
      date: string;
      time: unknown;
      accountId: string;
      currency: string;
      amount: number;
    }
    const halves: Half[] = [];
    for (const entryId of ids) {
      const [r] = await exec(
        `SELECT e.ledger_id, e.date, e.time, p.account_id, p.amount, a.currency
           FROM entries e
           JOIN postings p ON p.entry_id = e.id AND p.account_id IS NOT NULL
           JOIN accounts a ON a.id = p.account_id
          WHERE e.id = ? LIMIT 1`,
        [entryId],
      );
      if (!r) continue;
      halves.push({
        entryId,
        ledgerId: String(r.ledger_id),
        date: String(r.date),
        time: r.time,
        accountId: String(r.account_id),
        currency: String(r.currency),
        amount: Number(r.amount),
      });
    }
    const out = halves.find((h) => h.amount < 0);
    const inc = halves.find((h) => h.amount >= 0);
    if (!out || !inc) {
      throw new I18nError(TRANSFER_ERROR_CODES.notInterledger, {}, 'Not a cross-ledger transfer');
    }
    if (patch.date != null) checkDate(patch.date, out.date);
    checkTime(patch.time, out.time);
    const oldFrom = Math.abs(out.amount);
    const oldTo = inc.amount;
    const newFrom = patch.fromAmount != null ? Math.abs(Number(patch.fromAmount)) : oldFrom;
    if (!(roundToMinorUnits(newFrom, out.currency) > 0)) {
      throw new I18nError(TRANSFER_ERROR_CODES.amountGt0, {}, 'Transfer amount must be greater than 0');
    }
    // Each side takes its own amount when given: across currencies there is no
    // single right number to derive one from the other. Absent, the received
    // side follows the transfer's own implied rate (the one the user chose),
    // not today's market rate.
    let newTo: number;
    if (patch.toAmount != null) {
      newTo = Math.abs(Number(patch.toAmount));
      if (!(roundToMinorUnits(newTo, inc.currency) > 0)) {
        throw new I18nError(TRANSFER_ERROR_CODES.receivedGt0, {}, 'Received amount must be greater than 0');
      }
    } else {
      newTo = oldFrom > 0
        ? roundToMinorUnits((newFrom * oldTo) / oldFrom, inc.currency)
        : oldTo;
    }

    // Unless an amount was given, both are what is stored.
    if (patch.fromAmount != null || patch.toAmount != null) {
      if (!(roundToMinorUnits(newTo, inc.currency) > 0)) {
        throw new I18nError(TRANSFER_ERROR_CODES.receivedGt0, {}, 'Received amount must be greater than 0');
      }
      checkAmount(newFrom, out.currency);
      checkAmount(newTo, inc.currency);
    }

    for (const [half, signed] of [
      [out, roundToMinorUnits(-newFrom, out.currency)],
      [inc, roundToMinorUnits(newTo, inc.currency)],
    ] as const) {
      const ep: EntryPatch = {};
      // A half whose amount does not change keeps its legs: the edit sheet
      // always resends both amounts, so a date- or note-only edit arrives
      // looking like a re-amount, and restating legs nobody changed is how a
      // phantom FX leg got in.
      if (signed !== roundToMinorUnits(half.amount, half.currency)) {
        const date = patch.date ?? half.date;
        const [l] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [half.ledgerId]);
        const base = String(l?.base_currency ?? half.currency);
        const conv = await convertToBase(exec, signed, half.currency, base, date);
        const category = await ensureInterledgerCategory(exec, half.ledgerId);
        // Restate the equity leg from the account leg's BASE value: the account
        // may hold a currency other than its ledger's base, and mirroring the
        // native figure would leave a gap appendResidue books as FX.
        ep.legs = [
          { accountId: half.accountId, amount: signed, amountBase: conv.amountBase, exchangeRate: conv.rate },
          { categoryId: category, amountBase: -conv.amountBase },
        ];
      }
      // Absent (or a runtime null) means no change, as in the native sheet
      // (nil). `str` would turn null into the literal "null".
      if (patch.date != null) ep.date = str(patch.date);
      if (patch.time != null) ep.time = str(patch.time);
      if (patch.note != null) ep.notes = str(patch.note);
      await rebuildEntry(exec, half.entryId, ep, { skipRules: true });
    }
  },

  deleteInterledgerTransfer: (exec, args: Args['deleteInterledgerTransfer']) =>
    deletePair(exec, str(args.id)),
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;
