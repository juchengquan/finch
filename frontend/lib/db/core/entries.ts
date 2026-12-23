// PR A of plans/DOUBLE_ENTRY_PLAN.md §3: the single write chokepoint for the
// entries/postings double-entry core. Nothing outside this module (and the
// PR B migration) writes those tables. Every function assumes the caller
// holds the API route's BEGIN/COMMIT (lib/db/server.ts:392); multi-statement
// writes compose via SAVEPOINT, the recomputeAmountBases idiom.

import { createHash } from 'node:crypto';
import type { Exec } from './repo';
import type { Tx } from '@/shared/types/transactions';
import { convertToBase, hasRateOnOrBefore } from '../queries/rates';
import { resolveCounterpartyIdByName } from '../queries/counterparties';
import { listActiveRules } from '../queries/rules';
import { applyRules, appliedRuleIdsWhere } from '@/shared/rules/engine';
import { pruneRulePatch, ruleCounterparty, canRekind, RULED_KINDS } from './rule-refs';
import { newId } from '@/shared/ids';
import { nowIso } from '../domain/_shared/clock';
import { roundSum, roundToMinorUnits, sameStoredAmount } from '@/shared/round';
import { I18nError } from '@/shared/i18n-error';
import { balanceDigitsSql, halfMinorUnit, minorUnits } from '@/shared/currency';


export type EntryKind = 'opening' | 'income' | 'expense' | 'transfer' | 'adjustment' | 'refund' | 'interledger';
export type EntryStatus = 'pending' | 'confirmed';

// --- System (equity) categories -------------------------------------------

const SYSTEM_CATEGORIES = [
  { system: 'opening', name: 'Opening balance' },
  { system: 'adjustment', name: 'Balance adjustment' },
  { system: 'fx', name: 'FX gain/loss' },
] as const;

export interface SystemCategoryIds {
  opening: string;
  adjustment: string;
  fx: string;
}

/** Idempotently seed the three equity system categories for a ledger and
 *  return their ids. Resolved by the `system` marker (rename-safe), never by
 *  id or name. Callers: tests now; seed / createLedger / migration in PR B. */
export async function ensureSystemCategories(exec: Exec, ledgerId: string): Promise<SystemCategoryIds> {
  // Filled key-by-key by the loop below — every SYSTEM_CATEGORIES.system is a
  // key of SystemCategoryIds, so the assertion is satisfied by construction.
  const out = {} as SystemCategoryIds;
  for (let i = 0; i < SYSTEM_CATEGORIES.length; i++) {
    const { system, name } = SYSTEM_CATEGORIES[i];
    const rows = await exec('SELECT id FROM categories WHERE ledger_id = ? AND system = ?', [ledgerId, system]);
    if (rows.length) {
      out[system] = String(rows[0].id);
      continue;
    }
    const id = newId('cat');
    await exec(
      `INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,system,created_at,updated_at)
       VALUES (?,?,NULL,?,'equity',NULL,NULL,?,?,datetime('now'),datetime('now'))`,
      [id, ledgerId, name, 9000 + i, system],
    );
    out[system] = id;
  }
  return out;
}

/** The ledger's interledger equity category, created on first use. It is the
 *  balancing leg of one half of a cross-ledger transfer: the money left (or
 *  joined) these books, so the book is genuinely poorer (or richer), not
 *  merely rearranged. Resolved by the `system` marker (rename-safe), never by
 *  id or name; `idx_cat_system` keeps it one per ledger. Mirrors FinchCore
 *  `Entries.ensureInterledgerCategory`. */
export async function ensureInterledgerCategory(exec: Exec, ledgerId: string): Promise<string> {
  const [existing] = await exec("SELECT id FROM categories WHERE ledger_id = ? AND system = 'interledger'", [ledgerId]);
  if (existing) return String(existing.id);
  const id = newId('cat');
  await exec(
    `INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,system,created_at,updated_at)
     VALUES (?,?,NULL,?,'equity',NULL,NULL,9003,'interledger',datetime('now'),datetime('now'))`,
    [id, ledgerId, 'Between ledgers'],
  );
  return id;
}

// --- Leg inputs -------------------------------------------------------------

export interface AccountLegInput {
  accountId: string;
  /** Signed, in the account's own currency (I3). */
  amount: number;
  /** Pre-resolved conversion (seed/migration paths); derived via
   *  convertToBase at the entry date when absent. */
  amountBase?: number;
  exchangeRate?: number;
  origAmount?: number | null;
  origCurrency?: string | null;
  clearedAt?: string | null;
  memo?: string | null;
  id?: string;
}

export interface CategoryLegInput {
  categoryId: string | null;
  /** Signed, in the ledger base (category legs are base-denominated; I3/I9). */
  amountBase: number;
  memo?: string | null;
  id?: string;
}

export type LegInput = AccountLegInput | CategoryLegInput;
/** An entry's spending-category legs: categorised, and not an equity category —
 *  not the opening, adjustment or fx rounding leg. The projection's rule for a
 *  split; counting the fx residue made a plain purchase after a base change read
 *  as one. Mirrors FinchCore `Entries.spendingCategoryLegCountSQL`. */
export const SPENDING_CATEGORY_LEGS_SQL = `SELECT category_id FROM postings WHERE entry_id = ? AND category_id IS NOT NULL
   AND category_id NOT IN (SELECT id FROM categories WHERE kind = 'equity')`;

export const isAccountLeg = (l: LegInput): l is AccountLegInput => 'accountId' in l;

export interface NewEntry {
  id?: string;
  ledgerId: string;
  date: string;
  time?: string | null;
  description: string;
  kind: EntryKind;
  status?: EntryStatus;
  legs: LegInput[];
  /** When set (null = uncategorized), append one category leg that exactly
   *  negates the account legs — the common single-category case. */
  autoBalanceCategoryId?: string | null;
  notes?: string | null;
  /** undefined → resolve from description; null → skip the lookup. */
  counterpartyId?: string | null;
  refundedEntryId?: string | null;
  sourceTemplateId?: string | null;
  /** The scheduled occurrence this entry fulfils (yyyy-MM-dd), when posted from
   *  a template. NULL for everything else. Lets a transaction dated "when I
   *  actually paid" still resolve the occurrence it was due on. */
  occurrenceDate?: string | null;
  timestamp?: string;
  skipRules?: boolean;
  /** Tags the caller chose for the new entry (the Add form). Written with the
   *  entry, after the rules' own tags. */
  tagIds?: string[];
}

interface ResolvedLeg {
  id: string;
  accountId: string | null;
  categoryId: string | null;
  amount: number;
  currency: string;
  amountBase: number;
  exchangeRate: number;
  origAmount: number | null;
  origCurrency: string | null;
  memo: string | null;
  clearedAt: string | null;
}

function categoryLeg(id: string | undefined, categoryId: string | null, amountBase: number, base: string, memo: string | null): ResolvedLeg {
  return {
    id: id ?? newId('p'), accountId: null, categoryId,
    amount: amountBase, currency: base, amountBase, exchangeRate: 1,
    origAmount: null, origCurrency: null, memo, clearedAt: null,
  };
}

async function ledgerBase(exec: Exec, ledgerId: string): Promise<string> {
  const [l] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [ledgerId]);
  if (!l) throw new Error('Ledger not found');
  return String(l.base_currency);
}

/** Which of a transfer's two legs is valued from the other, before anything is
 *  looked up: the one still to be valued with no rate on or before `date`, when
 *  its partner has one (or arrives already valued). null when both or neither
 *  do; those legs are converted as usual.
 *
 *  This is what keeps a transfer valued from its partner that way after a rate
 *  dated LATER appears: the ordinary lookup would reach forward to it on the next
 *  re-valuation (a date move, a base change), add an FX leg, and save that later
 *  rate under the transfer's date. The two amounts the user typed say more about
 *  that day than a later rate does. */
async function partnerValuedLeg(exec: Exec, base: string, date: string, inputs: LegInput[]): Promise<number | null> {
  const account = inputs.map((l, i) => (isAccountLeg(l) ? i : -1)).filter((i) => i >= 0);
  if (account.length !== 2) return null;
  const rated = async (i: number): Promise<boolean> => {
    const leg = inputs[i] as AccountLegInput;
    if (leg.amountBase !== undefined && leg.exchangeRate !== undefined) return true;
    const [acct] = await exec('SELECT currency FROM accounts WHERE id = ?', [leg.accountId]);
    if (!acct) return true; // refused below
    return hasRateOnOrBefore(exec, String(acct.currency), base, date);
  };
  const first = await rated(account[0]);
  const second = await rated(account[1]);
  if (first === second) return null;
  return first ? account[1] : account[0];
}

/** Resolve raw leg inputs: account currency + ledger guards (I3/I5), locked
 *  amount_base at the entry date unless the caller pre-resolved it. `kind`: a
 *  transfer may value one unrated leg from the other (see below).
 *
 *  `carriedAmounts`: the write changed no amount — every account leg is the
 *  stored one (see `sameAccountAmounts`). Such a leg keeps its stored amount
 *  exactly, cents and all: rounding it to the currency's precision would
 *  change a figure the user never touched (#936). */
async function resolveLegs(exec: Exec, ledgerId: string, date: string, base: string, inputs: LegInput[], kind: EntryKind, carriedAmounts = false): Promise<ResolvedLeg[]> {
  const legs: ResolvedLeg[] = [];
  // A transfer's leg with no rate to the base on or before the date, decided up
  // front; and failing that, a leg whose lookup found no rate at all.
  const partnerValued = kind === 'transfer' ? await partnerValuedLeg(exec, base, date, inputs) : null;
  let unrated: { index: number; error: unknown } | null = null;
  for (const leg of inputs) {
    if (isAccountLeg(leg)) {
      const [acct] = await exec('SELECT currency, ledger_id FROM accounts WHERE id = ?', [leg.accountId]);
      if (!acct) throw new I18nError('error.notFound.account', {}, 'Account not found');
      if (String(acct.ledger_id) !== ledgerId) throw new I18nError('error.account.otherLedger', {}, 'Account belongs to a different ledger');
      const currency = String(acct.currency);
      let amountBase = leg.amountBase;
      let exchangeRate = leg.exchangeRate;
      if (legs.length === partnerValued) {
        amountBase = 0; // valued from the other leg below
        exchangeRate = 0;
      } else if (amountBase === undefined || exchangeRate === undefined) {
        try {
          const conv = await convertToBase(exec, leg.amount, currency, base, date);
          amountBase = conv.amountBase;
          exchangeRate = conv.rate;
        } catch (e) {
          if (kind !== 'transfer' || (e as { code?: string }).code !== 'error.fx.noRate') throw e;
          if (unrated) throw unrated.error;        // neither side has a rate
          unrated = { index: legs.length, error: e }; // valued from the other leg below
          amountBase = 0;
          exchangeRate = 0;
        }
      }
      legs.push({
        id: leg.id ?? newId('p'), accountId: leg.accountId, categoryId: null,
        // Each figure to its own currency's precision (#926): the amount in the
        // account's, the base amount in the ledger's. A CARRIED leg keeps the
        // amount it was stored with (#936) — a pre-#926 yen transfer stored
        // −1000.49 / +1000.50 would be rounded to −1000 / +1001, and the two
        // sides would then differ.
        amount: carriedAmounts ? leg.amount : roundToMinorUnits(leg.amount, currency),
        currency,
        // A carried leg whose currency IS the ledger base has no conversion to
        // re-lock: its base figure is its amount, rate 1. Rounding it to the
        // base's precision would turn a pre-#926 yen figure (−1000.49) into
        // −1000 while the amount stays −1000.49, breaking I9 (#944). The exact
        // residue this leaves is booked by appendResidue below.
        amountBase: carriedAmounts && currency === base ? leg.amount : roundToMinorUnits(amountBase, base),
        exchangeRate: carriedAmounts && currency === base ? 1 : exchangeRate,
        origAmount: leg.origAmount ?? null, origCurrency: leg.origCurrency ?? null,
        memo: leg.memo ?? null, clearedAt: leg.clearedAt ?? null,
      });
    } else {
      if (leg.categoryId != null) {
        const [cat] = await exec('SELECT ledger_id FROM categories WHERE id = ?', [leg.categoryId]);
        if (!cat) throw new I18nError('error.notFound.category', {}, 'Category does not exist');
        if (String(cat.ledger_id) !== ledgerId) throw new I18nError('error.category.otherLedger', {}, 'Category belongs to a different ledger');
      }
      // A carried rebuild keeps a category leg's stored base figure verbatim
      // too (#944): the leg is in the ledger base, and rounding a pre-#926
      // yen expense's 1000.49 to 1000 just to book the cent as fx loses the
      // cent the user never edited.
      legs.push(categoryLeg(leg.id, leg.categoryId, carriedAmounts ? leg.amountBase : roundToMinorUnits(leg.amountBase, base), base, leg.memo ?? null));
    }
  }
  // A transfer's two amounts are both what the user stated moved, so they imply
  // the rate between them. When ONE side has no rate to the base, it is worth
  // exactly what the other side is worth: the entry balances with no FX leg, and
  // nothing is invented. Only when neither side can be valued (a second unrated
  // leg rethrows the first refusal above) is it still `error.fx.noRate`.
  //
  // The implied rate stays on this posting (`exchange_rate`, as applied) and is
  // NOT saved to `exchange_rates`. A transfer's figures carry its fees and
  // spread, and a saved row would be found by every later on-or-before lookup
  // for that currency — the shadowing the 1:1 pins caused (#820/#822).
  //
  // `partnerValued` (a leg with no rate on or before the date, while its partner
  // has one) takes this path without being looked up at all, so no later rate is
  // used for it or saved under its date.
  const i = partnerValued ?? unrated?.index;
  if (i !== undefined) {
    const accountLegs = legs.map((l, j) => (l.accountId != null ? j : -1)).filter((j) => j >= 0);
    const other = accountLegs.find((j) => j !== i);
    // unreachable for partnerValued, which implies two account legs
    if (accountLegs.length !== 2 || other === undefined) throw unrated?.error;
    // A carried base-currency leg keeps its exact figure (#944): rounding the
    // partner to the base's precision would leave that leg's sub-minor amount
    // unbalanced and invent an fx leg for the difference. `other` is the
    // anchor — partnerValued is never a base-currency leg, which is always
    // rated — so roundSum pairs it with the carried base leg's exact figure.
    legs[i].amountBase = roundSum(-legs[other].amountBase);
    legs[i].exchangeRate = legs[i].amount !== 0
      ? Math.round((legs[i].amountBase / legs[i].amount) * 1e6) / 1e6 : 0;
  }
  return legs;
}

/** Whatever Σ amount_base leaves becomes an explicit fx equity leg, so the
 *  entry balances to the base currency's smallest unit (I1 — no tolerance).
 *  Every leg is already at that precision (resolveLegs), so the residue is too:
 *  a dinar ledger's one-fils residue gets its leg (#926). */
async function appendResidue(exec: Exec, ledgerId: string, base: string, legs: ResolvedLeg[], exact = false): Promise<ResolvedLeg[]> {
  // `exact`: a carried rebuild may hold a base figure finer than the base's
  // precision (a pre-#926 yen leg, #944). Rounding the residue would drop it
  // and the seal trigger would refuse the entry, so book whatever roundSum
  // leaves, sub-minor unit or not.
  const sum = legs.reduce((s, l) => s + l.amountBase, 0);
  const residue = exact ? roundSum(sum) : roundToMinorUnits(sum, base);
  if (exact ? residue !== 0 : Math.abs(residue) >= halfMinorUnit(base)) {
    const sys = await ensureSystemCategories(exec, ledgerId);
    legs.push(categoryLeg(undefined, sys.fx, exact ? -residue : roundToMinorUnits(-residue, base), base, null));
  }
  return legs;
}

async function categoryMeta(exec: Exec, legs: ResolvedLeg[]): Promise<Map<string, { kind: string; system: string | null }>> {
  const ids = [...new Set(legs.filter((l) => l.categoryId != null).map((l) => String(l.categoryId)))];
  const out = new Map<string, { kind: string; system: string | null }>();
  if (!ids.length) return out;
  const rows = await exec(
    `SELECT id, kind, system FROM categories WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids,
  );
  for (const r of rows) out.set(String(r.id), { kind: String(r.kind), system: r.system == null ? null : String(r.system) });
  return out;
}

/** I7: the kind label must match the postings shape. `amountsCarried`: the
 *  account legs are the stored ones, same accounts and amounts (a rebuild that
 *  changed no amount), so the same-currency rule, which judges amounts a write
 *  sets, is not applied to them (#928). */
function validateShape(
  kind: EntryKind,
  legs: ResolvedLeg[],
  meta: Map<string, { kind: string; system: string | null }>,
  amountsCarried = false,
): void {
  const acct = legs.filter((l) => l.accountId != null);
  const cats = legs.filter((l) => l.accountId == null);
  if (legs.length < 2 || acct.length < 1) throw new Error('An entry needs at least two postings including an account leg');
  const sysOf = (l: ResolvedLeg) => (l.categoryId ? meta.get(l.categoryId)?.system ?? null : null);
  const equity = cats.filter((l) => l.categoryId != null && meta.get(l.categoryId)?.kind === 'equity');
  const plain = cats.filter((l) => !equity.includes(l));

  switch (kind) {
    case 'transfer':
      if (acct.length !== 2) throw new Error('A transfer has exactly two account legs');
      if (plain.length > 0) throw new Error('A transfer has no category leg');
      // The same checks FinchCore's validateShape makes on every write path
      // (#937): the two legs are different accounts, neither is 0 once stored
      // (a sub-half-unit amount rounds to 0 and moved nothing), and one is out
      // and one is in. The same-account case is the one that mattered: the two
      // checks above are satisfied by a "transfer" from an account to ITSELF.
      if (acct[0].accountId === acct[1].accountId) {
        throw new I18nError('error.transfer.sameAccount', {}, 'Pick two different accounts');
      }
      // The zero and sign checks judge the amounts a write SETS. A rebuild that
      // only carries the stored legs through is not judged (#936): a pre-#926
      // yen transfer stored below one yen (0.01) is a real stored amount, and
      // must never block a date edit or a base change. The same-account check
      // above still applies, and a write that sets an amount still is.
      if (!amountsCarried) {
        if (acct.some((l) => roundToMinorUnits(l.amount, l.currency) === 0)) {
          throw new I18nError('error.transfer.amountGt0', {}, 'Transfer amount must be greater than 0');
        }
        if (!(acct.some((l) => l.amount < 0) && acct.some((l) => l.amount > 0))) {
          throw new I18nError('error.transfer.receivedGt0', {}, 'Received amount must be greater than 0');
        }
      }
      // Two accounts in the SAME currency must agree to the minor unit, as
      // stored (#928). Otherwise `appendResidue` books the difference as an fx
      // leg between two accounts that cannot have one. The backstop for every
      // write path that sets amounts, as FinchCore's validateShape is; the legs
      // are already rounded (resolveLegs), so this compares stored amounts.
      // Amounts a rebuild only carries through (a date or note edit, a base
      // change) are not judged: an older transfer saved a cent apart stays as
      // it is, and is repaired only when someone edits its amounts.
      if (!amountsCarried && acct[0].currency === acct[1].currency
        && !sameStoredAmount(acct[0].amount, -acct[1].amount, acct[0].currency)) {
        throw new I18nError('error.transfer.sameCurrencyMismatch', {}, 'Same-currency transfer amounts must match');
      }
      if (equity.some((l) => sysOf(l) !== 'fx')) throw new Error('Only the FX residue may balance a transfer');
      break;
    case 'interledger':
      // One half of a cross-ledger transfer: the account leg that moved, and
      // the interledger equity leg saying it left (or joined) these books.
      // Mirrors the audit's kind-shape clause and FinchCore's validateShape.
      if (!(acct.length === 1 && plain.length === 0
        && equity.some((l) => sysOf(l) === 'interledger')
        && equity.every((l) => sysOf(l) === 'interledger' || sysOf(l) === 'fx'))) {
        throw new I18nError('error.entry.equityShape', { kind }, 'An interledger entry is one account leg against the interledger equity category');
      }
      break;
    case 'opening':
    case 'adjustment': {
      const want = kind === 'opening' ? 'opening' : 'adjustment';
      const ok = acct.length === 1 && plain.length === 0
        && equity.some((l) => sysOf(l) === want)
        && equity.every((l) => sysOf(l) === want || sysOf(l) === 'fx');
      if (!ok) throw new Error(`An ${kind} entry is one account leg against the ${want} equity category`);
      break;
    }
    default: // income / expense / refund
      // One purchase may be paid from SEVERAL accounts (split tender), so the
      // count is no longer pinned at 1. `legs.length < 2 || acct.length < 1` above
      // already guarantees at least one account leg, so nothing weaker is needed
      // here. Invariant I7 never asked for exactly one — see the plan header.
      if (plain.length < 1) throw new Error(`A ${kind} entry needs a category leg`);
      // One entry is split on at most ONE axis. Several payment legs against
      // several categories is the shape the projection double-counts, and it is
      // already refused by setTransactionSplits and unreachable from the Add
      // sheet. This is the backstop for both.
      if (acct.length > 1 && plain.length > 1) {
        throw new Error('A purchase paid from several accounts takes a single category');
      }
      if (equity.some((l) => sysOf(l) !== 'fx')) throw new Error('Equity categories cannot be booked directly');
      // EVERY account leg must be positive, not just the first. `acct[0]` was
      // adequate while there could only be one; with split tender it would wave
      // through a refund whose second leg is negative.
      if (kind === 'refund' && acct.some((l) => l.amount <= 0)) throw new Error('A refund must be positive');
  }
}

/** Double-submit backstop. NULL when time is NULL — parity with the old
 *  idx_txn_dedup, whose NULL time never collided (scheduled auto-posts).
 *  Exported for cutover.ts, which assembles legs from raw DB rows (not the
 *  full ResolvedLeg shape); it reads accountId, amount and currency. Each leg
 *  is formatted at its own currency's precision (3 for KWD/BHD, 0 for JPY) so
 *  a three-decimal ledger doesn't treat 1.001 and 1.002 as the same amount.
 *  Mirrored in FinchCore's dedup hash — the two apps share the index. JS
 *  `toFixed` is the formatter: binary-exact ties round away from zero, and a
 *  decimal at/over the currency's precision follows its double value. */
export function dedupHash(
  date: string,
  time: string | null | undefined,
  description: string,
  legs: Array<{ accountId: string | null; amount: number; currency: string }>,
): string | null {
  if (time == null) return null;
  const acct = legs
    .filter((l) => l.accountId != null)
    .map((l) => `${l.accountId}:${l.amount.toFixed(minorUnits(l.currency))}`)
    .sort()
    .join(',');
  return createHash('sha256').update(`${date}|${time}|${description}|${acct}`).digest('hex');
}

async function insertPostings(exec: Exec, entryId: string, legs: ResolvedLeg[]): Promise<void> {
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    await exec(
      `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,orig_amount,orig_currency,memo,cleared_at,sort_order)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [l.id, entryId, l.accountId, l.categoryId, l.amount, l.currency, l.amountBase, l.exchangeRate,
       l.origAmount, l.origCurrency, l.memo, l.clearedAt, i],
    );
  }
}

/** The single insert path for entries + postings (supersedes insertTxRow in
 *  PR B). Resolve → auto-balance → rules/counterparty → residue → validate →
 *  two-phase insert+seal inside a SAVEPOINT. */
export async function postEntry(exec: Exec, e: NewEntry): Promise<{ entryId: string }> {
  const entryId = e.id ?? newId('e');
  const ts = e.timestamp ?? nowIso();
  const status: EntryStatus = e.status ?? 'confirmed';
  const base = await ledgerBase(exec, e.ledgerId);

  const legs = await resolveLegs(exec, e.ledgerId, e.date, base, e.legs, e.kind);

  if (e.autoBalanceCategoryId !== undefined) {
    if (e.autoBalanceCategoryId != null) {
      const [cat] = await exec('SELECT ledger_id FROM categories WHERE id = ?', [e.autoBalanceCategoryId]);
      if (!cat) throw new I18nError('error.notFound.category', {}, 'Category does not exist');
      if (String(cat.ledger_id) !== e.ledgerId) {
        throw new I18nError('error.category.otherLedger', {}, 'Category belongs to a different ledger');
      }
    }
    const acctSum = roundToMinorUnits(legs.filter((l) => l.accountId != null).reduce((s, l) => s + l.amountBase, 0), base);
    legs.push(categoryLeg(undefined, e.autoBalanceCategoryId, roundToMinorUnits(-acctSum, base), base, null));
  }

  let description = e.description;
  let notes = e.notes ?? null;
  let kind = e.kind;
  let counterpartyId: string | null = e.counterpartyId !== undefined
    ? e.counterpartyId
    : await resolveCounterpartyIdByName(exec, description);
  let appliedRuleIds: string[] | null = null;
  let tagIdsAdd: string[] | null = null;
  let reviewedAt: string | null = null;

  // Rules engine — income/expense/refund only, mirroring insertTxRow's hook.
  const RULED: EntryKind[] = ['income', 'expense', 'refund'];
  if (!e.skipRules && RULED.includes(kind)) {
    const rules = await listActiveRules(exec, e.ledgerId);
    if (rules.length > 0) {
      // The rules engine sees ONE synthetic transaction for the whole entry.
      // Amount is the SUM of every account leg (so a rule matching ">= 100"
      // fires on a 60 + 40 split tender), and the account is the LARGEST leg
      // (an account-matching rule has to pick one, and the biggest payer is
      // the least surprising choice; on a tie the FIRST leg wins). Deriving
      // either from `legs.find` made a splits rule rebuild the category legs
      // against one leg's amount, leaving the entry unbalanced and aborting
      // the seal.
      const acctLegs = legs.filter((l) => l.accountId != null);
      // Rule conditions match on nativeAmount/currency. Across legs in
      // different currencies their raw sum is not a quantity in any
      // currency, so fall back to the ledger base, which is comparable. When
      // every leg shares a currency — including every single-account entry —
      // this is exactly the old value.
      const legCcys = new Set(acctLegs.map((l) => l.currency));
      const sharedCcy = legCcys.size === 1 ? acctLegs[0]?.currency : undefined;
      // The native total is in the legs' shared currency; across currencies it
      // is only bookkeeping for the split fractions below, kept at the base's.
      const nativeCcy = sharedCcy ?? base;
      const acctTotal = roundToMinorUnits(acctLegs.reduce((s, l) => s + l.amount, 0), nativeCcy);
      const acctTotalBase = roundToMinorUnits(acctLegs.reduce((s, l) => s + l.amountBase, 0), base);
      const acctLeg = acctLegs.reduce<ResolvedLeg | undefined>(
        (best, l) => (best === undefined || Math.abs(l.amountBase) > Math.abs(best.amountBase) ? l : best),
        undefined,
      );
      if (acctLeg) {
        const firstCat = legs.find((l) => l.accountId == null);
        const synthetic: Tx = {
          id: entryId, merchant: description, category: firstCat?.categoryId ?? null,
          amount: acctTotalBase, nativeAmount: sharedCcy != null ? acctTotal : acctTotalBase,
          currency: sharedCcy ?? base,
          account: acctLeg.accountId as string, date: e.date, time: e.time ?? undefined,
          note: notes ?? undefined, pending: status === 'pending', kind: kind as Tx['kind'],
          ledgerId: e.ledgerId, sourceTemplateId: e.sourceTemplateId ?? undefined,
          refundedTransactionId: e.refundedEntryId ?? undefined,
          counterpartyId: counterpartyId ?? undefined, tags: [],
        };
        // A purchase paid from several accounts takes a single category — the
        // rule setTransactionSplits enforces in as many words and the Add sheet
        // enforces by making the two mutually exclusive. The rules engine was the
        // one path that broke it, and the projection then copies the whole
        // `splits` array onto EVERY account-leg row, so the entry's categories are
        // summed once per payment leg: a 100 purchase reported 140 of one category
        // and 60 of another, and budgets alerted at twice the real spend. The
        // rule's other actions still apply.
        const patch = applyRules(synthetic, rules, { allowSplits: acctLegs.length <= 1 });
        await pruneRulePatch(exec, patch, e.ledgerId);
        if (patch.appliedRuleIds.length > 0) {
          if (patch.merchant !== undefined) description = patch.merchant;
          if (patch.note !== undefined) notes = patch.note;
          if (patch.kind !== undefined && RULED.includes(patch.kind as EntryKind)) kind = patch.kind as EntryKind;
          const linked = await ruleCounterparty(exec, patch);
          if (linked !== undefined) counterpartyId = linked;
          if (patch.categoryId !== undefined) {
            const cl = legs.find((l) => l.accountId == null);
            if (cl) cl.categoryId = patch.categoryId;
          }
          if (patch.splits && patch.splits.length >= 2) {
            // Replace category legs with fraction-derived ones over the TOTAL
            // of the account legs; last split absorbs the rounding remainder
            // (insertTxRow's logic, with category legs as the NEGATION of the
            // leg's share).
            const ratio = acctTotal !== 0 ? acctTotalBase / acctTotal : 1;
            for (let i = legs.length - 1; i >= 0; i--) if (legs[i].accountId == null) legs.splice(i, 1);
            let remaining = acctTotal;
            // The last split absorbs the rounding remainder in BOTH native and
            // base space — otherwise rounding -portion × ratio would drift and mint a
            // phantom sys:fx-gain residue on cross-currency entries.
            let remainingBase = acctTotalBase;
            patch.splits.forEach((s, i, arr) => {
              const portion = roundToMinorUnits(i === arr.length - 1 ? remaining : acctTotal * s.fraction, nativeCcy);
              remaining = roundToMinorUnits(remaining - portion, nativeCcy);
              const catBase = roundToMinorUnits(i === arr.length - 1 ? -remainingBase : -portion * ratio, base);
              remainingBase = roundToMinorUnits(remainingBase + catBase, base);
              legs.push(categoryLeg(undefined, s.categoryId, catBase, base, s.description ?? null));
            });
          }
          if (patch.reviewed) reviewedAt = ts;
          if (patch.tagIdsAdd && patch.tagIdsAdd.length > 0) tagIdsAdd = patch.tagIdsAdd;
          appliedRuleIds = patch.appliedRuleIds;
        }
      }
    }
  }

  // Tags chosen by the user, on top of any the rules added: written with the
  // entry, and checked here because the join table has no ledger of its own.
  if (e.tagIds?.length) {
    for (const tagId of e.tagIds) {
      const [tag] = await exec('SELECT ledger_id FROM tags WHERE id = ?', [tagId]);
      if (!tag) throw new I18nError('error.notFound.tag', {}, 'Tag does not exist');
      if (String(tag.ledger_id) !== e.ledgerId) {
        throw new I18nError('error.tag.otherLedger', {}, 'Tag belongs to a different ledger');
      }
    }
    tagIdsAdd = [...(tagIdsAdd ?? []), ...e.tagIds];
  }

  await appendResidue(exec, e.ledgerId, base, legs);
  validateShape(kind, legs, await categoryMeta(exec, legs));

  const sp = `pe_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  await exec(`SAVEPOINT ${sp}`);
  try {
    await exec(
      `INSERT INTO entries (id,ledger_id,date,time,description,kind,status,confirmed_at,counterparty_id,refunded_entry_id,source_template_id,occurrence_date,notes,applied_rule_ids,reviewed_at,dedup_hash,sealed,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
      [entryId, e.ledgerId, e.date, e.time ?? null, description, kind, status,
       status === 'confirmed' ? ts : null, counterpartyId ?? null,
       e.refundedEntryId ?? null, e.sourceTemplateId ?? null, e.occurrenceDate ?? null, notes,
       appliedRuleIds ? JSON.stringify(appliedRuleIds) : null, reviewedAt,
       e.sourceTemplateId ? null : dedupHash(e.date, e.time, description, legs), ts, ts],
    );
    await insertPostings(exec, entryId, legs);
    // Rule-added tags land inside the same SAVEPOINT (the entry row exists,
    // so the FK holds; mirrors insertTxRow's post-insert tag writes).
    // tagIdsRemove is irrelevant on a fresh entry — nothing to remove.
    if (tagIdsAdd) {
      for (const tagId of tagIdsAdd) {
        await exec('INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)', [entryId, tagId]);
      }
    }
    await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]);
    await exec(`RELEASE ${sp}`);
  } catch (err) {
    await exec(`ROLLBACK TO ${sp}`);
    await exec(`RELEASE ${sp}`);
    throw err;
  }
  return { entryId };
}

// --- Convenience wrappers (PR B's mutation cases call these) ----------------

export interface SimpleEntryInput {
  ledgerId: string;
  accountId: string;
  /** Signed, in the account's currency. */
  amount: number;
  date: string;
  description: string;
  categoryId?: string | null;
  kind?: EntryKind;
  time?: string | null;
  notes?: string | null;
  status?: EntryStatus;
  refundedEntryId?: string | null;
  sourceTemplateId?: string | null;
  /** The scheduled occurrence this entry fulfils (yyyy-MM-dd). NULL unless
   *  posted from a template. */
  occurrenceDate?: string | null;
  counterpartyId?: string | null;
  skipRules?: boolean;
  id?: string;
  timestamp?: string;
  tagIds?: string[];
}

/** One account leg + one auto-balanced category leg — today's addTransaction
 *  shape. Kind defaults to income/expense by sign, like addTransaction. */
export async function postSimple(exec: Exec, s: SimpleEntryInput): Promise<{ entryId: string }> {
  const kind = s.kind ?? (s.amount > 0 ? 'income' : 'expense');
  return postEntry(exec, {
    id: s.id, ledgerId: s.ledgerId, date: s.date, time: s.time ?? null,
    description: s.description, kind, status: s.status, notes: s.notes ?? null,
    counterpartyId: s.counterpartyId, refundedEntryId: s.refundedEntryId ?? null,
    sourceTemplateId: s.sourceTemplateId ?? null, occurrenceDate: s.occurrenceDate ?? null,
    skipRules: s.skipRules, timestamp: s.timestamp,
    legs: [{ accountId: s.accountId, amount: s.amount }],
    autoBalanceCategoryId: s.categoryId ?? null,
    tagIds: s.tagIds,
  });
}

/** Two account legs (+ auto fx residue) — supersedes createTransfer +
 *  transfer_groups. Per-leg memos carry the directional display labels; the
 *  PR B projection surfaces `memo ?? entry.description` as the Tx merchant. */
export async function postTransfer(exec: Exec, a: {
  ledgerId?: string; fromAccountId: string; toAccountId: string;
  fromAmount: number; toAmount?: number | null; date: string; time?: string | null;
  note?: string | null; status?: EntryStatus;
  sourceTemplateId?: string | null; occurrenceDate?: string | null;
  id?: string; timestamp?: string;
}): Promise<{ entryId: string }> {
  const fromAmount = Math.abs(Number(a.fromAmount));
  if (!fromAmount) throw new Error('Transfer amount must be greater than 0');
  if (a.fromAccountId === a.toAccountId) throw new Error('Pick two different accounts');
  const [from] = await exec('SELECT ledger_id, currency, name FROM accounts WHERE id = ?', [a.fromAccountId]);
  const [to] = await exec('SELECT currency, name FROM accounts WHERE id = ?', [a.toAccountId]);
  if (!from || !to) throw new I18nError('error.notFound.account', {}, 'Account not found');
  const ledgerId = a.ledgerId ?? String(from.ledger_id);
  const fromCurrency = String(from.currency);
  const toCurrency = String(to.currency);

  const typedTo = a.toAmount != null ? Math.abs(Number(a.toAmount)) : null;
  if (typedTo != null && !(typedTo > 0)) throw new Error('Received amount must be greater than 0');
  let outAmount = fromAmount;
  let toAmount: number;
  if (fromCurrency === toCurrency) {
    // Compared as stored (#928): 10.004 and 10.006 would be 10.00 and 10.01.
    if (typedTo != null && !sameStoredAmount(fromAmount, typedTo, fromCurrency)) {
      throw new I18nError('error.transfer.sameCurrencyMismatch', {}, 'Same-currency transfer amounts must match');
    }
    // A same-currency transfer moves ONE amount, as stored: both legs take the
    // rounded figure, so they are valued alike and no fx leg appears between
    // two accounts that cannot have one (10.00 / 10.004 in dollar accounts of a
    // dinar ledger valued the sides 3.774 and 3.775).
    outAmount = roundToMinorUnits(fromAmount, fromCurrency);
    toAmount = outAmount;
  } else {
    toAmount = typedTo ?? (await convertToBase(exec, fromAmount, fromCurrency, toCurrency, a.date)).amountBase;
  }

  return postEntry(exec, {
    id: a.id, ledgerId, date: a.date, time: a.time ?? null,
    description: 'Transfer', kind: 'transfer', status: a.status, notes: a.note ?? null,
    counterpartyId: null, skipRules: true,
    sourceTemplateId: a.sourceTemplateId ?? null, occurrenceDate: a.occurrenceDate ?? null,
    timestamp: a.timestamp,
    legs: [
      { accountId: a.fromAccountId, amount: -outAmount, memo: `Transfer to ${String(to.name)}` },
      { accountId: a.toAccountId, amount: toAmount, memo: `Transfer from ${String(from.name)}` },
    ],
  });
}

/** Account delta against the adjustment equity category — supersedes the
 *  kind='adjustment' row of adjustAccountBalance / reconcileAccount. */
export async function postAdjustment(exec: Exec, a: {
  ledgerId: string; accountId: string; delta: number; date: string; time?: string | null;
  note?: string | null; source?: 'manual' | 'reconcile'; id?: string; timestamp?: string;
}): Promise<{ entryId: string } | null> {
  if (!Number.isFinite(a.delta)) throw new Error('Adjustment must be a number');
  // Zero (or under the account currency's smallest unit) delta = already at
  // target: silent no-op, matching the legacy adjustAccountBalance's
  // `if (delta === 0) return` semantics.
  const delta = roundToMinorUnits(a.delta, await accountCurrency(exec, a.accountId));
  if (delta === 0) return null;
  const sys = await ensureSystemCategories(exec, a.ledgerId);
  return postEntry(exec, {
    id: a.id, ledgerId: a.ledgerId, date: a.date, time: a.time ?? null,
    description: a.source === 'reconcile' ? 'Reconciliation adjustment' : 'Balance adjustment',
    kind: 'adjustment', notes: a.note ?? null, counterpartyId: null, skipRules: true, timestamp: a.timestamp,
    legs: [{ accountId: a.accountId, amount: delta }],
    autoBalanceCategoryId: sys.adjustment,
  });
}

/** The opening-balance entry (replaces accounts.opening_balance in PR B).
 *  Pre-cleared (it IS the reconcile anchor); zero opening → no entry, null. */
export async function postOpening(exec: Exec, o: {
  ledgerId: string; accountId: string; amount: number; date: string; timestamp?: string;
}): Promise<{ entryId: string } | null> {
  const amount = roundToMinorUnits(o.amount, await accountCurrency(exec, o.accountId));
  if (amount === 0) return null;
  const id = `open-${o.accountId}`;
  // Idempotent: a replayed migration / double call returns the existing entry
  // instead of tripping the PK constraint.
  const existing = await exec('SELECT id FROM entries WHERE id = ?', [id]);
  if (existing.length) return { entryId: id };
  const sys = await ensureSystemCategories(exec, o.ledgerId);
  const ts = o.timestamp ?? nowIso();
  return postEntry(exec, {
    id, ledgerId: o.ledgerId, date: o.date,
    description: 'Opening balance', kind: 'opening', counterpartyId: null, skipRules: true, timestamp: ts,
    legs: [{ accountId: o.accountId, amount, clearedAt: ts }],
    autoBalanceCategoryId: sys.opening,
  });
}

/** Whether a rebuild's account legs are the stored ones: the same accounts with
 *  the same amounts, as a multiset (#928).
 *
 *  Compared against the amounts the write SUPPLIED, not against the ones
 *  `resolveLegs` rounds them to (#936): a rebuild that changes no amount
 *  carries the stored figures through, even where the currency's precision
 *  would round them (a pre-#926 yen transfer stored −1000.49 / +1000.50). A
 *  write that DOES set an amount is judged on what it set. */
function sameAccountAmounts(stored: Record<string, unknown>[], inputs: LegInput[]): boolean {
  const key = (accountId: unknown, amount: number) => `${String(accountId)}\u0000${amount}`;
  const before = stored.filter((r) => r.account_id != null).map((r) => key(r.account_id, Number(r.amount))).sort();
  const after = inputs.filter(isAccountLeg).map((l) => key(l.accountId, l.amount)).sort();
  return before.length === after.length && before.every((k, i) => k === after[i]);
}

/** Map a raw postings row back to the ResolvedLeg shape (validation/hashing
 *  over EXISTING legs without a rewrite). */
function rowToResolved(r: Record<string, unknown>): ResolvedLeg {
  return {
    id: String(r.id),
    accountId: r.account_id == null ? null : String(r.account_id),
    categoryId: r.category_id == null ? null : String(r.category_id),
    amount: Number(r.amount),
    currency: String(r.currency),
    amountBase: Number(r.amount_base),
    exchangeRate: Number(r.exchange_rate),
    origAmount: r.orig_amount == null ? null : Number(r.orig_amount),
    origCurrency: r.orig_currency == null ? null : String(r.orig_currency),
    memo: r.memo == null ? null : String(r.memo),
    clearedAt: r.cleared_at == null ? null : String(r.cleared_at),
  };
}

/** current_balance from the postings ledger (opening entry included — there
 *  is no opening_balance seed term). PR B swaps queries/accounts.ts's
 *  recomputeAccount over to this.
 *
 *  Rounded to the account currency's digits, but never fewer than 2 (#926): the
 *  postings are a sum of amounts each stored at most that precise (older rows at
 *  2 decimals, newer at the currency's own), so this only strips float dust. A
 *  dinar balance keeps its fils; a dollar or yen one is rounded as before. */
export async function recomputeAccountFromPostings(exec: Exec, accountId: string): Promise<void> {
  const rows = await exec(
    `SELECT COALESCE(SUM(p.amount), 0) AS total
       FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE p.account_id = ? AND e.status = 'confirmed'`,
    [accountId],
  );
  const digits = Math.max(2, minorUnits(await accountCurrency(exec, accountId)));
  await exec(
    "UPDATE accounts SET current_balance = ROUND(?, ?), updated_at = datetime('now') WHERE id = ?",
    [Number(rows[0]?.total ?? 0), digits, accountId],
  );
}

/** An account's currency; '' (two decimals, the ISO default) when there is no
 *  such account, which the write that asked then refuses as before. */
async function accountCurrency(exec: Exec, accountId: string): Promise<string> {
  const [row] = await exec('SELECT currency FROM accounts WHERE id = ?', [accountId]);
  return row ? String(row.currency) : '';
}

export interface EntryPatch {
  date?: string;
  time?: string | null;
  description?: string;
  kind?: EntryKind;
  status?: EntryStatus;
  notes?: string | null;
  counterpartyId?: string | null;
  refundedEntryId?: string | null;
  /** Full replacement of ALL legs. Omit to keep them (a date edit still
   *  re-locks account-leg bases at the new date — the locked-rate invariant).
   *  Callers MUST re-supply each account leg's `clearedAt` (and any pinned
   *  `amountBase`) — omitted fields are reset, silently un-clearing a
   *  reconciled leg or re-deriving a user-pinned rate. */
  legs?: LegInput[];
}

/** A rule patch's leg-changing actions (category / splits). */
export interface RuleLegPatch {
  categoryId?: string | null;
  splits?: Array<{ fraction: number; categoryId: string | null; description?: string }>;
}

/**
 * Write a rule patch's category/splits actions onto an existing entry, in its
 * own savepoint (mirrors postEntry's leg handling). `splits` (2+) replace the
 * category legs with fraction-derived ones over the account total, the last
 * absorbing rounding; otherwise `categoryId` updates the single plain category
 * leg. Skips recategorizing a split purchase, splits on a multi-account entry,
 * and any no-op (same category / identical leg set). Returns which action was
 * actually applied, or null when nothing changed.
 */
export async function applyRuleLegs(
  exec: Exec,
  entryId: string,
  ledgerId: string,
  patch: RuleLegPatch,
): Promise<'category' | 'splits' | null> {
  const rows = await exec('SELECT * FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);
  const acctRows = rows.filter((r) => r.account_id != null);
  if (!acctRows.length) return null;
  const [entry] = await exec('SELECT date, kind, sealed FROM entries WHERE id = ?', [entryId]);
  if (!entry) return null;
  const kind = String(entry.kind) as EntryKind;
  const date = String(entry.date);
  const wasSealed = Number(entry.sealed ?? 0) === 1;

  const fxRows = await exec("SELECT id FROM categories WHERE ledger_id = ? AND system = 'fx'", [ledgerId]);
  const fxId = fxRows[0] ? String(fxRows[0].id) : null;
  const catRows = rows.filter((r) => r.account_id == null);
  const plainCats = catRows.filter((r) => r.category_id == null
    || (fxId == null || String(r.category_id) !== fxId));

  const doSplits = !!patch.splits && patch.splits.length >= 2 && acctRows.length <= 1;
  const doCategory = !doSplits && patch.categoryId !== undefined && plainCats.length === 1;
  if (!doSplits && !doCategory) return null;
  if (doCategory) {
    const curCat = plainCats[0].category_id == null ? null : String(plainCats[0].category_id);
    if (curCat === (patch.categoryId ?? null)) return null;
  }

  const sp = `rl_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  await exec(`SAVEPOINT ${sp}`);
  try {
    if (doSplits) {
      const base = await ledgerBase(exec, ledgerId);
      const legCcys = new Set(acctRows.map((r) => String(r.currency)));
      const sharedCcy = legCcys.size === 1 ? String(acctRows[0].currency) : undefined;
      const nativeCcy = sharedCcy ?? base;
      const acctTotal = roundToMinorUnits(
        acctRows.reduce((sum, r) => sum + Number(r.amount), 0), nativeCcy);
      const acctTotalBase = roundToMinorUnits(
        acctRows.reduce((sum, r) => sum + Number(r.amount_base), 0), base);
      const inputs: LegInput[] = acctRows.map((r) => ({
        id: String(r.id),
        accountId: String(r.account_id),
        amount: Number(r.amount),
        amountBase: Number(r.amount_base),
        exchangeRate: Number(r.exchange_rate ?? 1),
        origAmount: r.orig_amount == null ? null : Number(r.orig_amount),
        origCurrency: r.orig_currency == null ? null : String(r.orig_currency),
        clearedAt: r.cleared_at == null ? null : String(r.cleared_at),
        memo: r.memo == null ? null : String(r.memo),
      }));
      const ratio = acctTotal !== 0 ? acctTotalBase / acctTotal : 1;
      let remaining = acctTotal;
      let remainingBase = acctTotalBase;
      patch.splits!.forEach((s, i, arr) => {
        const portion = roundToMinorUnits(i === arr.length - 1 ? remaining : acctTotal * s.fraction, nativeCcy);
        remaining = roundToMinorUnits(remaining - portion, nativeCcy);
        const catBase = roundToMinorUnits(i === arr.length - 1 ? -remainingBase : -portion * ratio, base);
        remainingBase = roundToMinorUnits(remainingBase + catBase, base);
        inputs.push({ categoryId: s.categoryId, amountBase: catBase, memo: s.description ?? null });
      });
      const carried = sameAccountAmounts(rows, inputs);
      const resolved = await resolveLegs(exec, ledgerId, date, base, inputs, kind, carried);
      await appendResidue(exec, ledgerId, base, resolved, carried);
      validateShape(kind, resolved, await categoryMeta(exec, resolved), carried);
      const sig = (l: ResolvedLeg | ReturnType<typeof rowToResolved>) => JSON.stringify([
        l.accountId, l.categoryId, l.amount, l.amountBase, l.origAmount ?? null,
        l.origCurrency ?? null, l.memo ?? null, l.clearedAt ?? null,
      ]);
      const before = rows.map(rowToResolved).map(sig).join('\n');
      const after = resolved.map(sig).join('\n');
      if (before === after) {
        await exec(`RELEASE ${sp}`);
        return null;
      }
      if (wasSealed) await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [entryId]);
      await exec('DELETE FROM postings WHERE entry_id = ?', [entryId]);
      await insertPostings(exec, entryId, resolved);
      // tr_post_balance adds each re-inserted account leg again; recompute the
      // touched balances from the postings ledger so they stay authoritative.
      for (const r of acctRows) await recomputeAccountFromPostings(exec, String(r.account_id));
      if (wasSealed) await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]);
      await exec(`RELEASE ${sp}`);
      return 'splits';
    }

    if (wasSealed) await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [entryId]);
    await exec('UPDATE postings SET category_id = ? WHERE id = ?', [patch.categoryId as string | null, String(plainCats[0].id)]);
    const fresh = await exec('SELECT * FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);
    const resolved = fresh.map(rowToResolved);
    validateShape(kind, resolved, await categoryMeta(exec, resolved), true);
    if (wasSealed) await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]);
    await exec(`RELEASE ${sp}`);
    return 'category';
  } catch (err) {
    await exec(`ROLLBACK TO ${sp}`);
    await exec(`RELEASE ${sp}`);
    throw err;
  }
}

/** The single edit path: unseal → patch header → (maybe) rewrite legs →
 *  reseal → recompute every touched account. Supersedes updateTransaction +
 *  updateTransfer + setTransactionSplits in PR B. */
/** `opts.deferRecompute`: collect the touched accounts there instead of
 *  recomputing their balances now. A bulk caller (recomputeAmountBases) then
 *  recomputes each account once at the end; recomputing per entry summed the
 *  account's every posting each time, which made a base change quadratic. */
export async function rebuildEntry(
  exec: Exec,
  entryId: string,
  patch: EntryPatch,
  opts: { deferRecompute?: Set<string>; skipRules?: boolean } = {},
): Promise<{ touchedAccountIds: string[] }> {
  const [cur] = await exec('SELECT * FROM entries WHERE id = ?', [entryId]);
  if (!cur) return { touchedAccountIds: [] };
  const oldLegs = await exec('SELECT * FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);
  const touched = new Set<string>(
    oldLegs.filter((l) => l.account_id != null).map((l) => String(l.account_id)),
  );

  const ledgerId = String(cur.ledger_id);
  const base = await ledgerBase(exec, ledgerId);
  const date = patch.date ?? String(cur.date);
  const kind = (patch.kind ?? String(cur.kind)) as EntryKind;
  const ts = nowIso();
  const mustRebuildLegs = patch.legs !== undefined || (patch.date !== undefined && patch.date !== String(cur.date));

  const sp = `re_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  await exec(`SAVEPOINT ${sp}`);
  try {
    await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [entryId]);

    const sets: string[] = [];
    const bind: (string | number | null)[] = [];
    if (patch.date !== undefined) { sets.push('date = ?'); bind.push(patch.date); }
    if (patch.time !== undefined) { sets.push('time = ?'); bind.push(patch.time ?? null); }
    if (patch.description !== undefined) { sets.push('description = ?'); bind.push(patch.description); }
    if (patch.kind !== undefined) { sets.push('kind = ?'); bind.push(patch.kind); }
    if (patch.notes !== undefined) { sets.push('notes = ?'); bind.push(patch.notes ?? null); }
    if (patch.counterpartyId !== undefined) { sets.push('counterparty_id = ?'); bind.push(patch.counterpartyId ?? null); }
    if (patch.refundedEntryId !== undefined) { sets.push('refunded_entry_id = ?'); bind.push(patch.refundedEntryId ?? null); }
    if (patch.status !== undefined && patch.status !== String(cur.status)) {
      sets.push('status = ?');
      bind.push(patch.status);
      if (patch.status === 'confirmed') { sets.push('confirmed_at = ?'); bind.push(ts); }
      else sets.push('confirmed_at = NULL');
    }
    sets.push('updated_at = ?');
    bind.push(ts, entryId);
    await exec(`UPDATE entries SET ${sets.join(', ')} WHERE id = ?`, bind);

    let rebuiltLegs: ResolvedLeg[] | null = null;
    if (mustRebuildLegs) {
      let inputs: LegInput[];
      if (patch.legs !== undefined) {
        inputs = patch.legs;
      } else {
        // Keep the existing legs, dropping any prior fx residue (it embodies
        // the OLD date's rates; appendResidue re-derives it below). Account
        // legs intentionally omit amountBase so resolveLegs re-locks them.
        const fxRows = await exec("SELECT id FROM categories WHERE ledger_id = ? AND system = 'fx'", [ledgerId]);
        const fxId = fxRows[0] ? String(fxRows[0].id) : null;
        inputs = oldLegs
          .filter((r) => r.category_id == null || String(r.category_id) !== fxId)
          .map((r): LegInput =>
            r.account_id != null
              ? {
                  id: String(r.id), accountId: String(r.account_id), amount: Number(r.amount),
                  origAmount: r.orig_amount == null ? null : Number(r.orig_amount),
                  origCurrency: r.orig_currency == null ? null : String(r.orig_currency),
                  clearedAt: r.cleared_at == null ? null : String(r.cleared_at),
                  memo: r.memo == null ? null : String(r.memo),
                }
              : {
                  id: String(r.id), categoryId: r.category_id == null ? null : String(r.category_id),
                  amountBase: Number(r.amount_base), memo: r.memo == null ? null : String(r.memo),
                });
      }
      await exec('DELETE FROM postings WHERE entry_id = ?', [entryId]);
      // Whether this rebuild carries the stored account legs through unchanged
      // (#936): the same accounts, with the amounts the write supplied. A
      // carried leg keeps its stored amount verbatim — the currency's precision
      // would round a pre-#926 yen figure (stored −1000.49) to whole yen, and
      // the two sides of a same-currency transfer would then differ (1000
      // against 1001), which the same-currency rule refuses.
      const carried = sameAccountAmounts(oldLegs, inputs);
      const resolved = await resolveLegs(exec, ledgerId, date, base, inputs, kind, carried);
      if (patch.legs === undefined) {
        // Date-only re-lock: account legs were re-locked at the new date;
        // kept category legs (incl. opening/adjustment equity legs — only fx
        // was dropped) scale proportionally so the category side follows the
        // re-locked figure with split proportions preserved. Rounding dust
        // lands on the fx leg via appendResidue below.
        const oldSum = oldLegs
          .filter((r) => r.account_id != null)
          .reduce((s, r) => s + Number(r.amount_base), 0);
        const newSum = resolved
          .filter((l) => l.accountId != null)
          .reduce((s, l) => s + l.amountBase, 0);
        const scale = oldSum !== 0 ? newSum / oldSum : 1;
        // scale 1 means the account side did not move: keep the category legs
        // exactly. Rounding × 1 to the base's precision would strip a carried
        // legacy cent (a pre-#926 yen expense's 1000.49, #944).
        if (scale !== 1) {
          for (const l of resolved) {
            if (l.accountId == null) {
              l.amountBase = roundToMinorUnits(l.amountBase * scale, base);
              l.amount = l.amountBase; // category legs keep amount == amount_base (I9)
            }
          }
        }
      }
      await appendResidue(exec, ledgerId, base, resolved, carried);
      validateShape(kind, resolved, await categoryMeta(exec, resolved), carried);
      await insertPostings(exec, entryId, resolved);
      for (const l of resolved) if (l.accountId != null) touched.add(l.accountId);
      rebuiltLegs = resolved;
    }

    if (!mustRebuildLegs && patch.kind !== undefined && patch.kind !== String(cur.kind)) {
      // A kind-only edit must still satisfy I7 — the seal trigger checks
      // balance, not kind↔shape, so validate against the existing legs.
      const current = oldLegs.map(rowToResolved);
      validateShape(kind, current, await categoryMeta(exec, current));
    }

    // On-edit rules (#1015): rules flagged run_on_edit re-run against the
    // entry as it now stands (after the user's patch) and their patch is
    // written directly inside this savepoint — never by re-entering
    // rebuildEntry — so a rule cannot trigger itself or loop.
    if (!opts.skipRules) {
      const [eff] = await exec('SELECT * FROM entries WHERE id = ?', [entryId]);
      const effKind = eff ? String(eff.kind) : '';
      if (eff && RULED_KINDS.includes(effKind)) {
        const rules = await listActiveRules(exec, String(eff.ledger_id));
        if (rules.some((r) => r.runOnEdit)) {
          const effLegs = await exec('SELECT * FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);
          const acctLegs = effLegs.filter((l) => l.account_id != null);
          if (acctLegs.length) {
            const legCcys = new Set(acctLegs.map((l) => String(l.currency)));
            const sharedCcy = legCcys.size === 1 ? String(acctLegs[0].currency) : undefined;
            const nativeCcy = sharedCcy ?? base;
            const acctTotal = roundToMinorUnits(
              acctLegs.reduce((sum, l) => sum + Number(l.amount), 0), nativeCcy);
            const acctTotalBase = roundToMinorUnits(
              acctLegs.reduce((sum, l) => sum + Number(l.amount_base), 0), base);
            const largest = acctLegs.reduce((best, l) =>
              Math.abs(Number(l.amount_base)) > Math.abs(Number(best.amount_base)) ? l : best);
            const catRows = effLegs.filter((l) => l.account_id == null);
            const metaMap = await categoryMeta(exec, catRows.map(rowToResolved));
            const plainCats = catRows.filter((l) => l.category_id == null
              || metaMap.get(String(l.category_id))?.kind !== 'equity');
            const tagRows = await exec('SELECT tag_id FROM entry_tags WHERE entry_id = ?', [entryId]);
            const synthetic: Tx = {
              id: entryId,
              merchant: eff.description == null ? '' : String(eff.description),
              category: plainCats[0]?.category_id == null ? null : String(plainCats[0].category_id),
              amount: acctTotalBase,
              nativeAmount: sharedCcy != null ? acctTotal : acctTotalBase,
              currency: sharedCcy ?? base,
              account: String(largest.account_id),
              date: String(eff.date),
              time: eff.time == null ? undefined : String(eff.time),
              note: eff.notes == null ? undefined : String(eff.notes),
              pending: String(eff.status) === 'pending',
              kind: effKind as Tx['kind'],
              ledgerId: String(eff.ledger_id),
              sourceTemplateId: eff.source_template_id == null ? undefined : String(eff.source_template_id),
              occurrenceDate: eff.occurrence_date == null ? undefined : String(eff.occurrence_date),
              refundedTransactionId: eff.refunded_entry_id == null ? undefined : String(eff.refunded_entry_id),
              counterpartyId: eff.counterparty_id == null ? undefined : String(eff.counterparty_id),
              tags: tagRows.map((t) => String(t.tag_id)),
            };
            const rpatch = applyRules(synthetic, rules, {
              onEditOnly: true,
              allowSplits: acctLegs.length <= 1,
            });
            await pruneRulePatch(exec, rpatch, String(eff.ledger_id));
            if (rpatch.appliedRuleIds.length > 0) {
              let newKind: EntryKind = effKind as EntryKind;
              const desc = rpatch.merchant ?? null;
              const cpId = await ruleCounterparty(exec, rpatch);
              if (rpatch.kind !== undefined && RULED_KINDS.includes(rpatch.kind)
                && (await canRekind(exec, entryId, rpatch.kind))) {
                newKind = rpatch.kind as EntryKind;
              }
              const beforeTags = new Set(tagRows.map((t) => String(t.tag_id)));
              const beforeDesc = eff.description == null ? '' : String(eff.description);
              const beforeNote = eff.notes == null ? null : String(eff.notes);
              const beforeCp = eff.counterparty_id == null ? null : String(eff.counterparty_id);
              const descChanged = desc !== null && desc !== beforeDesc;
              const noteChanged = rpatch.note !== undefined && rpatch.note !== beforeNote;
              const cpChanged = cpId !== undefined && cpId !== beforeCp;
              const kindChanged = newKind !== effKind;
              const reviewedChanged = rpatch.reviewed === true && eff.reviewed_at == null;

              // Write header changes first so applyRuleLegs validates against the
              // rule's new kind (not the pre-rule one).
              const headerSets: string[] = [];
              const headerBind: (string | number | null)[] = [];
              if (descChanged && desc !== null) {
                headerSets.push('description = ?'); headerBind.push(desc);
                patch.description = desc; // keep dedup_hash in step with the rule's rename
              }
              if (cpChanged) { headerSets.push('counterparty_id = ?'); headerBind.push(cpId ?? null); }
              if (noteChanged) { headerSets.push('notes = ?'); headerBind.push(rpatch.note ?? null); }
              if (kindChanged) { headerSets.push('kind = ?'); headerBind.push(newKind); }
              if (reviewedChanged) { headerSets.push('reviewed_at = ?'); headerBind.push(ts); }
              if (headerSets.length) {
                headerSets.push('updated_at = ?'); headerBind.push(ts, entryId);
                await exec(`UPDATE entries SET ${headerSets.join(', ')} WHERE id = ?`, headerBind);
              }

              const legMode = await applyRuleLegs(exec, entryId, String(eff.ledger_id), rpatch);
              const tagsAdded = new Set((rpatch.tagIdsAdd ?? []).filter((id) => !beforeTags.has(id)));
              const tagsRemoved = new Set((rpatch.tagIdsRemove ?? []).filter((id) => beforeTags.has(id)));

              const effectiveIds = appliedRuleIdsWhere(rpatch, (a) => {
                switch (a.type) {
                  // Or the link its name gave, where the rule names no merchant itself.
                  case 'set_merchant': return descChanged || (cpChanged && rpatch.counterpartyId === undefined);
                  case 'set_note': return noteChanged;
                  case 'set_kind': return kindChanged;
                  case 'set_counterparty': return cpChanged;
                  case 'add_tag': return tagsAdded.has(a.tagId);
                  case 'remove_tag': return tagsRemoved.has(a.tagId);
                  case 'mark_reviewed': return reviewedChanged;
                  case 'set_category': return legMode === 'category';
                  case 'split': return legMode === 'splits';
                }
              });

              if (effectiveIds.length > 0) {
                let prevIds: string[] = [];
                if (eff.applied_rule_ids != null) {
                  try {
                    const v = JSON.parse(String(eff.applied_rule_ids));
                    if (Array.isArray(v)) prevIds = v.map(String);
                  } catch { /* corrupt column: start a fresh list */ }
                }
                const ids = [...prevIds];
                for (const id of effectiveIds) if (!ids.includes(id)) ids.push(id);
                await exec('UPDATE entries SET applied_rule_ids = ?, updated_at = ? WHERE id = ?',
                  [JSON.stringify(ids), ts, entryId]);
                for (const tagId of tagsAdded) {
                  await exec('INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)', [entryId, tagId]);
                }
                for (const tagId of tagsRemoved) {
                  await exec('DELETE FROM entry_tags WHERE entry_id = ? AND tag_id = ?', [entryId, tagId]);
                }
                if (!legMode && kindChanged) {
                  const fresh = await exec('SELECT * FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);
                  const resolved = fresh.map(rowToResolved);
                  validateShape(newKind, resolved, await categoryMeta(exec, resolved), true);
                }
              } else if (!legMode && kindChanged) {
                const fresh = await exec('SELECT * FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);
                const resolved = fresh.map(rowToResolved);
                validateShape(newKind, resolved, await categoryMeta(exec, resolved), true);
              }
            }
          }
        }
      }
    }

    // Re-stamp the dedup hash from the entry's EFFECTIVE content — an edited
    // entry must collide (or not) on what it now says, not what it once said.
    // Editing an entry into an exact duplicate of another trips the UNIQUE
    // index right here, rolling the whole edit back.
    // ...but ONLY for an entry that already has a hash. The INSERT withholds one
    // from scheduled-template postings (a template legitimately produces identical
    // rows month after month), and re-stamping unconditionally invented a hash for
    // exactly those — so the first edit of the second posting collided with the
    // first. A NULL hash is the only signal, so the rule is "never create a hash
    // where there wasn't one". The cost is that an entry stored without a time does
    // not gain dedup cover if an edit later gives it one, which is the same
    // carve-out the insert already makes.
    if (cur.dedup_hash != null) {
      const effTime = patch.time !== undefined ? patch.time ?? null : cur.time == null ? null : String(cur.time);
      const effDesc = patch.description !== undefined ? patch.description : cur.description == null ? '' : String(cur.description);
      const hashLegs = rebuiltLegs ?? oldLegs.map(rowToResolved);
      await exec('UPDATE entries SET dedup_hash = ? WHERE id = ?', [dedupHash(date, effTime, effDesc, hashLegs), entryId]);
    }

    await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]);
    await exec(`RELEASE ${sp}`);
  } catch (err) {
    await exec(`ROLLBACK TO ${sp}`);
    await exec(`RELEASE ${sp}`);
    throw err;
  }

  if (opts.deferRecompute) for (const id of touched) opts.deferRecompute.add(id);
  else for (const id of touched) await recomputeAccountFromPostings(exec, id);
  return { touchedAccountIds: [...touched] };
}

/** Delete the whole entry (postings cascade; the sealed DELETE guard passes
 *  because the parent row goes first), then recompute the touched accounts, or
 *  collect them in `opts.deferRecompute` for a caller that deletes many.
 *  In PR B this is the one delete path — deleting any leg's Tx.id removes the
 *  entire entry, killing the orphan-transfer-leg bug class (F1). */
export async function deleteEntry(
  exec: Exec,
  entryId: string,
  opts: { deferRecompute?: Set<string> } = {},
): Promise<{ touchedAccountIds: string[] }> {
  const rows = await exec(
    'SELECT DISTINCT account_id AS a FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [entryId],
  );
  // A grid member is deleted like any entry (Decision 19). Remember its group
  // first so that every delete path — deleteTransaction, deleteTransfer,
  // deleteInterledgerTransfer, … — applies "a group of one is not a group"
  // (Decision 20) once the row is gone.
  const [groupRow] = await exec('SELECT group_id FROM entries WHERE id = ?', [entryId]);
  const groupId = groupRow?.group_id == null ? null : String(groupRow.group_id);
  await exec('DELETE FROM entries WHERE id = ?', [entryId]);
  await clearGroupIfAlone(exec, groupId);
  const ids = rows.map((r) => String(r.a)).sort();
  if (opts.deferRecompute) for (const id of ids) opts.deferRecompute.add(id);
  else for (const id of ids) await recomputeAccountFromPostings(exec, id);
  return { touchedAccountIds: ids };
}

/** A group of one is not a group (native Decision 20): after a member of a
 *  split purchase is deleted, drop the link when at most one member is left.
 *  Enforced at write time rather than by the audit, because `AuditProblem.code`
 *  is the web's exact ten-code union and an eleventh would be a wire-format
 *  change. Mirrors FinchCore `Transactions.clearGroupIfAlone`. */
export async function clearGroupIfAlone(exec: Exec, groupId: string | null | undefined): Promise<void> {
  if (groupId == null) return;
  const [row] = await exec('SELECT COUNT(*) AS n FROM entries WHERE group_id = ?', [groupId]);
  if (Number(row?.n ?? 0) <= 1) {
    await exec('UPDATE entries SET group_id = NULL WHERE group_id = ?', [groupId]);
  }
}

export interface EntryRef {
  entryId: string;
  postingId: string | null;
  accountId: string | null;
}

/** Boundary id resolver: the client's Tx.id is an ACCOUNT-POSTING id (design
 *  doc §4.2); server code accepts either a posting id or an entry id. */
export async function resolveEntryRef(exec: Exec, id: string): Promise<EntryRef | null> {
  const [p] = await exec('SELECT id, entry_id, account_id FROM postings WHERE id = ?', [id]);
  if (p) {
    return {
      entryId: String(p.entry_id),
      postingId: String(p.id),
      accountId: p.account_id == null ? null : String(p.account_id),
    };
  }
  const [en] = await exec('SELECT id FROM entries WHERE id = ?', [id]);
  if (!en) return null;
  const [leg] = await exec(
    'SELECT id, account_id FROM postings WHERE entry_id = ? AND account_id IS NOT NULL ORDER BY sort_order LIMIT 1',
    [id],
  );
  return {
    entryId: id,
    postingId: leg ? String(leg.id) : null,
    accountId: leg?.account_id == null ? null : String(leg.account_id),
  };
}

/** Both entry ids of the cross-ledger transfer `id` (a posting or entry id)
 *  belongs to, ordered by ledger. Empty when it is not part of one. Neither
 *  half is valid alone, so every delete path has to take the pair. */
export async function interledgerPair(exec: Exec, id: string): Promise<string[]> {
  const entryId = (await resolveEntryRef(exec, id))?.entryId ?? id;
  const [row] = await exec('SELECT interledger_link_id AS link FROM entries WHERE id = ?', [entryId]);
  if (!row || row.link == null) return [];
  const rows = await exec(
    'SELECT id FROM entries WHERE interledger_link_id = ? ORDER BY ledger_id',
    [String(row.link)],
  );
  return rows.map((r) => String(r.id));
}

export interface AuditProblem {
  code: 'unsealed' | 'unbalanced' | 'too-few-legs' | 'no-account-leg' | 'currency-mismatch'
      | 'cross-ledger' | 'base-identity' | 'kind-shape' | 'trial-balance' | 'balance-drift'
      /** File-wide: a table an older finch brought back, with rows (brought-back.ts). */
      | 'brought-back-table';
  entryId?: string;
  detail: string;
}

/** The audit-summary shape carried by /api/db-info, the backup-provider
 *  context, and the Settings ▸ Audit Row. One alias so all three reference
 *  the same field set. */
export interface DbAudit {
  problems: AuditProblem[];
  problemCount: number;
  checkedAt: string;
}

/** The balance-drift check derives and compares each balance at the precision
 *  the cache keeps it (`recomputeAccountFromPostings`): 3 decimals for a
 *  3-decimal currency, 2 otherwise (#926). At cents, a correct dinar balance
 *  ending in 5 fils read a cent off. */
const BALANCE_DIGITS = balanceDigitsSql('a.currency');

/** Read-only semantic sweep over the entries ledger (design doc §3.3 / I8).
 *  Post-cutover, postings drive accounts.current_balance via the post-insert
 *  `tr_post_balance` trigger (entries-schema.ts) plus explicit
 *  `recomputeAccountFromPostings` calls on edits/deletes, so the cache-vs-
 *  derived check is on by default. Pass `checkBalances: false` only when
 *  intentionally exercising the cache (e.g. a fixture that deliberately
 *  seeds drift to verify detection). */
export async function auditLedger(exec: Exec, ledgerId?: string, opts: { checkBalances?: boolean } = {}): Promise<AuditProblem[]> {
  const checkBalances = opts.checkBalances ?? true;
  const problems: AuditProblem[] = [];
  const scope = ledgerId ? 'AND e.ledger_id = ?' : '';
  const bind = ledgerId ? [ledgerId] : [];

  for (const r of await exec(`SELECT e.id FROM entries e WHERE e.sealed = 0 ${scope}`, bind)) {
    problems.push({ code: 'unsealed', entryId: String(r.id), detail: 'entry was never sealed (torn write)' });
  }
  for (const r of await exec(
    `SELECT e.id, ROUND(SUM(p.amount_base), 2) AS s FROM entries e JOIN postings p ON p.entry_id = e.id
      WHERE 1=1 ${scope} GROUP BY e.id HAVING ROUND(SUM(p.amount_base), 2) != 0`, bind)) {
    problems.push({ code: 'unbalanced', entryId: String(r.id), detail: `postings sum to ${r.s}, not 0` });
  }
  for (const r of await exec(
    `SELECT e.id, COUNT(p.id) AS n, SUM(CASE WHEN p.account_id IS NOT NULL THEN 1 ELSE 0 END) AS a
       FROM entries e LEFT JOIN postings p ON p.entry_id = e.id
      WHERE 1=1 ${scope} GROUP BY e.id HAVING n < 2 OR a < 1`, bind)) {
    problems.push({
      code: Number(r.a) < 1 ? 'no-account-leg' : 'too-few-legs',
      entryId: String(r.id),
      detail: `${r.n} postings, ${r.a} account legs`,
    });
  }
  for (const r of await exec(
    `SELECT p.id, e.id AS eid FROM postings p JOIN entries e ON e.id = p.entry_id JOIN accounts a ON a.id = p.account_id
      WHERE p.currency != a.currency ${scope}`, bind)) {
    problems.push({ code: 'currency-mismatch', entryId: String(r.eid), detail: `posting ${r.id} not in its account's currency` });
  }
  for (const r of await exec(
    `SELECT p.id, e.id AS eid FROM postings p JOIN entries e ON e.id = p.entry_id
       LEFT JOIN accounts a ON a.id = p.account_id
       LEFT JOIN categories c ON c.id = p.category_id
      WHERE ((p.account_id IS NOT NULL AND a.ledger_id != e.ledger_id)
          OR (p.category_id IS NOT NULL AND c.ledger_id != e.ledger_id)) ${scope}`, bind)) {
    problems.push({ code: 'cross-ledger', entryId: String(r.eid), detail: `posting ${r.id} references another ledger` });
  }
  for (const r of await exec(
    `SELECT p.id, e.id AS eid FROM postings p JOIN entries e ON e.id = p.entry_id JOIN ledgers l ON l.id = e.ledger_id
      WHERE p.currency = l.base_currency AND ROUND(p.amount - p.amount_base, 2) != 0 ${scope}`, bind)) {
    problems.push({ code: 'base-identity', entryId: String(r.eid), detail: `posting ${r.id}: amount != amount_base in the base currency (I9)` });
  }
  // I7 kind↔shape: count account legs / plain-category legs / equity legs per
  // entry and compare against the kind's contract.
  for (const r of await exec(
    `SELECT e.id, e.kind,
            SUM(CASE WHEN p.account_id IS NOT NULL THEN 1 ELSE 0 END) AS acct,
            SUM(CASE WHEN p.account_id IS NULL AND COALESCE(c.kind, '') != 'equity' THEN 1 ELSE 0 END) AS plain,
            SUM(CASE WHEN COALESCE(c.kind, '') = 'equity' AND c.system = 'opening'    THEN 1 ELSE 0 END) AS eq_open,
            SUM(CASE WHEN COALESCE(c.kind, '') = 'equity' AND c.system = 'adjustment' THEN 1 ELSE 0 END) AS eq_adj,
            SUM(CASE WHEN COALESCE(c.kind, '') = 'equity' AND c.system = 'fx'         THEN 1 ELSE 0 END) AS eq_fx,
            SUM(CASE WHEN COALESCE(c.kind, '') = 'equity' AND c.system = 'interledger' THEN 1 ELSE 0 END) AS eq_inter,
            SUM(CASE WHEN p.account_id IS NOT NULL AND p.amount <= 0 THEN 1 ELSE 0 END) AS neg_acct
       FROM entries e JOIN postings p ON p.entry_id = e.id LEFT JOIN categories c ON c.id = p.category_id
      WHERE 1=1 ${scope} GROUP BY e.id`, bind)) {
    const kind = String(r.kind);
    const acct = Number(r.acct);
    const plain = Number(r.plain);
    const eqOpen = Number(r.eq_open);
    const eqAdj = Number(r.eq_adj);
    const eqFx = Number(r.eq_fx);
    const eqInter = Number(r.eq_inter);
    const negAcct = Number(r.neg_acct);
    const bad =
      (kind === 'transfer' && (acct !== 2 || plain > 0 || eqOpen + eqAdj > 0)) ||
      (kind === 'opening' && (acct !== 1 || plain > 0 || eqOpen < 1 || eqAdj > 0)) ||
      (kind === 'adjustment' && (acct !== 1 || plain > 0 || eqAdj < 1 || eqOpen > 0)) ||
      (kind === 'refund' && negAcct > 0) ||
      // `acct < 1` not `acct !== 1`: split tender means one purchase may be paid
      // from several accounts. Mirrors ios/FinchCore/.../Audit.swift — invariant I7
      // never required a single account leg for income/expense/refund.
      (['income', 'expense', 'refund'].includes(kind) && (acct < 1 || plain < 1 || eqOpen + eqAdj > 0)) ||
      // One half of a transfer between ledgers (iOS-only): exactly one account
      // leg (the money leaving or arriving), no ordinary category leg (it is not
      // spending), exactly one interledger equity leg (where it went). Ported
      // from Audit.swift; the clauses above flag only the kinds they name, so a
      // malformed half would otherwise pass. The detail keeps iOS's wording.
      (kind === 'interledger' && (acct !== 1 || plain > 0 || eqInter !== 1 || eqOpen + eqAdj > 0));
    if (bad) {
      problems.push({
        code: 'kind-shape', entryId: String(r.id),
        detail: `kind=${kind} but shape is acct=${acct} plain=${plain} eq=[${eqOpen},${eqAdj},${eqFx}]`,
      });
    }
  }
  const tb = await exec(
    `SELECT e.ledger_id AS lid, ROUND(SUM(p.amount_base), 2) AS s
       FROM postings p JOIN entries e ON e.id = p.entry_id WHERE 1=1 ${scope} GROUP BY e.ledger_id`, bind);
  for (const r of tb) {
    if (Number(r.s) !== 0) problems.push({ code: 'trial-balance', detail: `ledger ${r.lid} trial balance is ${r.s}, not 0` });
  }
  if (checkBalances) {
    for (const r of await exec(
      `SELECT * FROM (
         SELECT a.id, a.current_balance AS cached, ROUND(COALESCE((
                  SELECT SUM(p.amount) FROM postings p JOIN entries e ON e.id = p.entry_id
                   WHERE p.account_id = a.id AND e.status = 'confirmed'), 0), ${BALANCE_DIGITS}) AS derived,
                ${BALANCE_DIGITS} AS digits
           FROM accounts a ${ledgerId ? 'WHERE a.ledger_id = ?' : ''}
       ) WHERE ROUND(cached - derived, digits) != 0`, bind)) {
      problems.push({ code: 'balance-drift', detail: `account ${r.id}: cached ${r.cached} vs derived ${r.derived}` });
    }
  }
  // File-wide, so only in the unscoped audit: tables an older finch brought back.
  if (!ledgerId) {
    const { broughtBackTables } = await import('./brought-back');
    problems.push(...(await broughtBackTables(exec)));
  }
  return problems;
}
