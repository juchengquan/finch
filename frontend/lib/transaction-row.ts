// The words on a transaction row, wherever it is drawn: a bold first line that
// names the row, and a quiet second line of merchant, date and time. Pure, so
// the rules are tested without rendering; components/transaction-row.tsx draws
// them. Follows the native app's `TxRow` (ActivityTab.swift).

import type { Tx } from '@/shared/types/transactions';
import { kindOf, rowKindWord, timeLabel } from '@/shared/select';

/** The ways a row can print its figure (TransactionRow's `amountIn`). */
export type AmountIn = 'display' | 'typed' | 'account';

export interface RowWords {
  transfer: string;
  adjustment: string;
  uncategorized: string;
  /** "To Savings", on the leg the money left from. */
  to: (account: string) => string;
  /** "From Checking", on the leg it arrived at. */
  from: (account: string) => string;
}

export interface RowNames {
  /** The category's name, or null when the row has none. */
  category: string | null;
  /** The account at the other end of a transfer, when there is exactly one. */
  peer: string | null;
  /** The row's link label (lib/row-link.ts), e.g. "Transfer to Travel". */
  link: string | null;
}

export interface RowTitle {
  text: string;
  /** Where the text came from, so the second line does not say it again. */
  from: 'category' | 'link' | 'type' | 'merchant' | 'note' | 'none';
}

/**
 * What a row calls itself, best information first: category, then the type for
 * the kinds that have no category by nature (a transfer says which way it went,
 * an adjustment says it is one), then merchant, then note.
 */
export function rowTitle(tx: Tx, names: RowNames, words: RowWords): RowTitle {
  if (names.category) return { text: names.category, from: 'category' };
  const kind = kindOf(tx);
  if (kind === 'interledger' && names.link) return { text: names.link, from: 'link' };
  const type = rowKindWord(kind);
  if (type === 'transfer') {
    if (!names.peer) return { text: words.transfer, from: 'type' };
    return { text: tx.amount < 0 ? words.to(names.peer) : words.from(names.peer), from: 'type' };
  }
  if (type === 'adjustment') return { text: words.adjustment, from: 'type' };
  const merchant = tx.merchant.trim();
  if (merchant) return { text: merchant, from: 'merchant' };
  const note = tx.note?.trim();
  if (note) return { text: note, from: 'note' };
  return { text: words.uncategorized, from: 'none' };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The descriptions the engine itself writes on a row, worked out from the row's
 * kind and accounts: `postTransfer` and `postAdjustment` (backend/db/core/entries.ts)
 * store them in English whatever language the app is in, and the native app
 * stores the same ones. The row's title already says all of it, so they are left
 * out; anything else on the row is somebody's own words and stays.
 */
export function generatedTexts(tx: Tx, accounts: { own: string; peer: string | null }): string[] {
  const kind = kindOf(tx);
  if (kind === 'adjustment') return ['Balance adjustment', 'Reconciliation adjustment'];
  if (kind !== 'transfer') return [];
  if (!accounts.peer) return ['Transfer'];
  const [from, to] = tx.amount < 0 ? [accounts.own, accounts.peer] : [accounts.peer, accounts.own];
  return ['Transfer', `Transfer to ${to}`, `Transfer from ${from}`];
}

/** The second line in pieces, so the row can decide what gives way when it does
 *  not fit (RowDetails, components/ui/money-row.tsx). Empty when there is none. */
export interface RowParts {
  merchant: string;
  /** Date and time, or the time alone where a heading names the day. */
  when: string;
  note: string;
}

/** Merchant, date and time, and note, less what the row already says. */
export function rowParts(
  tx: Tx,
  title: RowTitle,
  opts: {
    /** The row's date, or null where a section heading names the day. */
    date: string | null;
    /** The names of the row's own account and of the transfer's other one. */
    accounts: { own: string; peer: string | null };
  },
): RowParts {
  const generated = generatedTexts(tx, opts.accounts);
  const merchant = tx.merchant.trim();
  const note = tx.note?.trim() ?? '';
  return {
    merchant: title.from === 'merchant' || same(merchant, title.text) || generated.includes(merchant) ? '' : merchant,
    when: [opts.date, timeLabel(tx.time)].filter(Boolean).join(' · '),
    // A note is dropped only when its exact words are on the row anyway.
    note: title.from === 'note' || same(note, title.text) || same(note, merchant) || generated.includes(note) ? '' : note,
  };
}

/**
 * The figure a row prints and its currency, or no currency for one in the
 * ledger's base, which the caller shows in the display currency:
 *   display – what the row counts for in every total
 *   typed   – what was entered, which is what a rule compares (shared/rules/engine.ts)
 *   account – what it moved its account by, which is what the balance adds up
 */
export function rowAmount(tx: Tx, amountIn: AmountIn, accountCurrency: string | undefined): { value: number; currency?: string } {
  if (amountIn === 'typed' && tx.nativeAmount != null && tx.currency) return { value: tx.nativeAmount, currency: tx.currency };
  if (amountIn === 'account' && accountCurrency) {
    if (tx.accountAmount != null) return { value: tx.accountAmount, currency: accountCurrency };
    // A row that hasn't been to the server yet: typed in the account's currency or not.
    if (tx.nativeAmount != null && tx.currency === accountCurrency) return { value: tx.nativeAmount, currency: accountCurrency };
  }
  return { value: tx.amount };
}

/**
 * A row's date: Today, Yesterday, `Dec 20`, or `Dec 20, 2025` outside the
 * current year. `today` is the user's local YYYY-MM-DD; until it is known the
 * full date is shown rather than guessed.
 */
export function rowDateLabel(
  date: string,
  today: string | null,
  locale: string,
  words: { today: string; yesterday: string },
): string {
  // Noon UTC on both, so a daylight-saving change can't move the difference.
  const at = (ymd: string) => Date.parse(`${ymd.slice(0, 10)}T12:00:00Z`);
  if (today) {
    const days = Math.round((at(today) - at(date)) / 86_400_000);
    if (days === 0) return words.today;
    if (days === 1) return words.yesterday;
  }
  return new Date(at(date)).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
    ...(today && today.slice(0, 4) === date.slice(0, 4) ? {} : { year: 'numeric' }),
  });
}

/** Transfer leg id → the account at the other end, for transfers of exactly two
 *  legs. Build it once per transaction list. */
export function transferPeers(txns: readonly Tx[]): Map<string, string> {
  const entries = new Map<string, Tx[]>();
  for (const t of txns) {
    if (kindOf(t) !== 'transfer') continue;
    const key = t.entryId ?? t.transferGroupId;
    if (!key) continue;
    const legs = entries.get(key);
    if (legs) legs.push(t);
    else entries.set(key, [t]);
  }
  const peers = new Map<string, string>();
  for (const legs of entries.values()) {
    if (legs.length !== 2) continue;
    peers.set(legs[0].id, legs[1].account);
    peers.set(legs[1].id, legs[0].account);
  }
  return peers;
}
