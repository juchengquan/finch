// The transaction view's draft: the money rules of #1014, what a save sends, and
// what happens when the transaction changes underneath it.

import { describe, expect, test } from 'bun:test';
import type { ExchangeRate } from '@/shared/types/exchangeRates';
import { rateToHubAt } from '@/shared/fx';
import type { Tx } from '@/shared/types/transactions';
import { makeTx } from './dom.fixtures';
import { txSnapshot } from '@/shared/transaction-snapshot';
import {
  EMPTY_DRAFT, buildEdit, change, changeAccount, changeCurrency, changeKind, changeRefundOf, cleanAmount, cleanBalance, conflicts,
  convertAmountAtDate, convertOnAccountChange, isDirty, keepMine, problems,
  settle, shown, takeTheirs, type TxDraft,
} from './transaction-edit';

const rates: ExchangeRate[] = [
  { date: '2026-05-10', currency: 'JPY', rate: 0.0064, source: 'ECB' },
  { date: '2026-05-10', currency: 'JPY', rate: 9.9999, source: 'derived' },
  { date: '2026-05-13', currency: 'JPY', rate: 0.0065, source: 'ECB' },
  { date: '2026-05-13', currency: 'EUR', rate: 1.0872, source: 'ECB' },
];
const CURRENCY: Record<string, string> = { chk: 'USD', sav: 'USD', eur: 'EUR', jpy: 'JPY', won: 'KRW' };
const currencyOf = (id: string) => CURRENCY[id];

/** A yen purchase on a dollar card, as it was typed. */
const yen: Partial<Tx> = { amount: -24.83, nativeAmount: -3820, currency: 'JPY', date: '2026-05-13' };

/** A transaction and the save a draft on it makes. */
function on(over: Partial<Tx> = {}, other?: Partial<Tx>) {
  const tx = makeTx({ date: '2026-05-13', ...over });
  const live = txSnapshot(tx, other && makeTx(other));
  const facts = { entryId: 'e1', tags: tx.tags, attachmentIds: ['a1', 'a2'] };
  return {
    live,
    save: (draft: TxDraft, now = live) => buildEdit(draft, now, facts),
    dirty: (draft: TxDraft) => isDirty(draft, live, facts),
    account: (draft: TxDraft, id: string) => changeAccount(draft, live, id, currencyOf, rates),
  };
}

describe('money rules (#1014)', () => {
  test('the amount starts in the transaction\'s own currency, with its digits', () => {
    const starts = (over: Partial<Tx>) => shown(EMPTY_DRAFT, on(over).live);
    // An old form labelled this $3820.
    expect(starts(yen)).toMatchObject({ amountText: '3820', currency: 'JPY' });
    expect(starts({ amount: -12.5, nativeAmount: -12.5 })).toMatchObject({ amountText: '12.50', currency: 'USD' });
    expect(starts({ amount: -1.234, nativeAmount: -1.234, currency: 'BHD' })).toMatchObject({ amountText: '1.234', currency: 'BHD' });
  });

  test('the rate looked up mirrors the server lookup: on-or-before, else on-or-after, derived skipped', () => {
    expect(rateToHubAt(rates, 'USD', '2026-05-13')).toBe(1);
    expect(rateToHubAt(rates, 'JPY', '2026-05-13')).toBe(0.0065);
    expect(rateToHubAt(rates, 'JPY', '2026-05-12')).toBe(0.0064);
    expect(rateToHubAt(rates, 'JPY', '2026-05-01')).toBe(0.0064);
    expect(rateToHubAt(rates, 'XYZ', '2026-05-13')).toBeNull();
  });

  test('convertAmountAtDate converts through the USD pivot at the date', () => {
    expect(convertAmountAtDate(3820, 'JPY', 'USD', '2026-05-13', rates)).toBe(24.83);
    expect(convertAmountAtDate(3820, 'JPY', 'EUR', '2026-05-13', rates)).toBe(22.84);
    expect(convertAmountAtDate(100, 'USD', 'JPY', '2026-05-13', rates)).toBe(15385);
    expect(convertAmountAtDate(50, 'USD', 'USD', '2026-05-13', rates)).toBe(50);
    expect(convertAmountAtDate(10, 'XYZ', 'USD', '2026-05-13', rates)).toBeNull();
  });

  test('convertOnAccountChange gives the figure in the new account\'s currency, or none without a rate', () => {
    expect(convertOnAccountChange('3820', 'JPY', 'EUR', '2026-05-13', rates)).toEqual({ amount: '22.84', currency: 'EUR' });
    expect(convertOnAccountChange('3820', 'JPY', 'JPY', '2026-05-13', rates)).toEqual({ amount: '3820', currency: 'JPY' });
    expect(convertOnAccountChange('1538.5', 'USD', 'JPY', '2026-05-13', rates)).toEqual({ amount: '236692', currency: 'JPY' });
    // Won has no rate in the table nor in the static fallback; pounds have one there.
    expect(convertOnAccountChange('3820', 'JPY', 'KRW', '2026-05-13', rates)).toBeNull();
    expect(convertAmountAtDate(100, 'USD', 'GBP', '2026-05-13', rates)).toBe(78.99);
  });

  test('another account converts the amount and sends it with its currency', () => {
    const t = on({ amount: -100, nativeAmount: -100 });
    const draft = t.account(EMPTY_DRAFT, 'eur');
    expect(shown(draft, t.live)).toMatchObject({ amountText: '91.98', currency: 'EUR' });
    expect(t.save(draft)!.patch).toEqual({ account: 'eur', amount: -91.98, currency: 'EUR' });
  });

  test('another account in the same currency sends the account alone', () => {
    const t = on();
    expect(t.save(t.account(EMPTY_DRAFT, 'sav'))!.patch).toEqual({ account: 'sav' });
  });

  test('an account in the currency that was typed keeps the typed number', () => {
    const t = on(yen);
    const draft = t.account(EMPTY_DRAFT, 'jpy');
    expect(shown(draft, t.live).amountText).toBe('3820');
    expect(t.save(draft)!.patch).toEqual({ account: 'jpy' });
  });

  test('trying accounts out does not wear the amount down, and going back restores it', () => {
    const t = on(yen);
    const direct = shown(t.account(EMPTY_DRAFT, 'eur'), t.live).amountText;
    const around = t.account(t.account(t.account(EMPTY_DRAFT, 'chk'), 'won'), 'eur');
    expect(shown(around, t.live).amountText).toBe(direct);
    const back = t.account(around, 'chk');
    expect(shown(back, t.live)).toMatchObject({ amountText: '3820', currency: 'JPY' });
    expect(t.dirty(back)).toBe(false);
  });

  test('a typed amount is converted, not replaced', () => {
    const t = on({ amount: -100, nativeAmount: -100 });
    const typed = change(EMPTY_DRAFT, t.live, { amount: '50' });
    expect(shown(t.account(typed, 'eur'), t.live)).toMatchObject({ amountText: '45.99', currency: 'EUR' });
  });

  test('without a rate the amount is asked for, never made up', () => {
    const t = on();
    const draft = t.account(EMPTY_DRAFT, 'won');
    expect(draft.rateMissing).toEqual({ from: 'USD', to: 'KRW' });
    expect(shown(draft, t.live)).toMatchObject({ amountText: '', currency: 'KRW' });
    expect(problems(draft, t.live)).toEqual(['amount']);
    const typed = change(draft, t.live, { amount: '80000', converted: false, rateMissing: undefined });
    expect(problems(typed, t.live)).toEqual([]);
    expect(t.save(typed)!.patch).toEqual({ account: 'won', amount: -80000, currency: 'KRW' });
  });

  test('an adjustment keeps its sign and never sends a category', () => {
    const t = on({ kind: 'adjustment', category: null, amount: 12, nativeAmount: 12 });
    expect(t.save(change(EMPTY_DRAFT, t.live, { amount: '15' }))!.patch).toEqual({ amount: 15 });
  });

  test('what an amount field takes', () => {
    expect(cleanAmount('1,234.50 USD')).toBe('1234.50');
    expect(cleanAmount('1.2.3')).toBe('1.23');
    expect(['-', ' -1,234.5', '12-3', '--5'].map(cleanBalance)).toEqual(['-', '-1234.5', '123', '-5']);
  });
});

describe('another currency', () => {
  test('the figure stays and only its currency changes; back again there is nothing to save', () => {
    const t = on({ amount: -30, nativeAmount: -30 });
    const euro = changeCurrency(EMPTY_DRAFT, t.live, 'EUR');
    expect(shown(euro, t.live)).toMatchObject({ amountText: '30.00', currency: 'EUR' });
    expect(t.save(euro)?.patch).toEqual({ amount: -30, currency: 'EUR' });
    expect(t.dirty(changeCurrency(euro, t.live, 'USD'))).toBe(false);
  });

  test('a currency a person picked stays when the account changes; one that wasn’t picked follows it', () => {
    const t = on({ amount: -30, nativeAmount: -30 });
    const picked = changeCurrency(EMPTY_DRAFT, t.live, 'JPY');
    expect(shown(t.account(picked, 'eur'), t.live)).toMatchObject({ account: 'eur', currency: 'JPY', amountText: '30.00' });
    expect(t.save(t.account(picked, 'eur'))?.patch).toMatchObject({ account: 'eur', currency: 'JPY', amount: -30 });
    expect(shown(t.account(EMPTY_DRAFT, 'eur'), t.live).currency).toBe('EUR');
  });

  test('what would be stored as nothing is no amount: half a cent, or less than half a yen', () => {
    const t = on({ amount: -30, nativeAmount: -30 });
    const typed = (amount: string, currency: string) => problems(changeCurrency(change(EMPTY_DRAFT, t.live, { amount }), t.live, currency), t.live);
    expect(typed('0.4', 'JPY')).toContain('amount');
    expect(typed('0.5', 'JPY')).not.toContain('amount');
    expect(typed('0.004', 'EUR')).toContain('amount');
    expect(typed('0.01', 'EUR')).not.toContain('amount');
  });
});

describe('only what changed is sent', () => {
  test('nothing changed is no save, also after typing the same again', () => {
    const t = on();
    expect(t.save(EMPTY_DRAFT)).toBeNull();
    const same = change(EMPTY_DRAFT, t.live, { amount: '58.2', note: ' ', category: 'food', status: 'confirmed', merchant: { name: 'Target' } });
    expect(t.save(same)).toBeNull();
    expect(t.dirty(same)).toBe(false);
  });

  test('an amount stored finer than its currency shows is not a change', () => {
    // A yen figure from before amounts were rounded to whole yen.
    const t = on({ amount: -6.5, nativeAmount: -1000.49, currency: 'JPY' });
    expect(t.save(change(EMPTY_DRAFT, t.live, { amount: shown(EMPTY_DRAFT, t.live).amountText }))).toBeNull();
  });

  test('each field goes alone, with the value it was changed from', () => {
    const t = on({ note: 'Milk' });
    expect(t.save(change(EMPTY_DRAFT, t.live, { note: '' }))).toEqual({ id: 'e1', expect: { note: 'Milk' }, patch: { note: null } });
    expect(t.save(change(EMPTY_DRAFT, t.live, { time: '' }))).toEqual({ id: 'e1', expect: { time: '12:00' }, patch: { time: null } });
    expect(t.save(change(EMPTY_DRAFT, t.live, { status: 'pending' }))).toEqual({ id: 'e1', expect: { status: 'confirmed' }, patch: { status: 'pending' } });
    expect(t.save(change(EMPTY_DRAFT, t.live, { reviewed: true }))).toEqual({ id: 'e1', expect: { reviewed: false }, reviewed: true });
    expect(t.save(change(EMPTY_DRAFT, t.live, { category: null }))).toEqual({ id: 'e1', expect: { category: 'food', splits: '' }, patch: { category: null } });
  });

  test('an amount on a foreign purchase goes without its currency, which did not change', () => {
    const t = on(yen);
    expect(t.save(change(EMPTY_DRAFT, t.live, { amount: '4000' }))!.patch).toEqual({ amount: -4000 });
  });

  test('an amount relies on the account, the type and the split it was typed beside', () => {
    const t = on();
    expect(t.save(change(EMPTY_DRAFT, t.live, { amount: '60' }))!.expect)
      .toEqual({ kind: 'expense', account: 'chk', amount: -58.2, currency: 'USD', otherAmount: null, splits: '' });
  });

  test('a new merchant is added and a picked one verified, only with the merchant itself', () => {
    const t = on();
    expect(t.save(change(EMPTY_DRAFT, t.live, { merchant: { name: 'Kiosk', create: true } })))
      .toMatchObject({ patch: { merchant: 'Kiosk' }, createMerchant: true });
    expect(t.save(change(EMPTY_DRAFT, t.live, { merchant: { name: 'Kiosk', verifyId: 'cp1' } })))
      .toMatchObject({ patch: { merchant: 'Kiosk' }, verifyMerchantId: 'cp1' });
  });

  test('tags and receipts already as asked are not sent again', () => {
    const t = on({ tags: ['x', 'y'] });
    const draft = { ...EMPTY_DRAFT, addTags: ['x', 'z'], removeTags: ['y', 'gone'], newTags: [{ id: 'n', name: 'New' }], removeFiles: ['a1', 'gone'] };
    expect(t.save(draft)).toEqual({ id: 'e1', addTagIds: ['z'], removeTagIds: ['y'], newTags: [{ id: 'n', name: 'New' }], removeAttachmentIds: ['a1'] });
    // The same draft after that save went through and its answer was lost.
    expect(buildEdit(draft, t.live, { entryId: 'e1', tags: ['x', 'z', 'n'], attachmentIds: ['a2'] })).toBeNull();
  });

  test('receipts to add are unsaved work, but not part of the save', () => {
    const t = on();
    const draft = { ...EMPTY_DRAFT, files: [new File(['a'], 'a.jpg')] };
    expect(t.dirty(draft)).toBe(true);
    expect(t.save(draft)).toBeNull();
  });
});

describe('transfers', () => {
  const leg = { kind: 'transfer' as const, category: null, currency: 'USD', amount: -110, nativeAmount: -110 };
  const other = { ...leg, amount: 110, nativeAmount: 100, currency: 'EUR' };

  test('only the side that was changed is sent', () => {
    const t = on(leg, other);
    expect(t.save(change(EMPTY_DRAFT, t.live, { otherAmount: '105', note: 'x' }))).toMatchObject({ transfer: { toAmount: 105, note: 'x' } });
    expect(t.save(change(EMPTY_DRAFT, t.live, { amount: '120', status: 'pending' }))).toMatchObject({ transfer: { fromAmount: 120 }, patch: { status: 'pending' } });
  });

  test('opened from the side that received, the amounts still go the right way', () => {
    const t = on({ ...other, kind: 'interledger' }, { ...leg, kind: 'interledger' });
    expect(t.save(change(EMPTY_DRAFT, t.live, { amount: '101' }))!.transfer).toEqual({ toAmount: 101 });
    expect(t.save(change(EMPTY_DRAFT, t.live, { otherAmount: '111' }))!.transfer).toEqual({ fromAmount: 111 });
  });

  test('between ledgers the time can be changed but not taken off', () => {
    const t = on({ ...leg, kind: 'interledger' }, { ...other, kind: 'interledger' });
    expect(problems(change(EMPTY_DRAFT, t.live, { time: '' }), t.live)).toEqual(['time']);
  });
});

describe('split', () => {
  const splits = [
    { id: 's1', categoryId: 'food', amount: -60, amountBase: -60, description: null },
    { id: 's2', categoryId: 'veg', amount: -40, amountBase: -40, description: null },
  ];
  const whole = { amount: -100, nativeAmount: -100, splits };

  test('a new amount shows the split as the server will scale it, and sends only the amount', () => {
    const t = on(whole);
    const draft = change(EMPTY_DRAFT, t.live, { amount: '50' });
    expect(shown(draft, t.live).splits!.map((r) => r.amount)).toEqual(['30.00', '20.00']);
    expect(t.save(draft)!.splits).toBeUndefined();
  });

  test('changed parts are sent with the type\'s sign, and have to add up', () => {
    const t = on(whole);
    const rows = shown(EMPTY_DRAFT, t.live).splits!;
    const off = change(EMPTY_DRAFT, t.live, { splits: [{ ...rows[0], amount: '70' }, rows[1]] });
    expect(problems(off, t.live)).toEqual(['splits']);
    const right = change(off, t.live, { splits: [{ ...rows[0], amount: '70' }, { ...rows[1], amount: '30' }] });
    expect(problems(right, t.live)).toEqual([]);
    expect(t.save(right)).toMatchObject({ splits: [{ categoryId: 'food', amount: -70 }, { categoryId: 'veg', amount: -30 }] });
    expect(t.save(right)!.patch).toBeUndefined();
  });

  test('parts put back to what they were are no change', () => {
    const t = on(whole);
    expect(t.dirty(change(EMPTY_DRAFT, t.live, { splits: shown(EMPTY_DRAFT, t.live).splits! }))).toBe(false);
  });

  test('taking the split off names the category that is left', () => {
    const t = on(whole);
    expect(t.save(change(EMPTY_DRAFT, t.live, { splits: [], category: 'food' }))).toMatchObject({ splits: [], patch: { category: 'food' } });
  });

  test('a split sends no category of its own', () => {
    const t = on();
    const draft = change(EMPTY_DRAFT, t.live, {
      category: 'veg', splits: [{ key: 'a', categoryId: 'food', amount: '58' }, { key: 'b', categoryId: 'veg', amount: '0.2' }],
    });
    expect(t.save(draft)!.patch).toBeUndefined();
  });
});

describe('type', () => {
  test('spending becomes income with the sign turned, and back is no change', () => {
    const t = on();
    const draft = changeKind(EMPTY_DRAFT, t.live, 'income');
    expect(t.save(draft)!.patch).toEqual({ kind: 'income', amount: 58.2 });
    expect(t.dirty(changeKind(draft, t.live, 'expense'))).toBe(false);
  });

  test('a refund needs its purchase and takes that purchase\'s category', () => {
    const t = on({ kind: 'income', amount: 20, nativeAmount: 20, category: 'pay' });
    const draft = changeKind(EMPTY_DRAFT, t.live, 'refund');
    expect(problems(draft, t.live)).toEqual(['refundOf']);
    const linked = changeRefundOf(draft, t.live, { id: 'p9', category: 'food' });
    expect(problems(linked, t.live)).toEqual([]);
    expect(t.save(linked)!.patch).toEqual({ kind: 'refund', refundedTransactionId: 'p9', category: 'food' });
    // The link and the category belong to that type.
    expect(t.dirty(changeKind(linked, t.live, 'income'))).toBe(false);
  });

  test('a refund that becomes income lets go of its purchase', () => {
    const t = on({ kind: 'refund', amount: 20, nativeAmount: 20, refundedTransactionId: 'p9' });
    expect(t.save(changeKind(EMPTY_DRAFT, t.live, 'income'))!.patch).toEqual({ kind: 'income', refundedTransactionId: null });
  });

  test('a refund whose purchase is gone can still be edited', () => {
    const t = on({ kind: 'refund', amount: 20, nativeAmount: 20 });
    expect(problems(change(EMPTY_DRAFT, t.live, { note: 'x' }), t.live)).toEqual([]);
  });
});

describe('changed elsewhere while it is open', () => {
  const t = on({ note: 'Milk' });
  const draft = change(EMPTY_DRAFT, t.live, { amount: '60', note: 'Bread' });

  test('a field that was not touched follows, and is never sent back', () => {
    const now = { ...t.live, category: 'veg', date: '2026-05-14' };
    expect(shown(draft, now)).toMatchObject({ category: 'veg', date: '2026-05-14', amountText: '60', note: 'Bread' });
    expect(conflicts(draft, now)).toEqual([]);
    expect(t.save(draft, now)!.patch).toEqual({ amount: -60, note: 'Bread' });
  });

  test('a field changed on both sides is a conflict until the person picks', () => {
    const now = { ...t.live, amount: -99, note: 'Eggs' };
    expect(conflicts(draft, now)).toEqual(['amount', 'note']);
    const kept = keepMine(takeTheirs(draft, 'note'), now, 'amount');
    expect(conflicts(kept, now)).toEqual([]);
    expect(shown(kept, now)).toMatchObject({ amountText: '60', note: 'Eggs' });
    expect(t.save(kept, now)).toMatchObject({ patch: { amount: -60 }, expect: { amount: -99 } });
  });

  test('the same change on both sides is no conflict, and nothing is left to save', () => {
    const now = { ...t.live, amount: -60, note: 'Bread' };
    expect(conflicts(draft, now)).toEqual([]);
    expect(t.save(draft, now)).toBeNull();
  });

  test('a field put back to what it was follows the new value again', () => {
    const back = change(draft, t.live, { note: 'Milk' });
    const now = { ...t.live, note: 'Eggs' };
    expect(shown(settle(back, now), now).note).toBe('Eggs');
    expect(conflicts(settle(back, now), now)).toEqual([]);
  });

  test('another currency elsewhere is one conflict, about the amount', () => {
    expect(conflicts(draft, { ...t.live, amount: -9000, currency: 'JPY' })).toEqual(['amount']);
  });
});
