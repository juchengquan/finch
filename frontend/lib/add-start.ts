// What the Add form starts with when it isn't blank: a copy of a transaction, or one
// date of a scheduled item to post with changes. Pure, so what is taken over and what
// is left behind can be tested without a screen.

import { minorUnits } from '@/shared/currency';
import { roundToMinorUnits } from '@/shared/round';
import type { AccountRow } from '@/shared/types/accounts';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import type { Tx } from '@/shared/types/transactions';
import { amountText, type SplitRow } from '@/lib/transaction-edit';

export type AddType = 'expense' | 'income' | 'transfer';

/** What the form starts with, from where it was opened. None of it is a change by the
 *  person, so closing doesn't ask about it. */
export interface AddStart {
  /** A refund or an adjustment can only be copied: neither is a type to pick. */
  type?: AddType | 'refund' | 'adjustment';
  /** Of a transfer, the account it goes from. When it is archived or another ledger's,
   *  a blank form takes the first account instead; a copy asks for one. */
  accountId?: string;
  toAccountId?: string;
  categoryId?: string;
  /** Another ledger than the active one. */
  ledgerId?: string;
  /** Magnitudes, as a person would type them. */
  amount?: string;
  /** What a transfer brought to the other side, where that isn't the same figure. */
  received?: string;
  /** Another currency than the account's. */
  currency?: string;
  splits?: SplitRow[];
  merchant?: string;
  tagIds?: string[];
  note?: string;
  /** 'YYYY-MM-DDTHH:mm'; now when left out. */
  when?: string;
  /** The purchase a refund is of, by its row's id. */
  refundOf?: string;
  /** Of an adjustment, the balance to reach. */
  targetBalance?: string;
  /** It is a copy of this row. Only so that it isn't warned about as its own duplicate. */
  copyOf?: string;
  /** It posts this date of a scheduled item. */
  scheduled?: { templateId: string; name: string; date: string };
}

/** An amount in an account's currency, with its sign: "-120.50". */
export const balanceText = (amount: number, currency: string) =>
  roundToMinorUnits(amount, currency).toFixed(minorUnits(currency));

const nativeOf = (tx: Tx) => Math.abs(tx.nativeAmount ?? tx.amount);

/**
 * A transaction to add again: a new event, so dated now, with no note, receipts or
 * scheduled item. Mirrors the native Duplicate, except that it keeps a split and makes a
 * transfer between ledgers a transfer.
 *
 * null for what the form can't say: a purchase paid from several accounts (the native
 * app copies one payment of it), and half of a transfer whose other half is gone.
 */
export function duplicateStart(
  { tx, other, legs }: { tx: Tx; other?: Tx; legs: readonly Tx[] },
  accounts: readonly Pick<AccountRow, 'id' | 'currency' | 'balance' | 'isActive'>[],
): AddStart | null {
  const accountOf = (id: string) => accounts.find((a) => a.id === id);
  const currencyOf = (leg: Tx) => leg.currency ?? accountOf(leg.account)?.currency ?? '';
  const start: AddStart = { copyOf: tx.id, ledgerId: tx.ledgerId ?? 'personal' };

  if (tx.kind === 'transfer' || tx.kind === 'interledger') {
    if (!other) return null;
    const [from, to] = tx.amount < 0 ? [tx, other] : [other, tx];
    const twoFigures = tx.kind === 'interledger' || currencyOf(from) !== currencyOf(to);
    return {
      ...start,
      type: 'transfer',
      accountId: from.account,
      toAccountId: to.account,
      amount: amountText(nativeOf(from), currencyOf(from)),
      received: twoFigures ? amountText(nativeOf(to), currencyOf(to)) : undefined,
    };
  }
  if (legs.length > 1) return null;

  const account = accountOf(tx.account);
  if (tx.kind === 'adjustment') {
    // The same difference again, from where the balance is now.
    return account ? {
      ...start,
      type: 'adjustment',
      accountId: account.id,
      targetBalance: balanceText(account.balance + (tx.accountAmount ?? tx.nativeAmount ?? tx.amount), account.currency),
    } : null;
  }
  const currency = currencyOf(tx);
  return {
    ...start,
    type: tx.kind === 'refund' ? 'refund' : tx.kind === 'income' || (tx.kind === undefined && tx.amount > 0) ? 'income' : 'expense',
    accountId: tx.account,
    amount: amountText(nativeOf(tx), currency),
    // An account that can't be used any more has to be picked again, and then the
    // amount must not become as many of that one's currency.
    currency: account && account.isActive !== false && account.currency === currency ? undefined : currency,
    categoryId: tx.category ?? undefined,
    splits: tx.splits?.map((part, i) => ({ key: `copy-${i}`, categoryId: part.categoryId ?? '', amount: amountText(part.amount, currency) })),
    merchant: tx.merchant,
    tagIds: tx.tags,
    refundOf: tx.kind === 'refund' ? tx.refundedTransactionId : undefined,
  };
}

/** One date of a scheduled item, as Post would book it (`postScheduled`), to change
 *  before it is booked. No amount when the item has none. `now` is 'HH:mm'. */
export function scheduledStart(t: ScheduledTemplate, date: string, currency: string, now: string): AddStart {
  const transfer = t.type === 'transfer';
  const text = t.description || t.name;
  return {
    type: transfer ? 'transfer' : t.type === 'income' ? 'income' : 'expense',
    ledgerId: t.ledgerId ?? 'personal',
    accountId: transfer ? t.fromAccountId : t.accountId,
    toAccountId: transfer ? t.accountId : undefined,
    amount: t.amount == null ? undefined : amountText(t.amount, currency),
    categoryId: t.category ?? undefined,
    // A transfer has no merchant to carry it.
    merchant: transfer ? undefined : text,
    note: transfer ? text : undefined,
    when: `${date}T${t.startTime?.slice(0, 5) || now}`,
    scheduled: { templateId: t.id, name: t.name, date },
  };
}
