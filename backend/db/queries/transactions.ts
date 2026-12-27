// DB-backed transaction interactions, run server-side against the shared DB
// (backend/db/server.ts). Reads return the store's `Tx` shape so the projected
// state can feed the store directly.

import type { Exec } from '../core/repo';
import type { Tx, ListOptions, AddInput, TransactionPatch } from '@/shared/types/transactions';
import { convertToBase } from './rates';
import { resolveCounterpartyIdByName } from './counterparties';
import {
  postEntry, postSimple, rebuildEntry, deleteEntry, interledgerPair, resolveEntryRef,
  recomputeAccountFromPostings,
  type EntryKind,
} from '../core/entries';
import { I18nError } from '@/shared/i18n-error';
import { TRANSACTION_ERROR_CODES } from '@/backend/db/domain/transactions/errors';
import { checkAmount, checkDate, checkTime } from '@/backend/db/domain/_shared/accepted';
import { newId } from '@/shared/ids';
import { nowIso } from '@/backend/db/domain/_shared/clock';
import type { NewTxRow } from '@/backend/db/domain/transactions/types';
import { roundTo, sameStoredAmount } from '@/shared/round';
import { halfMinorUnit, minorUnits } from '@/shared/currency';
import { selectInChunks } from '../core/in-chunks';
import { allocateByLargestRemainder, scaleSplitLegs } from '@/shared/split-allocation';

/** Translate a user-typed search string into an FTS5 MATCH expression.
 *  Each run of unicode letters/numbers becomes a case-folded prefix term
 *  joined with AND. Splitting on punctuation (not just whitespace) matches
 *  the FTS5 `unicode61` tokenizer, which indexes `"O'Reilly"` as `o` and
 *  `reilly` — so a query of `"O'Reilly"` becomes `o* AND reilly*` and
 *  actually matches the stored row. Returns the empty string when nothing
 *  usable remains — callers should skip the filter in that case. */
function toFts5Query(raw: string): string {
  const tokens = [...raw.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0]);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `${t}*`).join(' AND ');
}

/** Map a joined posting+entry row to the partial Tx shape.
 *  Enrichment (category / splits / transferGroupId / refund / tags) is added
 *  by `enrichLegTxs` — callers MUST pass through that helper before returning
 *  Tx objects to the outside world. */
function legRowToTx(r: Record<string, unknown>): Tx {
  // p.amount_base is the ledger-base signed figure (store's `amount`).
  // p.amount (orig_amount ?? p.amount) is the native figure for display.
  const amount = Number(r.p_base);
  const nativeAmount = Number(r.orig_amount ?? r.p_amount);
  const currency = r.orig_currency != null ? String(r.orig_currency)
    : r.p_ccy != null ? String(r.p_ccy) : undefined;
  return {
    id: String(r.pid),
    merchant: String(r.p_memo ?? r.description ?? ''),
    category: null, // filled by enrichLegTxs
    amount,
    currency,
    nativeAmount,
    account: String(r.p_account),
    date: String(r.date),
    time: r.time == null ? undefined : String(r.time),
    note: r.notes == null ? undefined : String(r.notes),
    pending: String(r.status) === 'pending',
    // Cache of the date rule (see entries.pending_kind). The web UI does not group
    // by it yet, but the column travels in packs, so the projection carries it
    // rather than silently dropping a value iOS wrote.
    pendingKind: r.pending_kind == null ? null : String(r.pending_kind),
    kind: String(r.kind) as Tx['kind'],
    ledgerId: String(r.ledger_id),
    // transferGroupId filled by enrichLegTxs (multi-account-leg entries)
    sourceTemplateId: r.source_template_id == null ? undefined : String(r.source_template_id),
    occurrenceDate: r.occurrence_date == null ? undefined : String(r.occurrence_date),
    // The purchase's entry id; enrichLegTxs turns it into the id of its row.
    refundedTransactionId: r.refunded_entry_id == null ? undefined : String(r.refunded_entry_id),
    counterpartyId: r.counterparty_id == null ? undefined : String(r.counterparty_id),
    clearedAt: r.p_cleared == null ? null : String(r.p_cleared),
    appliedRuleIds: parseRuleIds(r.applied_rule_ids),
    reviewedAt: r.reviewed_at == null ? null : String(r.reviewed_at),
  };
}

/** @deprecated alias retained for callers that still import rowToTx — forwards to legRowToTx. */
export const rowToTx = legRowToTx;

/** Parse the applied_rule_ids JSON array column; undefined when null/corrupt. */
function parseRuleIds(raw: unknown): string[] | undefined {
  if (raw == null) return undefined;
  try {
    const v = JSON.parse(String(raw));
    return Array.isArray(v) ? v.map(String) : undefined;
  } catch {
    return undefined;
  }
}

/** Base SELECT joining account postings to their entry header.
 *  Excludes opening entries and category legs (account_id IS NOT NULL). */
const BASE_SELECT = `
  SELECT p.id AS pid, p.account_id AS p_account, p.amount AS p_amount, p.amount_base AS p_base,
         p.currency AS p_ccy, p.orig_amount, p.orig_currency, p.cleared_at AS p_cleared, p.memo AS p_memo,
         e.id AS eid, e.ledger_id, e.date, e.time, e.description, e.kind, e.status, e.counterparty_id,
         e.refunded_entry_id, e.source_template_id, e.occurrence_date, e.notes, e.applied_rule_ids, e.reviewed_at, e.pending_kind,
         e.created_at AS e_created_at
    FROM postings p JOIN entries e ON e.id = p.entry_id
   WHERE p.account_id IS NOT NULL AND e.kind != 'opening'
`;

/** Shared enrichment: category, splits, transferGroupId, refundedTransactionId,
 *  tags — all resolved in 4 batched queries over the entry-id set. */
export async function enrichLegTxs(exec: Exec, rows: Tx[], entryIds: string[]): Promise<Tx[]> {
  if (entryIds.length === 0) return rows;

  // Distinct ids: one entry can appear once per account leg.
  const uniq = [...new Set(entryIds)];

  // 1. Category legs per entry (plain only — exclude equity). Select p.id for
  //    split-id fidelity (DOUBLE_ENTRY_PLAN §8.3: posting id = stable anchor).
  const catRows = await selectInChunks(exec, uniq, (ph) =>
    `SELECT p.id, p.entry_id, p.category_id, p.amount_base, p.sort_order
       FROM postings p
      WHERE p.entry_id IN (${ph}) AND p.account_id IS NULL
        AND (p.category_id IS NULL OR (
          SELECT c.kind FROM categories c WHERE c.id = p.category_id
        ) != 'equity')
      ORDER BY p.entry_id, p.sort_order`,
  );

  // 2. Account-leg count per entry (detects transfers: ≥2 account legs).
  const acctCountRows = await selectInChunks(exec, uniq, (ph) =>
    `SELECT p.entry_id, COUNT(*) AS n
       FROM postings p
      WHERE p.entry_id IN (${ph}) AND p.account_id IS NOT NULL
      GROUP BY p.entry_id`,
  );

  // 3. Tags per entry.
  const tagRows = await selectInChunks(exec, uniq, (ph) =>
    `SELECT et.entry_id, et.tag_id FROM entry_tags et WHERE et.entry_id IN (${ph})`,
  );

  // 4. iOS's links: the grid purchase a row belongs to (`group_id`) and the
  //    cross-ledger transfer it is half of (`interledger_link_id`).
  const links = await iosLinksByEntry(exec, uniq);

  // Build category map: entryId → plain category legs (sorted by sort_order).
  const catsByEntry = new Map<string, Array<{ id: string; categoryId: string | null; amountBase: number; sortOrder: number }>>();
  for (const cr of catRows) {
    const eid = String(cr.entry_id);
    const arr = catsByEntry.get(eid) ?? [];
    arr.push({
      id: String(cr.id),
      categoryId: cr.category_id == null ? null : String(cr.category_id),
      amountBase: Number(cr.amount_base),
      sortOrder: Number(cr.sort_order),
    });
    catsByEntry.set(eid, arr);
  }

  // Build account-leg-count map.
  const acctCountMap = new Map<string, number>();
  for (const ac of acctCountRows) acctCountMap.set(String(ac.entry_id), Number(ac.n));

  // Build tag map: entryId → tag ids.
  const tagsByEntry = new Map<string, string[]>();
  for (const tr of tagRows) {
    const eid = String(tr.entry_id);
    const arr = tagsByEntry.get(eid) ?? [];
    arr.push(String(tr.tag_id));
    tagsByEntry.set(eid, arr);
  }

  // Collect refunded_entry_ids that need resolution (raw entry ids).
  const refEntryIds = rows
    .filter((r) => r.refundedTransactionId != null)
    .map((r) => r.refundedTransactionId as string);

  const refPostingMap = new Map<string, string>();
  if (refEntryIds.length > 0) {
    // No LIMIT: it cut rows off when an entry had more than one account leg.
    // First account leg per entry is picked below, by sort_order.
    const refRows = await selectInChunks(exec, [...new Set(refEntryIds)], (ph) =>
      `SELECT p.entry_id, p.id AS pid
         FROM postings p
        WHERE p.entry_id IN (${ph}) AND p.account_id IS NOT NULL
        ORDER BY p.entry_id, p.sort_order`,
    );
    // Use first account leg per entry.
    for (const rr of refRows) {
      const eid = String(rr.entry_id);
      if (!refPostingMap.has(eid)) refPostingMap.set(eid, String(rr.pid));
    }
  }

  // Enrich each row in place.
  for (let i = 0; i < rows.length; i++) {
    const tx = rows[i];
    const eid = entryIds[i];

    // category / splits
    const legs = catsByEntry.get(eid) ?? [];
    if (legs.length === 0) {
      tx.category = null;
    } else if (legs.length === 1) {
      tx.category = legs[0].categoryId;
    } else {
      // ≥2 plain legs → category = largest |amount_base| leg
      const dominant = legs.reduce((best, l) =>
        Math.abs(l.amountBase) > Math.abs(best.amountBase) ? l : best, legs[0]);
      tx.category = dominant.categoryId;
      // splits in sort_order; negate amounts back to legacy parent-signed convention.
      // Category legs are stored in the ledger base; the store's `splits.amount`
      // is what the split editor works in — the transaction's own currency
      // (orig_currency ?? account currency). Allocate that currency's native
      // total across the legs by largest remainder so the shares always sum to
      // it exactly (independent rounding could lose a yen on non-divisible
      // splits); `amountBase` stays the base figure.
      const sortedLegs = legs.slice().sort((a, b) => a.sortOrder - b.sortOrder);
      const nativeAmount = tx.nativeAmount ?? tx.amount;
      const nativeMags = allocateByLargestRemainder(
        sortedLegs.map((l) => l.amountBase),
        Math.abs(nativeAmount),
        tx.currency ?? '',
      );
      const nativeSign = nativeAmount < 0 ? -1 : 1;
      tx.splits = sortedLegs.map((l, i) => ({
        // Use the stable posting id for split fidelity (DOUBLE_ENTRY_PLAN §8.3).
        id: l.id,
        categoryId: l.categoryId,
        amount: nativeSign * nativeMags[i],
        amountBase: -l.amountBase,
        description: null,
      }));
    }

    // `kind`, not the leg count: since split tender, `acct >= 2` no longer
    // means transfer. postEntry stamps kind and the audit verifies it, so it
    // is the authority. Shape agrees — a transfer is the only kind with two
    // account legs and NO category leg.
    // Unconditional, unlike `transferGroupId` below: every row names its entry,
    // so grouping by it reconstructs the purchase for any kind. `Tx.id` is this
    // posting's id, which counts a split purchase once per payment leg.
    tx.entryId = eid;
    const acctCount = acctCountMap.get(eid) ?? 1;
    tx.accountLegCount = acctCount;
    if (tx.kind === 'transfer' && acctCount >= 2) tx.transferGroupId = eid;

    // refundedTransactionId: resolve raw entry id → first account-posting id
    if (tx.refundedTransactionId != null) {
      const resolved = refPostingMap.get(tx.refundedTransactionId);
      if (resolved) tx.refundedTransactionId = resolved;
    }

    // tags
    const tags = tagsByEntry.get(eid);
    if (tags && tags.length > 0) tx.tags = tags;

    // Set only when present, as iOS's projection decodes them: absent = NULL.
    const link = links.get(eid);
    if (link?.groupId != null) tx.groupId = link.groupId;
    if (link?.interledgerLinkId != null) tx.interledgerLinkId = link.interledgerLinkId;
  }

  return rows;
}

/** `group_id` / `interledger_link_id` per entry, for the entries that have
 *  either set. Every ledger has both columns from the baseline upgrade on. */
async function iosLinksByEntry(
  exec: Exec,
  entryIds: string[],
): Promise<Map<string, { groupId: string | null; interledgerLinkId: string | null }>> {
  const out = new Map<string, { groupId: string | null; interledgerLinkId: string | null }>();
  const rows = await selectInChunks(exec, entryIds, (ph) =>
    `SELECT id, group_id, interledger_link_id AS link_id FROM entries
      WHERE id IN (${ph}) AND (group_id IS NOT NULL OR interledger_link_id IS NOT NULL)`,
  );
  for (const r of rows) {
    out.set(String(r.id), {
      groupId: r.group_id == null ? null : String(r.group_id),
      interledgerLinkId: r.link_id == null ? null : String(r.link_id),
    });
  }
  return out;
}

/**
 * List transactions for a ledger with optional search / filters.
 *
 * This is NOT a mirror of `selectTransactions` (shared/select.ts): they share
 * `ListOptions`, but one queries the DB and the other filters a projected
 * `Tx[]`, and they differ on purpose. Known divergences:
 *   - search: FTS5 MATCH over `entries_fts` (description + notes; prefix-AND
 *     tokens split on punctuation) here, vs. `txMatchesQuery` there (substring
 *     of merchant, category/split-category and tag names passed in `names`;
 *     notes and FTS tokenization are not consulted). A query with no
 *     searchable token (punctuation only) matches no rows here.
 *   - categoryId: matches any category posting here (`account_id IS NULL`,
 *     equity legs included — no kind filter), so every leg of a split
 *     purchase matches; there it compares `Tx.category` only, which for a
 *     split is the dominant leg's category.
 *   - from/to: string-compared against `entries.date` here (the time column
 *     is ignored); there a bound longer than a bare date is compared as a
 *     moment including `time`.
 *   - accountAmount: `legRowToTx` leaves it unset (`amount` is `amount_base`,
 *     `nativeAmount` is `orig_amount ?? posting amount`); projected rows
 *     carry the posting's account-currency figure.
 *   - counterparty: `merchant` is the stored description/memo here (stale
 *     after a counterparty rename); `projectState` overrides it with the
 *     counterparty catalog's canonical name.
 *   - sort tie-break: `e.created_at DESC, p.sort_order` break equal
 *     date/time here; there the stable sort leaves input order.
 * Align both (and their tests) before treating either as the other's oracle.
 */
export async function listTransactions(exec: Exec, opts: ListOptions): Promise<Tx[]> {
  const where: string[] = ['e.ledger_id = ?'];
  const bind: (string | number | null)[] = [opts.ledgerId];

  if (opts.direction === 'in') where.push('p.amount > 0');
  if (opts.direction === 'out') where.push('p.amount < 0');
  if (opts.query) {
    const fts = toFts5Query(opts.query);
    if (fts) {
      where.push('e.id IN (SELECT id FROM entries_fts WHERE entries_fts MATCH ?)');
      bind.push(fts);
    } else {
      // Non-empty query with no searchable token (e.g. "!!!"): match nothing,
      // not every row (selectTransactions' substring match finds no hit either).
      where.push('0');
    }
  }
  if (opts.accountId) {
    where.push('p.account_id = ?');
    bind.push(opts.accountId);
  }
  if (opts.categoryId) {
    where.push(`EXISTS (SELECT 1 FROM postings cp
      JOIN categories cc ON cc.id = cp.category_id
      WHERE cp.entry_id = e.id AND cp.account_id IS NULL AND cp.category_id = ?)`);
    bind.push(opts.categoryId);
  }
  if (opts.status) {
    where.push('e.status = ?');
    bind.push(opts.status);
  }
  if (opts.from) {
    where.push('e.date >= ?');
    bind.push(opts.from);
  }
  if (opts.to) {
    where.push('e.date <= ?');
    bind.push(opts.to);
  }
  if (opts.minAmount != null) {
    where.push('ABS(p.amount_base) >= ?');
    bind.push(opts.minAmount);
  }
  if (opts.maxAmount != null) {
    where.push('ABS(p.amount_base) <= ?');
    bind.push(opts.maxAmount);
  }

  const extraWhere = where.length > 0 ? ` AND ${where.join(' AND ')}` : '';
  let sql = `${BASE_SELECT}${extraWhere} ORDER BY e.date DESC, e.time DESC, e.created_at DESC, p.sort_order`;
  if (opts.limit != null) {
    sql += ' LIMIT ?';
    bind.push(opts.limit);
    sql += ' OFFSET ?';
    bind.push(opts.offset ?? 0);
  }
  const rawRows = await exec(sql, bind);
  const partials = rawRows.map(legRowToTx);
  const entryIds = rawRows.map((r) => String(r.eid));
  return enrichLegTxs(exec, partials, entryIds);
}

export async function getTransaction(exec: Exec, id: string): Promise<Tx | null> {
  // Accept posting id or fall back to entry id.
  let rawRows = await exec(`${BASE_SELECT} AND p.id = ?`, [id]);
  if (!rawRows.length) {
    rawRows = await exec(`${BASE_SELECT} AND e.id = ? LIMIT 1`, [id]);
  }
  if (!rawRows.length) return null;
  const partial = legRowToTx(rawRows[0]);
  const entryId = String(rawRows[0].eid);
  const enriched = await enrichLegTxs(exec, [partial], [entryId]);
  return enriched[0] ?? null;
}


/** The entry of the purchase a refund is for, named by a `Tx.id` (an account
 *  posting) or an entry id. FinchCore resolves it in the same places. One that isn't
 *  there any more is refused, or the refund would be booked without its link; so is
 *  `refund`, the refund itself. */
async function purchaseEntryId(exec: Exec, id: string | null | undefined, refund?: string): Promise<string | null> {
  if (id == null) return null;
  const entryId = (await resolveEntryRef(exec, id))?.entryId;
  if (!entryId) {
    throw new I18nError(TRANSACTION_ERROR_CODES.purchaseGone, {}, 'The purchase this refunds is not there any more');
  }
  if (entryId === refund) {
    throw new I18nError(TRANSACTION_ERROR_CODES.refundOfItself, {}, 'A transaction cannot be the refund of itself');
  }
  return entryId;
}

/** Insert a transaction via the entries chokepoint. Returns the ENTRY id.
 *  The client's optimistic flow replaces state from the server projection;
 *  the returned id feeds txTouches + rollover invalidation in mutations.ts.
 *
 *  Merchants are global, so an explicit counterpartyId links regardless of
 *  ledger; when absent, the name-based auto-resolve inside postEntry runs. */
export async function addTransaction(exec: Exec, input: AddInput): Promise<string> {
  const counterpartyId = input.counterpartyId ?? undefined;

  const kind: EntryKind = (input.kind ?? (input.amount > 0 ? 'income' : 'expense')) as EntryKind;
  const refundedEntryId = await purchaseEntryId(exec, input.refundedTransactionId);

  // Split tender: one purchase, several payment sources -> ONE entry with an
  // account leg per source plus a single auto-balanced category leg. Mirrors
  // ios/FinchCore/.../Transactions.swift::addTransactionReturningId precisely.
  // Rejected if the shares don't total the stated amount, so a typo cannot
  // silently post a different purchase than the one on screen.
  if (input.accounts && input.accounts.length >= 2) {
    const shares = input.accounts;
    // Each share is in ITS OWN account's currency, so the shares and the stated
    // amount only become comparable in the ledger base. A raw sum would add
    // incomparable units the moment two accounts hold different currencies —
    // which is supported. A same-currency split converts at one rate and still
    // reconciles exactly, within the tolerance the double rounding needs.
    const [l] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [input.ledgerId]);
    const base = String(l?.base_currency ?? 'USD');
    let totalBase = 0;
    for (const s of shares) {
      const [a] = await exec('SELECT currency FROM accounts WHERE id = ?', [s.accountId]);
      if (!a) throw new I18nError('error.notFound.account', {}, 'Account not found');
      checkAmount(s.amount, String(a.currency));
      totalBase += (await convertToBase(exec, s.amount, String(a.currency), base, input.date)).amountBase;
    }
    // With no single account there is no account currency to default to, so an
    // omitted `currency` means the amount is already in the ledger base. The Add
    // sheet sends `currency` explicitly for a split.
    const statedCurrency = input.currency ?? base;
    checkAmount(input.amount, statedCurrency);
    const statedBase = (await convertToBase(exec, input.amount, statedCurrency, base, input.date)).amountBase;
    // totalBase and statedBase are N+1 figures (N shares + the stated total), each
    // allowed half the base currency's smallest unit (#758). That holds for a
    // converted figure too: convertToBase rounds it to the base currency's own
    // precision (#926), so it is at most half that unit out. (It used to round to
    // the cent whatever the base, and a converted figure kept a half-cent
    // allowance even in a dinar ledger: #758's decision 1, no longer needed.)
    const perFigure = halfMinorUnit(base);
    if (Math.abs(totalBase - statedBase) >= perFigure * (shares.length + 1)) {
      // Rounded with the engine's rule first, so both engines print the same digits.
      const digits = minorUnits(base);
      const total = roundTo(totalBase, digits).toFixed(digits);
      const stated = roundTo(statedBase, digits).toFixed(digits);
      throw new I18nError(
        'error.split.accountsMismatch',
        { total, amount: stated },
        `The account amounts add up to ${total}, not ${stated}`,
      );
    }
    const { entryId } = await postEntry(exec, {
      id: input.id,
      ledgerId: input.ledgerId,
      date: input.date,
      time: input.time ?? null,
      description: input.merchant,
      kind,
      status: input.status ?? 'confirmed',
      notes: input.note || null,
      counterpartyId,
      refundedEntryId,
      skipRules: input.skipRules,
      sourceTemplateId: input.sourceTemplateId ?? null,
      occurrenceDate: input.occurrenceDate ?? null,
      tagIds: input.tagIds,
      legs: shares.map((s) => ({ accountId: s.accountId, amount: s.amount })),
      autoBalanceCategoryId: input.categoryId ?? null,
    });
    return entryId;
  }

  if (!input.accountId) {
    throw new I18nError('error.split.noAccount', {}, 'A transaction needs an account');
  }
  const accountId = input.accountId;

  // §5.2: if input.currency is set and differs from the account's currency,
  // convert into the account's currency (fixes F3) and carry orig_* fields.
  const [acct] = await exec('SELECT currency FROM accounts WHERE id = ?', [accountId]);
  const acctCcy = String(acct?.currency ?? 'USD');
  const inputCcy = input.currency ?? acctCcy;
  checkAmount(input.amount, inputCcy);

  if (inputCcy !== acctCcy) {
    // Foreign-currency entry: convert native → account currency then → ledger base.
    const [l] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [input.ledgerId]);
    const ledgerBase = String(l?.base_currency ?? acctCcy);
    const convToAcct = await convertToBase(exec, input.amount, inputCcy, acctCcy, input.date);
    // One yen may be nothing in the account's dollars.
    checkAmount(convToAcct.amountBase, acctCcy);
    const convToBase2 = await convertToBase(exec, convToAcct.amountBase, acctCcy, ledgerBase, input.date);
    const { entryId } = await postEntry(exec, {
      id: input.id,
      ledgerId: input.ledgerId,
      date: input.date,
      time: input.time ?? null,
      description: input.merchant,
      kind,
      status: input.status ?? 'confirmed',
      notes: input.note || null,
      counterpartyId,
      refundedEntryId,
      skipRules: input.skipRules,
      sourceTemplateId: input.sourceTemplateId ?? null,
      occurrenceDate: input.occurrenceDate ?? null,
      tagIds: input.tagIds,
      legs: [{
        accountId,
        amount: convToAcct.amountBase,  // account-native
        amountBase: convToBase2.amountBase,
        exchangeRate: convToBase2.rate,
        origAmount: input.amount,
        origCurrency: inputCcy,
      }],
      autoBalanceCategoryId: input.categoryId ?? null,
    });
    return entryId;
  }

  // Standard same-currency path via postSimple.
  const { entryId } = await postSimple(exec, {
    id: input.id,
    ledgerId: input.ledgerId,
    accountId,
    amount: input.amount,
    date: input.date,
    time: input.time ?? null,
    description: input.merchant,
    categoryId: input.categoryId ?? null,
    kind,
    status: input.status ?? 'confirmed',
    notes: input.note || null,
    tagIds: input.tagIds,
    counterpartyId,
    refundedEntryId,
    skipRules: input.skipRules,
    sourceTemplateId: input.sourceTemplateId ?? null,
    occurrenceDate: input.occurrenceDate ?? null,
  });
  return entryId;
}

/** @deprecated insertTxRow is DEAD CODE as of B3b. All insert paths now go
 *  through addTransaction → postSimple/postEntry. Retained as a test shim. */
export async function insertTxRow(exec: Exec, row: NewTxRow): Promise<string> {
  // Thin shim: delegate to addTransaction which uses postSimple/postEntry.
  return addTransaction(exec, {
    ledgerId: row.ledgerId,
    accountId: row.accountId,
    amount: row.amount,
    currency: row.currency,
    merchant: row.description,
    categoryId: row.categoryId ?? null,
    date: row.date,
    time: row.time ?? undefined,
    note: row.notes ?? undefined,
    status: row.status ?? 'confirmed',
    kind: row.kind as AddInput['kind'],
    refundedTransactionId: row.refundedTransactionId ?? null,
    counterpartyId: row.counterpartyId,
    skipRules: row.skipRules,
  });
}

/** Refunds linked back to an original expense (newest first). Used by the
 *  transaction detail page to show "refunded $X" against the original. */
export async function getRefundsFor(exec: Exec, originalId: string): Promise<Tx[]> {
  // Resolve the caller's id (may be a posting id or entry id) to an entry id.
  const ref = await resolveEntryRef(exec, originalId);
  const entryId = ref?.entryId ?? originalId;

  const rawRows = await exec(
    `${BASE_SELECT} AND e.refunded_entry_id = ? AND e.kind = 'refund'
     ORDER BY e.date DESC, e.time DESC`,
    [entryId],
  );
  const partials = rawRows.map(legRowToTx);
  const eids = rawRows.map((r) => String(r.eid));
  return enrichLegTxs(exec, partials, eids);
}

/**
 * Server-side patch shape. Mirrors the in-app `Tx` columns that are editable
 * via the edit-transaction sheet, plus three server-only fields the client
 * shape doesn't carry:
 *
 *   - `account`   — change the account FK. The OLD account is returned via
 *     `oldAccountId` so the dispatcher can recompute it (the row no longer
 *     contributes to its balance). Cross-ledger moves are rejected.
 *   - `currency`  — change the row's native currency. The form's `amount`
 *     stays as the user entered it; amount_base + exchange_rate are re-derived
 *     against the new currency at the (possibly edited) date. A `date`-only
 *     edit re-derives them too — the locked rate must always be the rate on
 *     the row's own date.
 *   - `status`    — flip pending ↔ confirmed. `confirmed_at` follows the flip
 *     (now on confirm, NULL on demote). The recompute step picks up the
 *     change in the account balance, since the balance sum is `confirmed`-only.
 */
/** Full adapter rewrite of updateTransaction over the entries chokepoint.
 *  Preserves the legacy patch contract verbatim. Returns { oldAccountId }
 *  for the dispatcher's source-account recompute step. */
export async function updateTransaction(
  exec: Exec,
  id: string,
  patch: TransactionPatch,
): Promise<{ oldAccountId: string | null }> {
  const ref = await resolveEntryRef(exec, id);
  if (!ref) return { oldAccountId: null };
  const { entryId } = ref;

  // Load entry header + postings.
  const [cur] = await exec('SELECT * FROM entries WHERE id = ?', [entryId]);
  if (!cur) return { oldAccountId: null };
  if (patch.date !== undefined) checkDate(patch.date, cur.date);
  checkTime(patch.time, cur.time);
  const oldLegs = await exec('SELECT * FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);
  const acctLegs = oldLegs.filter((l) => l.account_id != null);

  // Guard: more than one account leg no longer means "transfer" — a purchase
  // paid from several accounts has them too. Both still take header-only
  // patches, because a money patch carries ONE account and ONE amount and
  // cannot say which leg it means. They get different messages: sending
  // someone who split a purchase to the Transfers screen is nonsense.
  const touchesMoney = patch.amount !== undefined || patch.category !== undefined
    || patch.account !== undefined || patch.currency !== undefined || patch.kind !== undefined;
  if (acctLegs.length > 1 && touchesMoney) {
    if (cur.kind === 'transfer') {
      throw new I18nError(TRANSACTION_ERROR_CODES.transferLegEdit, {}, 'Edit transfers from the Transfers screen');
    }
    throw new I18nError(
      TRANSACTION_ERROR_CODES.splitLegEdit,
      {},
      'Delete and re-add this purchase to change how it was paid',
    );
  }

  const oldAccountId = acctLegs.length > 0 ? String(acctLegs[0].account_id) : null;

  // Build EntryPatch header fields.
  const entryPatch: import('../core/entries').EntryPatch = {};
  if (patch.date !== undefined) entryPatch.date = patch.date;
  if (patch.time !== undefined) entryPatch.time = patch.time ?? null;
  if (patch.note !== undefined) entryPatch.notes = patch.note ?? null;
  if (patch.kind !== undefined) entryPatch.kind = patch.kind as EntryKind;
  if (patch.refundedTransactionId !== undefined) entryPatch.refundedEntryId = await purchaseEntryId(exec, patch.refundedTransactionId, entryId);
  if (patch.status !== undefined) entryPatch.status = patch.status;

  // Merchant → description + counterparty re-resolve.
  if (patch.merchant !== undefined) {
    entryPatch.description = patch.merchant;
    entryPatch.counterpartyId = await resolveCounterpartyIdByName(exec, patch.merchant);
  }

  // Determine if we need to rebuild legs.
  const rebuildLegs = patch.amount !== undefined || patch.currency !== undefined
    || patch.account !== undefined || patch.category !== undefined;

  if (!rebuildLegs) {
    // Header-only patch (date re-lock handled by rebuildEntry automatically).
    await rebuildEntry(exec, entryId, entryPatch);
    return { oldAccountId: null };
  }

  // Single-account-leg path: reconstruct legs fully resolved.
  const oldAcctLeg = acctLegs[0];
  if (!oldAcctLeg) return { oldAccountId: null };

  const [ledgerRow] = await exec(
    'SELECT base_currency FROM ledgers WHERE id = (SELECT ledger_id FROM entries WHERE id = ?)',
    [entryId],
  );
  const ledgerBase = String(ledgerRow?.base_currency ?? 'USD');

  const newAccountId = patch.account ?? String(oldAcctLeg.account_id);
  const [newAcctRow] = await exec('SELECT currency FROM accounts WHERE id = ?', [newAccountId]);
  const newAcctCcy = String(newAcctRow?.currency ?? String(oldAcctLeg.currency));

  // What the row is currently denominated in as the user sees it: the typed
  // currency when it was entered in another currency, else the account's.
  const oldTypedCcy = oldAcctLeg.orig_currency != null
    ? String(oldAcctLeg.orig_currency) : String(oldAcctLeg.currency);
  const oldTypedAmount = oldAcctLeg.orig_amount != null
    ? Number(oldAcctLeg.orig_amount) : Number(oldAcctLeg.amount);

  const nativeTypedAmount = patch.amount !== undefined ? patch.amount : Number(oldAcctLeg.amount);
  const patchCcy = patch.currency ?? (patch.account !== undefined ? newAcctCcy : String(oldAcctLeg.currency));

  // Only a figure this edit brings is judged, here and below: a stored one that would be
  // refused today may come back with the rest of the form, its sign turned by a new type.
  if (patch.amount !== undefined && ![oldTypedAmount, Number(oldAcctLeg.amount)].some((n) => Math.abs(n) === Math.abs(patch.amount!))) {
    checkAmount(patch.amount, patchCcy);
  }

  // A full-form save restates every field, money included. When the money
  // values are the row's current ones and account/date did not move, keep the
  // locked figure and rate instead of re-deriving them — a category-only edit
  // on a foreign-currency row must leave its posting exactly as it was.
  //
  // An amount sent without a currency is in the account's currency (the
  // updateTransaction contract), so it only matches a foreign-originated row's
  // typed figure when the patch names that currency.
  const accountChanged = patch.account !== undefined && patch.account !== String(oldAcctLeg.account_id);
  const moneyFieldGiven = patch.amount !== undefined || patch.currency !== undefined;
  const patchMoneyCcy = patch.currency ?? String(oldAcctLeg.currency);
  const typedMoneyUnchanged = !accountChanged
    && (patch.date === undefined || patch.date === String(cur.date))
    && (!moneyFieldGiven
      || (patchMoneyCcy === oldTypedCcy
        && (patch.amount === undefined || sameStoredAmount(patch.amount, oldTypedAmount, oldTypedCcy))));

  // Re-lock when amount/currency/date/account changed.
  const willRelock = !typedMoneyUnchanged && (patch.amount !== undefined || patch.currency !== undefined
    || patch.date !== undefined || patch.account !== undefined);

  let resolvedAmountBase: number;
  let resolvedRate: number;
  // §5.2: when the effective patch currency differs from the account's currency,
  // the user typed a foreign amount — mirror addTransaction's §5.2 two-step
  // conversion (foreign → account ccy → ledger base) and carry orig_* fields.
  let origAmount: number | null;
  let origCurrency: string | null;
  let nativeAmount: number; // amount stored on the account leg (in account currency)

  if (willRelock && patchCcy !== newAcctCcy) {
    // §5.2: foreign-currency input — two-step conversion to preserve orig fields.
    const effectiveDate = patch.date ?? String(cur.date);
    const convToAcct = await convertToBase(exec, nativeTypedAmount, patchCcy, newAcctCcy, effectiveDate);
    const convToBase2 = await convertToBase(exec, convToAcct.amountBase, newAcctCcy, ledgerBase, effectiveDate);
    nativeAmount = convToAcct.amountBase;  // account-native
    resolvedAmountBase = convToBase2.amountBase;
    resolvedRate = convToBase2.rate;
    origAmount = nativeTypedAmount;
    origCurrency = patchCcy;
  } else if (willRelock) {
    const effectiveDate = patch.date ?? String(cur.date);
    const conv = await convertToBase(exec, nativeTypedAmount, patchCcy, ledgerBase, effectiveDate);
    nativeAmount = nativeTypedAmount;
    resolvedAmountBase = conv.amountBase;
    resolvedRate = conv.rate;
    // An edited amount or currency is now in the account's currency: the old
    // orig_* pair described the replaced figure, so clear it rather than
    // carrying stale data over. An account-only move (same currency) or a
    // date-only re-lock keeps the typed figure, which is still what was entered.
    if (patch.amount !== undefined || patch.currency !== undefined) {
      origAmount = null;
      origCurrency = null;
    } else {
      origAmount = oldAcctLeg.orig_amount == null ? null : Number(oldAcctLeg.orig_amount);
      origCurrency = oldAcctLeg.orig_currency == null ? null : String(oldAcctLeg.orig_currency);
    }
  } else {
    // Pure category change (or a form restating the current money): preserve
    // the locked base/rate, the account-currency amount and the orig fields.
    nativeAmount = Number(oldAcctLeg.amount);
    resolvedAmountBase = Number(oldAcctLeg.amount_base);
    resolvedRate = Number(oldAcctLeg.exchange_rate);
    origAmount = oldAcctLeg.orig_amount == null ? null : Number(oldAcctLeg.orig_amount);
    origCurrency = oldAcctLeg.orig_currency == null ? null : String(oldAcctLeg.orig_currency);
  }

  if (!sameStoredAmount(Math.abs(nativeAmount), Math.abs(Number(oldAcctLeg.amount)), newAcctCcy)) checkAmount(nativeAmount, newAcctCcy);

  // Not rounded to the ledger's precision: when no money changed, the account leg keeps
  // its stored base figure, a legacy yen ledger's cents too (#1100). When it did change,
  // `resolveLegs` rounds both sides. (Subtracted, as -0 is a zero of its own.)
  const categorySide = 0 - resolvedAmountBase;

  // The category legs, less the fx rounding leg a base change can leave: that is a
  // residue, not a category. Counted, it made a plain purchase read as a split, and
  // a split ignores a category patch — so the edit did nothing.
  const fxCatId = await fxSystemCategoryId(exec, String(cur.ledger_id));

  // An adjustment entry's system side is the ledger's adjustment equity leg. It
  // has no spending category (the projection shows category: null), so a form
  // save sends category: null; a category patch is ignored and the equity leg is
  // rebuilt to match the new amount instead. Replacing it with a plain category
  // would fail the entry-shape check.
  if (cur.kind === 'adjustment') {
    // The system side is always the ledger's adjustment equity category; a
    // spending category cannot be chosen for an adjustment. Allow an omitted
    // or null category (an older form sent null), reject a real one.
    if (patch.category !== undefined && patch.category !== null) {
      throw new I18nError(
        'error.entry.adjustmentCategory',
        {},
        'An adjustment entry has no category to change',
      );
    }
    const oldEquity = oldLegs.find((l) => l.account_id == null
      && (fxCatId == null || String(l.category_id) !== fxCatId));
    const adjustmentCatId = oldEquity?.category_id != null
      ? String(oldEquity.category_id)
      : await adjustmentSystemCategoryId(exec, String(cur.ledger_id));
    entryPatch.legs = [
      {
        id: String(oldAcctLeg.id),
        accountId: newAccountId,
        amount: nativeAmount,
        amountBase: resolvedAmountBase,
        exchangeRate: resolvedRate,
        origAmount,
        origCurrency,
        clearedAt: oldAcctLeg.cleared_at == null ? null : String(oldAcctLeg.cleared_at),
        memo: oldAcctLeg.memo == null ? null : String(oldAcctLeg.memo),
      },
      {
        id: oldEquity ? String(oldEquity.id) : undefined,
        categoryId: adjustmentCatId,
        amountBase: categorySide,
        memo: oldEquity?.memo == null ? null : String(oldEquity.memo),
      },
    ];
    await rebuildEntry(exec, entryId, entryPatch);
    return { oldAccountId: newAccountId !== (oldAccountId ?? '') ? (oldAccountId ?? null) : null };
  }

  const plainCatLegs = oldLegs.filter(
    (l) => l.account_id == null && (fxCatId == null || String(l.category_id) !== fxCatId),
  );

  // A split (≥2 category legs) keeps its categories through any money patch.
  // A category patch is ignored, as it always was (legacy parity: it sets the
  // ignored parent default). A new amount, currency, account or date re-scales
  // every category leg in proportion instead. This path used to apply only
  // without a category patch, and then rebuilt the entry as ONE category leg:
  // food 60 + rent 40, edited to 120, became food 120.
  if (plainCatLegs.length >= 2) {
    const catLegs = plainCatLegs;
    // When no money changed, the parts stay exactly as they are stored.
    const stored = catLegs.map((l) => Number(l.amount_base));
    const scaled = willRelock ? scaleSplitLegs(stored, categorySide, ledgerBase) : stored;
    entryPatch.legs = [
      {
        id: String(oldAcctLeg.id),
        accountId: newAccountId,
        amount: nativeAmount,
        amountBase: resolvedAmountBase,
        exchangeRate: resolvedRate,
        origAmount,
        origCurrency,
        clearedAt: oldAcctLeg.cleared_at == null ? null : String(oldAcctLeg.cleared_at),
        memo: oldAcctLeg.memo == null ? null : String(oldAcctLeg.memo),
      },
      ...catLegs.map((l, i) => ({
        id: String(l.id),
        categoryId: l.category_id == null ? null : String(l.category_id),
        amountBase: scaled[i],
        memo: l.memo == null ? null : String(l.memo),
      })),
    ];
    await rebuildEntry(exec, entryId, entryPatch);
    return { oldAccountId: newAccountId !== (oldAccountId ?? '') ? (oldAccountId ?? null) : null };
  }

  // Single category leg.
  const existingCatLeg = plainCatLegs[0];
  const newCategoryId = patch.category !== undefined
    ? patch.category
    : (existingCatLeg ? (existingCatLeg.category_id == null ? null : String(existingCatLeg.category_id)) : null);

  const newLegs: import('../core/entries').LegInput[] = [
    {
      id: String(oldAcctLeg.id),
      accountId: newAccountId,
      amount: nativeAmount,
      amountBase: resolvedAmountBase,
      exchangeRate: resolvedRate,
      origAmount,
      origCurrency,
      clearedAt: oldAcctLeg.cleared_at == null ? null : String(oldAcctLeg.cleared_at),
      memo: oldAcctLeg.memo == null ? null : String(oldAcctLeg.memo),
    },
    {
      id: existingCatLeg ? String(existingCatLeg.id) : undefined,
      categoryId: newCategoryId,
      amountBase: categorySide,
      memo: existingCatLeg?.memo == null ? null : String(existingCatLeg.memo),
    },
  ];

  entryPatch.legs = newLegs;
  await rebuildEntry(exec, entryId, entryPatch);

  const movedAccount = newAccountId !== (oldAccountId ?? '') ? (oldAccountId ?? null) : null;
  return { oldAccountId: movedAccount };
}

async function fxSystemCategoryId(exec: Exec, ledgerId: string): Promise<string | null> {
  const [row] = await exec("SELECT id FROM categories WHERE ledger_id = ? AND system = 'fx'", [ledgerId]);
  return row ? String(row.id) : null;
}

async function adjustmentSystemCategoryId(exec: Exec, ledgerId: string): Promise<string | null> {
  const [row] = await exec("SELECT id FROM categories WHERE ledger_id = ? AND system = 'adjustment'", [ledgerId]);
  return row ? String(row.id) : null;
}

/** Hard-delete an entry (postings cascade). Returns the first touched account
 *  id so the caller can recompute that account's balance. */
export async function deleteTransactionRow(exec: Exec, id: string): Promise<string | null> {
  const ref = await resolveEntryRef(exec, id);
  if (!ref) return null;
  const { touchedAccountIds } = await deleteEntry(exec, ref.entryId);
  return touchedAccountIds[0] ?? null;
}

/** Confirm an entry and, when it is half of a transfer between ledgers, the
 *  other half too (#1044): confirming one alone takes the money out of one ledger
 *  without it arriving in the other. Only pending halves change: one already
 *  confirmed keeps its `confirmed_at`, and a missing one is no error. The accounts
 *  of both ledgers are recomputed. Mirrored in FinchCore
 *  `Transactions.confirmWithLinkedHalf`. */
async function confirmWithLinkedHalf(exec: Exec, entryId: string, confirmedAt: string): Promise<void> {
  const pair = await interledgerPair(exec, entryId);
  for (const id of pair.length ? pair : [entryId]) {
    await exec(
      "UPDATE entries SET status = 'confirmed', confirmed_at = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending'",
      [confirmedAt, id],
    );
    const acctLegs = await exec(
      'SELECT DISTINCT account_id FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
      [id],
    );
    for (const r of acctLegs) await recomputeAccountFromPostings(exec, String(r.account_id));
  }
}

/** Confirm a pending entry so it counts in reports and moves balances. Half of a
 *  transfer between ledgers confirms with its other half. */
export async function confirmTransaction(exec: Exec, id: string): Promise<void> {
  const ref = await resolveEntryRef(exec, id);
  if (!ref) return;
  await confirmWithLinkedHalf(exec, ref.entryId, nowIso());
}

/**
 * Confirm a pending entry and (optionally) link it to a counterparty.
 * Counterparty resolution priority: explicit counterpartyId >
 * newCounterpartyName (create + link) > leave existing link untouched.
 * Half of a transfer between ledgers confirms with its other half; the merchant
 * goes on this entry only.
 */
export async function confirmPendingWithMerchant(
  exec: Exec,
  id: string,
  resolution: { counterpartyId?: string | null; newCounterpartyName?: string | null },
): Promise<void> {
  const ref = await resolveEntryRef(exec, id);
  if (!ref) return;
  const [row] = await exec('SELECT description FROM entries WHERE id = ?', [ref.entryId]);
  if (!row) return;

  let counterpartyId: string | null = null;
  let description = String(row.description ?? '');
  if (resolution.counterpartyId) {
    const [cp] = await exec('SELECT name FROM counterparties WHERE id = ?', [
      resolution.counterpartyId,
    ]);
    if (cp) {
      counterpartyId = String(cp.id ?? resolution.counterpartyId);
      description = String(cp.name);
    }
  } else if (resolution.newCounterpartyName && resolution.newCounterpartyName.trim()) {
    const name = resolution.newCounterpartyName.trim();
    const newCpId = newId('cp');
    await exec(
      "INSERT INTO counterparties (id,name,is_verified,created_at,updated_at) VALUES (?,?,0,datetime('now'),datetime('now'))",
      [newCpId, name],
    );
    counterpartyId = newCpId;
    description = name;
  }

  const confirmedAt = nowIso();
  // COALESCE: with no merchant chosen, the row keeps the link it already has
  // (the doc comment above). Writing the null used to erase it.
  await exec(
    "UPDATE entries SET status = 'confirmed', confirmed_at = ?, counterparty_id = COALESCE(?, counterparty_id), description = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending'",
    [confirmedAt, counterpartyId, description, ref.entryId],
  );

  // The other half, and the balances of both.
  await confirmWithLinkedHalf(exec, ref.entryId, confirmedAt);
}
