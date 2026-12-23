// The transaction view's draft (#1038): what the person changed, beside the
// transaction as it is now, and the one save that turns the first into the second.
// Pure, so every money rule here is tested without a screen.
//
// A draft holds only what was edited. Every other field is read from the live
// transaction, so a change made elsewhere shows up by itself, and is never sent
// back as if the person had chosen it. `base` remembers what an edited field said
// when the edit began: when the live value has moved since, that is a conflict,
// and the person picks which one stays.

import { minorUnits } from '@/shared/currency';
import { convertAtDate, rateToHubAt } from '@/shared/fx';
import { roundToMinorUnits, sameStoredAmount } from '@/shared/round';
import { scaleSplitLegs, splitEditorState } from '@/shared/split-allocation';
import type { ExchangeRate } from '@/shared/types/exchangeRates';
import type { TransactionEdit } from '@/lib/db/domain/transactions/types';
import type { SnapshotKey, TxSnapshot } from '@/shared/transaction-snapshot';

export type EditableKind = 'expense' | 'income' | 'refund';

export interface SplitRow {
  key: string;
  /** '' until one is picked. */
  categoryId: string;
  /** A magnitude, as typed. */
  amount: string;
}

export interface MerchantPick {
  name: string;
  /** Not in the merchant list yet: saving adds it. */
  create?: boolean;
  /** An unverified merchant the person picked: saving verifies it. */
  verifyId?: string;
}

export interface TxDraft {
  /** What each edited field said when its edit began. */
  base: Partial<TxSnapshot>;
  kind?: EditableKind;
  merchant?: MerchantPick;
  account?: string;
  /** Magnitudes, as typed; the sign comes from the type. */
  amount?: string;
  otherAmount?: string;
  currency?: string;
  /** A person chose the currency, so another account doesn't change it. */
  currencyPicked?: boolean;
  /** The amount is one the form converted, not one a person typed. */
  converted?: boolean;
  /** The new account's currency has no rate, so the amount has to be typed. */
  rateMissing?: { from: string; to: string };
  date?: string;
  time?: string;
  note?: string;
  status?: 'pending' | 'confirmed';
  category?: string | null;
  /** The category came with the refunded purchase, not from the person. */
  adoptedCategory?: boolean;
  /** [] takes the split off. */
  splits?: SplitRow[];
  refundOf?: string | null;
  reviewed?: boolean;
  addTags: string[];
  removeTags: string[];
  newTags: { id: string; name: string }[];
  files: File[];
  removeFiles: string[];
}

export const EMPTY_DRAFT: TxDraft = {
  base: {}, addTags: [], removeTags: [], newTags: [], files: [], removeFiles: [],
};

// --- Money rules (#1014) ----------------------------------------------------

/** Convert an amount between two currencies at a date, rounded to the target
 *  currency's minor units (the server's `convertToBase` rule). null when a rate is
 *  unavailable. */
export function convertAmountAtDate(
  amount: number, from: string, to: string, date: string, rates: readonly ExchangeRate[],
): number | null {
  const converted = convertAtDate(amount, from, to, [...rates], date);
  return converted == null ? null : roundToMinorUnits(converted, to);
}

/** What an amount typed in another currency than the account's does to the account:
 *  the figure the server will book there. Without a rate it says for which currency,
 *  as the server's refusal does. null when there is nothing to convert. */
export function accountCharge(
  amount: number, currency: string, accountCurrency: string, date: string, rates: readonly ExchangeRate[],
): { charged: number } | { missing: string } | null {
  if (currency === accountCurrency) return null;
  const missing = [currency, accountCurrency].find((code) => rateToHubAt([...rates], code, date) === null);
  if (missing) return { missing };
  return { charged: convertAmountAtDate(amount, currency, accountCurrency, date, rates) ?? NaN };
}

/** What the amount becomes when the account changes to one in another currency:
 *  converted at the transaction's date (the rate the server will lock on save).
 *  null without a rate: one is never made up, the person types the amount. */
export function convertOnAccountChange(
  text: string, fromCurrency: string, toCurrency: string, date: string, rates: readonly ExchangeRate[],
): { amount: string; currency: string } | null {
  if (fromCurrency === toCurrency) return { amount: text, currency: fromCurrency };
  const value = parseFloat(text);
  if (!Number.isFinite(value)) return { amount: text, currency: toCurrency };
  const converted = convertAmountAtDate(value, fromCurrency, toCurrency, date, rates);
  return converted == null ? null : { amount: amountText(converted, toCurrency), currency: toCurrency };
}

/** A magnitude with its currency's own digits: 1.234 dinars at two would save 1.23. */
export const amountText = (amount: number, currency: string) => Math.abs(amount).toFixed(minorUnits(currency));

/** What an amount field accepts. */
export const cleanAmount = (text: string) => text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');

/** The same for a balance, which may be negative. Its field is a text field: a phone's
 *  number pad has no minus. */
export const cleanBalance = (text: string) => (text.trimStart().startsWith('-') ? '-' : '') + cleanAmount(text);

const splitSignature = (rows: readonly { categoryId: string; amount: number }[]) =>
  rows.map((r) => `${r.categoryId}:${r.amount}`).join('|');

const parseSplits = (signature: string) =>
  (signature === '' ? [] : signature.split('|')).map((part) => {
    const at = part.lastIndexOf(':');
    return { categoryId: part.slice(0, at), amount: Number(part.slice(at + 1)) };
  });

// --- The draft beside the live transaction ----------------------------------

const signFor = (draft: TxDraft, live: TxSnapshot) =>
  draft.kind === undefined ? (live.amount < 0 ? -1 : 1) : draft.kind === 'expense' ? -1 : 1;

/** The edited fields, as the values a snapshot would hold. */
function edited(draft: TxDraft, live: TxSnapshot): Partial<TxSnapshot> {
  const out: Partial<TxSnapshot> = {};
  const sign = signFor(draft, live);
  if (draft.kind !== undefined) out.kind = draft.kind;
  if (draft.merchant !== undefined) out.merchant = draft.merchant.name.trim();
  if (draft.account !== undefined) out.account = draft.account;
  if (draft.currency !== undefined) out.currency = draft.currency;
  if (draft.amount !== undefined || draft.kind !== undefined) {
    out.amount = sign * (draft.amount === undefined ? Math.abs(live.amount) : parseFloat(draft.amount));
  }
  if (draft.otherAmount !== undefined) out.otherAmount = Math.sign(live.otherAmount ?? 1) * parseFloat(draft.otherAmount);
  if (draft.date !== undefined) out.date = draft.date;
  if (draft.time !== undefined) out.time = draft.time;
  if (draft.note !== undefined) out.note = draft.note.trim();
  if (draft.status !== undefined) out.status = draft.status;
  if (draft.category !== undefined) out.category = draft.category;
  if (draft.splits !== undefined) {
    out.splits = splitSignature(draft.splits.map((r) => ({ categoryId: r.categoryId, amount: sign * parseFloat(r.amount) })));
  }
  if (draft.refundOf !== undefined) out.refundOf = draft.refundOf;
  if (draft.reviewed !== undefined) out.reviewed = draft.reviewed;
  return out;
}

/** Whether two values of a field are the same once stored. */
function same(key: SnapshotKey, a: TxSnapshot[SnapshotKey], b: TxSnapshot[SnapshotKey], currency: string): boolean {
  if (key === 'amount' || key === 'otherAmount') {
    return typeof a === 'number' && typeof b === 'number' ? sameStoredAmount(a, b, currency) : a === b;
  }
  if (key === 'splits') {
    const [x, y] = [parseSplits(String(a)), parseSplits(String(b))];
    return x.length === y.length
      && x.every((r, i) => r.categoryId === y[i].categoryId && sameStoredAmount(r.amount, y[i].amount, currency));
  }
  if (key === 'merchant' || key === 'note') return String(a).trim() === String(b).trim();
  return a === b;
}

/** Fields that are one decision: dropping or keeping one takes the other along. */
const TOGETHER: Partial<Record<SnapshotKey, SnapshotKey>> = { currency: 'amount', amount: 'currency' };

const DRAFT_FIELDS: Record<SnapshotKey, readonly (keyof TxDraft)[]> = {
  kind: ['kind'], merchant: ['merchant'], account: ['account'], currency: ['currency', 'currencyPicked'],
  amount: ['amount', 'converted', 'rateMissing'], otherAmount: ['otherAmount'],
  date: ['date'], time: ['time'], note: ['note'], status: ['status'],
  category: ['category', 'adoptedCategory'], splits: ['splits'], refundOf: ['refundOf'], reviewed: ['reviewed'],
};

function drop(draft: TxDraft, keys: readonly SnapshotKey[]): TxDraft {
  const next = { ...draft, base: { ...draft.base } };
  for (const key of keys) {
    for (const field of DRAFT_FIELDS[key]) delete next[field];
    delete next.base[key];
  }
  return next;
}

/** The draft without the edits that have nothing left to say: a field put back to
 *  what it was, whose live value has moved on since, follows the live one again. */
export function settle(draft: TxDraft, live: TxSnapshot): TxDraft {
  const mine = edited(draft, live);
  const currency = mine.currency ?? live.currency;
  const idle = (Object.keys(mine) as SnapshotKey[]).filter((k) => {
    const base = draft.base[k];
    return base !== undefined && same(k, mine[k]!, base, currency) && !same(k, base, live[k], currency);
  });
  return idle.length ? drop(draft, idle) : draft;
}

/** Edit some fields. Records what they said before, once. */
export function change(draft: TxDraft, live: TxSnapshot, edits: Partial<Omit<TxDraft, 'base'>>): TxDraft {
  const next: TxDraft = { ...draft, ...edits };
  const base = { ...draft.base };
  for (const key of Object.keys(edited(next, live)) as SnapshotKey[]) {
    if (!(key in base)) (base as Record<string, unknown>)[key] = live[key];
  }
  next.base = base;
  return next;
}

/** What the view shows: the edits over the live transaction. */
export interface Shown extends Omit<TxSnapshot, 'splits'> {
  amountText: string;
  otherAmountText: string;
  /** The split's rows, or null when it isn't split. */
  splits: SplitRow[] | null;
  tags: string[];
}

export function shown(draft: TxDraft, live: TxSnapshot, liveTags: readonly string[] = [], otherCurrency = ''): Shown {
  const mine = edited(draft, live);
  const values = { ...live, ...mine };
  const currency = values.currency;
  let splits: SplitRow[] | null = null;
  if (draft.splits) {
    splits = draft.splits.length ? draft.splits : null;
  } else if (live.splits) {
    // A new amount scales the split, by the rule the server will use.
    const rows = parseSplits(live.splits);
    const magnitudes = rows.map((r) => Math.abs(r.amount));
    const scaled = (currency === live.currency && same('amount', values.amount, live.amount, currency)) || !Number.isFinite(values.amount)
      ? magnitudes
      : scaleSplitLegs(magnitudes, Math.abs(values.amount), currency);
    splits = rows.map((r, i) => ({ key: `live-${i}`, categoryId: r.categoryId, amount: amountText(scaled[i], currency) }));
  }
  const removed = new Set(draft.removeTags);
  return {
    ...values,
    merchant: draft.merchant?.name ?? live.merchant,
    note: draft.note ?? live.note,
    amountText: draft.amount ?? amountText(live.amount, currency),
    otherAmountText: draft.otherAmount ?? (live.otherAmount === null ? '' : amountText(live.otherAmount, otherCurrency)),
    splits,
    tags: [...new Set([...liveTags.filter((id) => !removed.has(id)), ...draft.addTags, ...draft.newTags.map((t) => t.id)])],
  };
}

/** The fields whose edit differs from the live transaction. */
export function editedKeys(draft: TxDraft, live: TxSnapshot): SnapshotKey[] {
  const mine = edited(draft, live);
  const currency = mine.currency ?? live.currency;
  return (Object.keys(mine) as SnapshotKey[]).filter((k) => {
    // Two amounts in different currencies are never the same amount.
    if (k === 'amount' && mine.currency !== undefined && mine.currency !== live.currency) return true;
    return !same(k, mine[k]!, live[k], currency);
  });
}

/** Whether anything would be lost by dropping the draft. */
export function isDirty(draft: TxDraft, live: TxSnapshot, tx: { tags?: readonly string[]; attachmentIds?: readonly string[] }): boolean {
  const { addTagIds, removeTagIds, newTags } = tagChanges(draft, tx.tags ?? []);
  return editedKeys(draft, live).length > 0
    || addTagIds.length + removeTagIds.length + newTags.length > 0
    || draft.files.length > 0
    || draft.removeFiles.some((id) => tx.attachmentIds?.includes(id));
}

const tagChanges = (draft: TxDraft, live: readonly string[]) => ({
  addTagIds: draft.addTags.filter((id) => !live.includes(id)),
  removeTagIds: draft.removeTags.filter((id) => live.includes(id)),
  newTags: draft.newTags.filter((t) => !live.includes(t.id)),
});

/** The edited fields that were also changed elsewhere, to another value. */
export function conflicts(draft: TxDraft, live: TxSnapshot): SnapshotKey[] {
  const keys = editedKeys(draft, live).filter((k) => draft.base[k] !== undefined && !same(k, draft.base[k]!, live[k], live.currency));
  return keys.includes('amount') ? keys.filter((k) => k !== 'currency') : keys;
}

/** Settle a conflict: the person's value stays, or the other one does. */
export const keepMine = (draft: TxDraft, live: TxSnapshot, key: SnapshotKey): TxDraft => {
  const keys = [key, TOGETHER[key]].filter((k): k is SnapshotKey => k !== undefined && k in draft.base);
  return { ...draft, base: { ...draft.base, ...Object.fromEntries(keys.map((k) => [k, live[k]])) } };
};
export const takeTheirs = (draft: TxDraft, key: SnapshotKey): TxDraft =>
  drop(draft, [key, TOGETHER[key]].filter((k): k is SnapshotKey => k !== undefined));

/** Pick another account, in the account's currency when it is another one. A figure
 *  the form converted starts again from the booked one, so trying accounts out does
 *  not wear it down, and going back restores it. */
export function changeAccount(
  draft: TxDraft, live: TxSnapshot, accountId: string, currencyOf: (id: string) => string | undefined, rates: readonly ExchangeRate[],
): TxDraft {
  if (draft.currencyPicked) {
    const others = drop(draft, ['account']);
    return accountId === live.account ? others : change(others, live, { account: accountId });
  }
  const typed = draft.amount !== undefined && !draft.converted;
  const from = typed ? draft : drop(draft, ['amount', 'currency']);
  if (accountId === live.account && !typed) return change(drop(from, ['account']), live, {});
  const now = shown(from, live);
  const to = currencyOf(accountId);
  const next = change(from, live, { account: accountId });
  if (!to || to === now.currency) return next;
  const converted = convertOnAccountChange(now.amountText, now.currency, to, now.date || live.date, rates);
  return converted
    ? change(next, live, { ...converted, converted: !typed, rateMissing: undefined })
    : change(next, live, { amount: '', currency: to, converted: true, rateMissing: { from: now.currency, to } });
}

/** Say which currency the amount is in. The figure stays as it is: it was right, and
 *  only its currency was not. What the account is charged follows from the rate. */
export const changeCurrency = (draft: TxDraft, live: TxSnapshot, currency: string): TxDraft =>
  change(draft, live, {
    currency, currencyPicked: true, amount: shown(draft, live).amountText, converted: false, rateMissing: undefined,
  });

/** Change the type. A refund's link, and the category that came with it, belong to
 *  that type and go with it. */
export function changeKind(draft: TxDraft, live: TxSnapshot, kind: EditableKind): TxDraft {
  const next = drop(draft, ['kind', 'refundOf', ...(draft.adoptedCategory ? ['category' as const] : [])]);
  if (draft.amount === undefined) delete next.base.amount;
  if (kind === live.kind) return next;
  return change(next, live, kind !== 'refund' && live.refundOf ? { kind, refundOf: null } : { kind });
}

/** Say which purchase this refunds. It nets against that purchase's category. */
export const changeRefundOf = (draft: TxDraft, live: TxSnapshot, purchase: { id: string; category: string | null }): TxDraft =>
  change(draft, live, { refundOf: purchase.id, category: purchase.category, adoptedCategory: true });

// --- Saving -----------------------------------------------------------------

export type DraftProblem = 'amount' | 'otherAmount' | 'account' | 'date' | 'time' | 'splits' | 'refundOf';

/** What has to be put right before the draft can be saved. */
export function problems(draft: TxDraft, live: TxSnapshot): DraftProblem[] {
  const now = shown(draft, live);
  const keys = editedKeys(draft, live);
  const out: DraftProblem[] = [];
  // As it will be stored: half a yen is no amount.
  if (keys.includes('amount') && !(Math.abs(roundToMinorUnits(now.amount, now.currency)) > 0)) out.push('amount');
  if (keys.includes('otherAmount') && !(Math.abs(now.otherAmount ?? 0) > 0)) out.push('otherAmount');
  if (!now.account) out.push('account');
  if (!now.date) out.push('date');
  // A transfer between ledgers has no way to take its time off.
  if (live.kind === 'interledger' && live.time && !now.time) out.push('time');
  if (draft.splits?.length && !splitEditorState(draft.splits, Math.abs(now.amount), now.currency).canSave) out.push('splits');
  if (draft.kind === 'refund' && !now.refundOf) out.push('refundOf');
  return out;
}

const MONEY: readonly SnapshotKey[] = ['kind', 'account', 'amount', 'currency', 'otherAmount', 'splits'];

/** The save for this draft: only what changed, with the values it was changed
 *  from. null when nothing did. Receipts to add are not part of it. */
export function buildEdit(
  draft: TxDraft, live: TxSnapshot, tx: { entryId: string; tags?: readonly string[]; attachmentIds?: readonly string[] },
): TransactionEdit | null {
  const now = shown(draft, live);
  const keys = new Set(editedKeys(draft, live));
  const patch: NonNullable<TransactionEdit['patch']> = {};
  const transfer: NonNullable<TransactionEdit['transfer']> = {};
  const isTransfer = live.kind === 'transfer' || live.kind === 'interledger';

  const header = isTransfer ? transfer : patch;
  if (keys.has('date')) header.date = now.date;
  if (keys.has('time')) header.time = now.time || null;
  if (keys.has('note')) header.note = now.note.trim() || null;
  if (keys.has('status')) patch.status = now.status;

  if (isTransfer) {
    const outgoing = live.amount < 0;
    if (keys.has('amount')) transfer[outgoing ? 'fromAmount' : 'toAmount'] = Math.abs(now.amount);
    if (keys.has('otherAmount')) transfer[outgoing ? 'toAmount' : 'fromAmount'] = Math.abs(now.otherAmount ?? 0);
  } else {
    if (keys.has('kind')) patch.kind = draft.kind;
    if (keys.has('merchant') && now.merchant.trim()) patch.merchant = now.merchant.trim();
    if (keys.has('account')) patch.account = now.account;
    if (keys.has('amount')) patch.amount = roundToMinorUnits(now.amount, now.currency);
    if (keys.has('currency')) patch.currency = now.currency;
    if (keys.has('refundOf')) patch.refundedTransactionId = now.refundOf;
    // A split has its own categories. Taking it off leaves none, so the one that
    // is showing is said even when it is the one the split was filed under.
    const unsplit = !!live.splits && !now.splits;
    if (!now.splits && (keys.has('category') || (unsplit && now.category))) patch.category = now.category;
  }

  const tags = tagChanges(draft, tx.tags ?? []);
  const removeAttachmentIds = draft.removeFiles.filter((id) => tx.attachmentIds?.includes(id));
  const expect: Partial<TxSnapshot> = {};
  const rely = (k: SnapshotKey) => { (expect as Record<string, unknown>)[k] = live[k]; };
  for (const k of keys) rely(k);
  // The amounts, the account and the split only make sense together.
  if (MONEY.some((k) => keys.has(k))) MONEY.forEach(rely);
  if (keys.has('category')) rely('splits');

  const edit: TransactionEdit = {
    id: tx.entryId,
    ...(Object.keys(expect).length ? { expect } : {}),
    ...(Object.keys(patch).length ? { patch } : {}),
    ...(Object.keys(transfer).length ? { transfer } : {}),
    ...(patch.merchant && draft.merchant?.create ? { createMerchant: true } : {}),
    ...(patch.merchant && draft.merchant?.verifyId ? { verifyMerchantId: draft.merchant.verifyId } : {}),
    ...(keys.has('splits')
      ? { splits: (now.splits ?? []).map((r) => ({
          categoryId: r.categoryId, amount: Math.sign(now.amount) * parseFloat(r.amount), description: null,
        })) }
      : {}),
    ...(tags.newTags.length ? { newTags: tags.newTags } : {}),
    ...(tags.addTagIds.length ? { addTagIds: tags.addTagIds } : {}),
    ...(tags.removeTagIds.length ? { removeTagIds: tags.removeTagIds } : {}),
    ...(keys.has('reviewed') ? { reviewed: now.reviewed } : {}),
    ...(removeAttachmentIds.length ? { removeAttachmentIds } : {}),
  };
  return Object.keys(edit).length > 1 ? edit : null;
}
