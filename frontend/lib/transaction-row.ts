// The words on a transaction row, wherever it is drawn: a bold first line that
// names the row, and a quiet second line of merchant, date and time. Pure, so
// the rules are tested without rendering; components/transaction-row.tsx draws
// them. Follows the native app's `TxRow` (ActivityTab.swift).

import type { Tx } from '@/lib/store';
import { kindOf, rowKindWord, timeLabel } from '@/lib/select';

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

/** Merchant · date · time, then the note, with nothing the title already says. */
export function rowSubtitle(
  tx: Tx,
  title: RowTitle,
  opts: {
    /** The row's date, or null where a section heading names the day. */
    date: string | null;
    /** The localised "Transfer": a transfer's default description, not news. */
    transferWord: string;
  },
): string {
  const merchant = tx.merchant.trim();
  // A transfer is usually described as "Transfer" or "Transfer to Savings",
  // under a title that already says "To Savings".
  const says = (text: string) =>
    same(text, title.text)
    || (title.from === 'type' && (same(text, 'transfer') || same(text, opts.transferWord)
      || text.toLowerCase().endsWith(` ${title.text.toLowerCase()}`)));
  const note = tx.note?.trim() ?? '';
  return [
    title.from === 'merchant' || says(merchant) ? '' : merchant,
    opts.date,
    timeLabel(tx.time),
    title.from === 'note' || same(note, merchant) || says(note) ? '' : note,
  ].filter(Boolean).join(' · ');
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
