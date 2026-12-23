// Transfers derived from entries: each transfer entry has two account legs
// (from = negative amount, to = positive amount). We reconstruct the from/to
// accounts and amounts from the postings. Write paths delegate to rebuildEntry
// and deleteEntry (DOUBLE_ENTRY_PLAN §6).

import type { Exec } from '../core/repo';
import { rebuildEntry, deleteEntry, resolveEntryRef } from '../core/entries';
import { checkAmount, checkDate, checkTime } from '@/backend/db/domain/_shared/accepted';
import { hasRateOnOrBefore, ledgerBaseCurrency } from './rates';
import { I18nError } from '@/shared/i18n-error';
import { TRANSFER_ERROR_CODES } from '@/backend/db/domain/transfers/errors';
import type { Transfer, TransferPatch } from '@/shared/types/transfers';
import { roundToMinorUnits, sameStoredAmount } from '@/shared/round';
import { selectInChunks } from '../core/in-chunks';

export async function listTransfers(exec: Exec, ledgerId: string): Promise<Transfer[]> {
  // Transfer entries: kind='transfer' with ≥2 account legs in the ledger, and
  // this ledger's half of each transfer between ledgers (#904): kind
  // 'interledger', one account leg. Mirrors selectTransfers in shared/select.ts.
  const entryRows = await exec(
    `SELECT e.id, e.date, e.time, e.notes, e.kind, e.description
       FROM entries e
      WHERE e.ledger_id = ? AND e.kind IN ('transfer', 'interledger')
      ORDER BY e.date DESC, e.time DESC`,
    [ledgerId],
  );
  if (entryRows.length === 0) return [];

  const entryIds = entryRows.map((e) => String(e.id));
  // Load all account legs for these entries (chunked: see in-chunks.ts).
  const legRows = await selectInChunks(exec, entryIds, (ph) =>
    `SELECT p.entry_id, p.id AS pid, p.account_id, p.amount, p.amount_base, p.currency, p.memo
       FROM postings p
      WHERE p.entry_id IN (${ph}) AND p.account_id IS NOT NULL
      ORDER BY p.entry_id, p.sort_order`,
  );

  // Load account names.
  const accts = await exec('SELECT id, name FROM accounts WHERE ledger_id = ?', [ledgerId]);
  const nameById = new Map(accts.map((a) => [String(a.id), String(a.name)]));

  // Group legs by entry.
  const legsByEntry = new Map<string, Array<Record<string, unknown>>>();
  for (const l of legRows) {
    const eid = String(l.entry_id);
    const arr = legsByEntry.get(eid) ?? [];
    arr.push(l);
    legsByEntry.set(eid, arr);
  }

  const result: Transfer[] = [];
  for (const e of entryRows) {
    const eid = String(e.id);
    const legs = legsByEntry.get(eid) ?? [];
    if (String(e.kind) === 'interledger') {
      // One half: this ledger's account on one side; the other ledger's side is
      // the name iOS stamped on the half, as the projection reads it.
      if (legs.length !== 1) continue;
      const leg = legs[0];
      const accountId = String(leg.account_id);
      const here = nameById.get(accountId) ?? null;
      const there = String(leg.memo ?? e.description ?? '') || null;
      const sent = Number(leg.amount) < 0;
      const currency = String(leg.currency ?? 'USD');
      const amount = Math.abs(Number(leg.amount));
      result.push({
        id: eid,
        date: String(e.date),
        time: e.time == null ? null : String(e.time),
        amount,
        toAmount: amount,
        fromCurrency: currency,
        toCurrency: currency,
        fromAccountId: sent ? accountId : null,
        toAccountId: sent ? null : accountId,
        fromName: sent ? here : there,
        toName: sent ? there : here,
        note: e.notes == null ? null : String(e.notes),
        betweenLedgers: true,
      });
      continue;
    }
    if (legs.length < 2) continue;

    // from = negative leg, to = positive leg.
    const fromLeg = legs.find((l) => Number(l.amount) < 0) ?? legs[0];
    const toLeg = legs.find((l) => Number(l.amount) > 0) ?? legs[1];

    const fromAccountId = fromLeg.account_id == null ? null : String(fromLeg.account_id);
    const toAccountId = toLeg.account_id == null ? null : String(toLeg.account_id);

    result.push({
      id: eid,
      date: String(e.date),
      time: e.time == null ? null : String(e.time),
      amount: Math.abs(Number(fromLeg.amount)),
      toAmount: Math.abs(Number(toLeg.amount)),
      fromCurrency: String(fromLeg.currency ?? 'USD'),
      toCurrency: String(toLeg.currency ?? 'USD'),
      fromAccountId,
      toAccountId,
      fromName: fromAccountId == null ? null : nameById.get(fromAccountId) ?? null,
      toName: toAccountId == null ? null : nameById.get(toAccountId) ?? null,
      note: e.notes == null ? null : String(e.notes),
    });
  }
  return result;
}


/**
 * Edit a transfer in place. The two amounts can move independently:
 *   - only `fromAmount`: scale the to-leg proportionally (preserve FX ratio)
 *   - only `toAmount`:   scale the from-leg proportionally (preserve FX ratio)
 *   - both:              write each leg exactly as given; on cross-currency
 *                        transfers the stored exchange_rate is recomputed
 *                        from the new ratio.
 * Same-currency transfers must end with equal magnitudes (validated when both
 * are set). Preserves pinned rates: new amountBase = oldBase × (newNative/oldNative).
 * Recomputes both accounts after the rewrite.
 */
export async function updateTransfer(exec: Exec, groupId: string, patch: TransferPatch): Promise<void> {
  // Resolve the groupId (may be an entry id or a posting id).
  const ref = await resolveEntryRef(exec, groupId);
  if (!ref) return;
  const entryId = ref.entryId;

  // Load current entry + postings.
  const [entry] = await exec('SELECT ledger_id, date, time, notes, kind FROM entries WHERE id = ?', [entryId]);
  if (!entry) return;

  if (patch.date !== undefined) checkDate(patch.date, entry.date);
  checkTime(patch.time, entry.time);

  // A split purchase now legally carries ≥2 account legs too (the invariant
  // this function was built on — "≥2 account legs means transfer" — no longer
  // holds). Refuse rather than silently rebuilding the entry down to two legs,
  // which would drop every category leg and any account leg beyond two
  // (mirrors updateTransaction's guard in queries/transactions.ts).
  if (String(entry.kind) !== 'transfer') {
    throw new I18nError(
      TRANSFER_ERROR_CODES.splitLegEdit,
      {},
      'Delete and re-add this purchase to change how it was paid',
    );
  }

  const postings = await exec(
    'SELECT id, account_id, amount, amount_base, exchange_rate, currency, cleared_at, memo FROM postings WHERE entry_id = ? AND account_id IS NOT NULL ORDER BY sort_order',
    [entryId],
  );
  if (postings.length < 2) return;

  const fromLeg = postings.find((l) => Number(l.amount) < 0) ?? postings[0];
  const toLeg = postings.find((l) => Number(l.amount) > 0) ?? postings[postings.length - 1];
  const fromCurrency = String(fromLeg.currency);
  const toCurrency = String(toLeg.currency);
  const sameCurrency = fromCurrency === toCurrency;

  const hasFrom = patch.fromAmount !== undefined;
  const hasTo = patch.toAmount !== undefined;

  let newFromNative = Math.abs(Number(fromLeg.amount));
  let newToNative = Math.abs(Number(toLeg.amount));

  if (hasFrom || hasTo) {
    const oldFrom = Math.abs(Number(fromLeg.amount));
    const oldTo = Math.abs(Number(toLeg.amount));

    if (hasFrom) newFromNative = Math.abs(Number(patch.fromAmount));
    if (hasTo) newToNative = Math.abs(Number(patch.toAmount));

    if (!(newFromNative > 0)) throw new I18nError(TRANSFER_ERROR_CODES.amountGt0, {}, 'Transfer amount must be greater than 0');
    if (!(newToNative > 0)) throw new I18nError(TRANSFER_ERROR_CODES.amountGt0, {}, 'Transfer amount must be greater than 0');

    if (sameCurrency) {
      // A same-currency transfer moves ONE amount, as stored (#928). Both sides
      // given: they must be the same once rounded (10.004 and 10.006 would be
      // 10.00 and 10.01). One side given: the other is that amount, not a
      // ratio-scaled copy, which could round a minor unit away (3.00 → 0.105
      // scales to 0.10499999999999998: 0.10 against 0.11). Both sides take the
      // rounded figure, and one base value (below), so no fx leg appears
      // between two accounts that cannot have one.
      if (hasFrom && hasTo && !sameStoredAmount(newFromNative, newToNative, fromCurrency)) {
        throw new I18nError(TRANSFER_ERROR_CODES.sameCurrencyMismatch, {}, 'Same-currency transfer amounts must match');
      }
      const amount = roundToMinorUnits(hasFrom ? newFromNative : newToNative, fromCurrency);
      newFromNative = amount;
      newToNative = amount;
    } else if (hasFrom && !hasTo) {
      // Preserve ratio: scale to-leg by the same factor as from-leg.
      const factor = oldFrom > 0 ? newFromNative / oldFrom : 1;
      newToNative = roundToMinorUnits(oldTo * factor, toCurrency);
    } else if (hasTo && !hasFrom) {
      const factor = oldTo > 0 ? newToNative / oldTo : 1;
      newFromNative = roundToMinorUnits(oldFrom * factor, fromCurrency);
    }

    // As STORED (#937): 0.004 USD or 0.4 JPY rounds to 0 and moves nothing, and
    // the iPhone refuses it. Checked after the rounding above, not only on the
    // typed figure.
    if (!(newFromNative > 0) || !(newToNative > 0)) {
      throw new I18nError(TRANSFER_ERROR_CODES.amountGt0, {}, 'Transfer amount must be greater than 0');
    }

    checkAmount(newFromNative, fromCurrency);
    checkAmount(newToNative, toCurrency);

    // Preserve pinned rates: new base = old base × (new native / old native).
    const oldFromBase = Math.abs(Number(fromLeg.amount_base));
    const oldToBase = Math.abs(Number(toLeg.amount_base));
    const oldFrom2 = Math.abs(Number(fromLeg.amount));
    const oldTo2 = Math.abs(Number(toLeg.amount));
    const scaleFrom = oldFrom2 > 0 ? newFromNative / oldFrom2 : 1;
    const scaleTo = oldTo2 > 0 ? newToNative / oldTo2 : 1;
    const base = await ledgerBaseCurrency(exec, String(entry.ledger_id));
    let newFromBase = roundToMinorUnits(oldFromBase * scaleFrom, base);
    let newToBase = roundToMinorUnits(oldToBase * scaleTo, base);
    // A side with no rate on or before the transfer's date was valued from its
    // partner (core/entries resolveLegs), so it has no pinned rate of its own to
    // preserve: it stays worth what the other side is worth. Scaling it by its own
    // ratio instead left an FX leg ($100 → ₩137,000 edited to ₩140,000 booked a
    // $2.19 one).
    if (sameCurrency) {
      // One amount is worth one value (#928): the in side takes the out side's.
      // Scaling each side by its own pinned rate kept, or grew, an fx leg an
      // older transfer was saved with ($10.00 / $10.004 in a dinar ledger, 3.774
      // against 3.775, edited to $20 booked 7.548 against 7.55).
      newToBase = newFromBase;
    } else {
      const fromRated = await hasRateOnOrBefore(exec, fromCurrency, base, String(entry.date));
      const toRated = await hasRateOnOrBefore(exec, toCurrency, base, String(entry.date));
      if (fromRated && !toRated) newToBase = newFromBase;
      else if (toRated && !fromRated) newFromBase = newToBase;
    }
    const newFromRate = newFromNative !== 0 ? Math.round((newFromBase / newFromNative) * 1e6) / 1e6 : Number(fromLeg.exchange_rate);
    const newToRate = newToNative !== 0 ? Math.round((newToBase / newToNative) * 1e6) / 1e6 : Number(toLeg.exchange_rate);

    // Build legs with explicitly resolved bases (no re-lock from rates table).
    const entryPatch: import('../core/entries').EntryPatch = {
      legs: [
        {
          id: String(fromLeg.id),
          accountId: String(fromLeg.account_id),
          amount: -newFromNative,
          amountBase: -newFromBase,
          exchangeRate: newFromRate,
          clearedAt: fromLeg.cleared_at == null ? null : String(fromLeg.cleared_at),
          memo: fromLeg.memo == null ? null : String(fromLeg.memo),
        },
        {
          id: String(toLeg.id),
          accountId: String(toLeg.account_id),
          amount: newToNative,
          amountBase: newToBase,
          exchangeRate: newToRate,
          clearedAt: toLeg.cleared_at == null ? null : String(toLeg.cleared_at),
          memo: toLeg.memo == null ? null : String(toLeg.memo),
        },
      ],
    };

    if (patch.date !== undefined) entryPatch.date = patch.date;
    if (patch.time !== undefined) entryPatch.time = patch.time ?? null;
    if (patch.note !== undefined) entryPatch.notes = patch.note ?? null;

    await rebuildEntry(exec, entryId, entryPatch, { skipRules: true });
    return;
  }

  // Header-only patch (date/time/note without amounts).
  // §6 PR-B precondition: pinned bank rates survive date edits — whenever
  // patch.date is present we pass explicit legs with the stored amount_base and
  // exchange_rate so rebuildEntry never enters its re-lock branch.
  const headerPatch: import('../core/entries').EntryPatch = {};
  if (patch.date !== undefined) headerPatch.date = patch.date;
  if (patch.time !== undefined) headerPatch.time = patch.time ?? null;
  if (patch.note !== undefined) headerPatch.notes = patch.note ?? null;
  if (Object.keys(headerPatch).length === 0) return;

  if (patch.date !== undefined) {
    // Date-carrying patch: supply explicit legs to prevent rate re-lock. A leg
    // with no rate on or before the entry's STORED date was valued from its
    // partner (resolveLegs) — its stored base is that implied pairing, not a
    // pinned rate — so leave its base/rate out and let it be valued from the
    // partner again. Rated-ness is judged at the stored date, like the
    // amount-edit path below: moving the entry to an earlier date must not
    // turn a pinned leg into an unrated one. (Residual: a rate row deleted
    // after posting reads as unrated here.) That keeps a carried base leg's
    // exact figure paired (#944).
    const base = await ledgerBaseCurrency(exec, String(entry.ledger_id));
    const crossCurrency = fromCurrency !== toCurrency;
    const fromRated = !crossCurrency || await hasRateOnOrBefore(exec, fromCurrency, base, String(entry.date));
    const toRated = !crossCurrency || await hasRateOnOrBefore(exec, toCurrency, base, String(entry.date));
    // Only when exactly one side is unrated is it valued from its partner.
    const fromPair = fromRated || !toRated ? { amountBase: Number(fromLeg.amount_base), exchangeRate: Number(fromLeg.exchange_rate) } : {};
    const toPair = toRated || !fromRated ? { amountBase: Number(toLeg.amount_base), exchangeRate: Number(toLeg.exchange_rate) } : {};
    headerPatch.legs = [
      {
        id: String(fromLeg.id),
        accountId: String(fromLeg.account_id),
        amount: Number(fromLeg.amount),
        ...fromPair,
        clearedAt: fromLeg.cleared_at == null ? null : String(fromLeg.cleared_at),
        memo: fromLeg.memo == null ? null : String(fromLeg.memo),
      },
      {
        id: String(toLeg.id),
        accountId: String(toLeg.account_id),
        amount: Number(toLeg.amount),
        ...toPair,
        clearedAt: toLeg.cleared_at == null ? null : String(toLeg.cleared_at),
        memo: toLeg.memo == null ? null : String(toLeg.memo),
      },
    ];
  }

  await rebuildEntry(exec, entryId, headerPatch, { skipRules: true });
}

/**
 * Delete a transfer entry: removes the whole entry (both account legs cascade).
 * Recomputes balances of the affected accounts (recomputeAccountFromPostings).
 */
export async function deleteTransfer(exec: Exec, groupId: string): Promise<void> {
  const ref = await resolveEntryRef(exec, groupId);
  if (!ref) return;
  await deleteEntry(exec, ref.entryId);
}
