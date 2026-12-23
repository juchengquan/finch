// What the Pending page's rows send when they are confirmed: a purchase under the
// merchant it shows, a transfer as it is, and never twice.

import { test, expect, beforeEach, afterEach, setSystemTime } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { makeTx, setupDom } from './dom.fixtures';
import type { Tx } from '@/shared/types/transactions';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());

const act = React.act as (cb: () => void) => Promise<void>;
const words = en.pendingRow;

const shop = (id: string, name: string, verified = true) => ({ id, name, verified });
const pending = (over: Partial<Tx> = {}) => makeTx({ pending: true, ...over });

async function draw(transactions: Tx[], over: Record<string, unknown> = {}) {
  dom.setStore({ transactions, ...over });
  const { default: PendingPage } = await import('@/app/(main)/pending/page');
  return dom.render(<PendingPage />);
}
const rows = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>('[data-slot="money-row"]')];
const named = (el: ParentNode, label: string) => {
  const found = el.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`no "${label}": ${[...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent).join(' | ')}`);
  return found;
};
const withText = (el: ParentNode, text: string) => [...el.querySelectorAll<HTMLElement>('button, [role="option"]')].find((b) => b.textContent?.includes(text))!;
/** The n-th click of a double (or triple) press. */
const pressAgain = (el: Element, detail: number) => act(() => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
});

const button = (el: ParentNode, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === text)!;
const question = () => document.querySelector('[role$="dialog"]')!;
/** Press ✕ and answer the question. */
async function voidIt(el: ParentNode, name: string) {
  await pressAgain(named(el, `Void ${name}`), 1);
  await dom.flush();
  await pressAgain(button(question(), words.void), 1);
  await dom.flush();
}

const starbucks = [shop('cp-1', 'Starbucks Suntec'), shop('cp-2', 'Starbucks MB'), shop('cp-3', 'Starbucks ION'), shop('cp-4', 'Starbucks Jewel')];

test('several merchants fit: the one that is pressed is used, not the first', async () => {
  const el = await draw([pending({ merchant: 'STARBUCKS' })], { counterparties: starbucks.slice(0, 2) });
  const second = withText(el, 'Starbucks MB');
  expect(second.getAttribute('aria-pressed')).toBe('false');
  await dom.click(second);
  expect(second.getAttribute('aria-pressed')).toBe('true');
  await dom.click(named(el, `${words.confirm.default}: STARBUCKS`));
  expect(dom.calls).toEqual([{ action: 'confirmPendingWithMerchant', args: { id: 't1', counterpartyId: 'cp-2', newCounterpartyName: null } }] as never);
});

test('no merchant fits: it is created under the name typed, and not without one', async () => {
  const el = await draw([pending({ merchant: 'BLUE BOTTLE COFFEE #42' })]);
  const input = el.querySelector<HTMLInputElement>(`input[aria-label="${words.saveAsAria}"]`)!;
  await dom.type(input, ' ');
  expect(el.querySelector<HTMLButtonElement>('[data-pending-action="confirm"]')!.disabled).toBe(true);
  await dom.type(input, 'My Corner Shop');
  await dom.click(named(el, `${words.confirm.create}: BLUE BOTTLE COFFEE #42`));
  expect(dom.calls).toEqual([{ action: 'confirmPendingWithMerchant', args: { id: 't1', counterpartyId: null, newCounterpartyName: 'My Corner Shop' } }] as never);
});

test('Other…: any merchant can be chosen, and the suggestion comes back', async () => {
  const el = await draw([pending({ merchant: 'STARBUCKS' })], { counterparties: starbucks });
  expect(el.textContent).not.toContain('Starbucks Jewel');
  await dom.click(withText(el, words.other));
  await dom.click(withText(document.body, 'Starbucks Jewel'));
  expect(el.textContent).toContain('Starbucks Jewel');
  await dom.click(named(el, words.clearOverride));
  expect(el.textContent).not.toContain('Starbucks Jewel');
  expect(withText(el, 'Starbucks Suntec').getAttribute('aria-pressed')).toBe('true');
});

test('“Confirm & verify” does both', async () => {
  const el = await draw([pending({ merchant: 'Costco' })], { counterparties: [shop('cp-9', 'Costco', false)] });
  expect(el.textContent).toContain(words.unverified);
  await dom.click(named(el, `${words.confirm.verify}: Costco`));
  expect(dom.calls.map((c) => c.action)).toEqual(['confirmPendingWithMerchant', 'verifyCounterparty']);
});

const LEDGERS = ['personal', 'family'].map((id) => ({ id, name: id === 'family' ? 'Family' : 'Personal', base: 'USD', isDefault: id === 'personal' ? 1 : 0, color: null, tagline: null, accounts: 1, txns: 1 }));
/** 100 sent from Checking to the Family ledger's DBS. */
const halves = (over: Partial<Tx> = {}) => {
  const half = { kind: 'interledger', category: null, interledgerLinkId: 'link', pending: true } as const;
  return [
    makeTx({ ...half, id: 'ours', merchant: 'Family · DBS', amount: -100 }),
    makeTx({ ...half, id: 'theirs', merchant: 'Personal · Checking', amount: 134.1, account: 'dbs', ledgerId: 'family', ...over }),
  ];
};

test('a transfer between ledgers is confirmed as it is: no merchant matched, renamed or created', async () => {
  // The matcher would take it for this one.
  const el = await draw(halves(), { ledgers: LEDGERS, counterparties: [shop('cp-f', 'Family ·')] });
  expect(rows(el)).toHaveLength(1);
  expect(el.textContent).not.toContain(words.merchantLabel);
  expect(el.querySelector('input')).toBeNull();
  await dom.click(named(el, `${words.confirm.default}: Family · DBS`));
  expect(dom.calls).toEqual([{ action: 'confirmTransaction', args: { id: 'ours' } }] as never);
});

test('its row says the other ledger changes too, while that half is still pending', async () => {
  const note = 'Confirming or voiding this does the same in Family.';
  expect((await draw(halves(), { ledgers: LEDGERS })).textContent).toContain(note);
  expect((await draw(halves({ pending: false }), { ledgers: LEDGERS })).textContent).not.toContain('Confirming or voiding');
});

test('a transfer is one row for both accounts, confirmed once', async () => {
  const leg = { kind: 'transfer', category: null, entryId: 'e-tr', merchant: 'Transfer', pending: true } as const;
  const el = await draw([makeTx({ ...leg, id: 'in', account: 'sav', amount: 50 }), makeTx({ ...leg, id: 'out', amount: -50 })]);
  expect(rows(el)).toHaveLength(1);
  expect(el.querySelector('[data-slot="row-title"]')!.textContent).toBe('Checking → Savings');
  await dom.click(named(el, `${words.confirm.default}: Checking → Savings`));
  expect(dom.calls).toEqual([{ action: 'confirmTransaction', args: { id: 'out' } }] as never);
  expect(rows(el)).toHaveLength(0);
});

test('a purchase paid from two accounts is one row with both, confirmed once', async () => {
  const leg = { entryId: 'e-c', merchant: 'Costco', pending: true, accountLegCount: 2 };
  const el = await draw([makeTx({ ...leg, id: 'a', amount: -60 }), makeTx({ ...leg, id: 'b', amount: -26.4, account: 'sav' })], { counterparties: [shop('cp', 'Costco')] });
  expect(rows(el)).toHaveLength(1);
  expect(rows(el)[0].textContent).toContain('$86.40');
  expect(rows(el)[0].querySelector('[data-part="account"]')!.textContent).toContain('Checking, Savings');
  await dom.click(named(el, `${words.confirm.default}: Costco`));
  expect(dom.calls).toHaveLength(1);
});

test('an iOS purchase with an entry per card confirms every entry, and creates its new merchant once', async () => {
  const card = { groupId: 'g', merchant: 'IKEA', pending: true };
  const cards = [makeTx({ ...card, id: 'a' }), makeTx({ ...card, id: 'b', account: 'sav' })];
  dom.answer({ transactions: [{ ...cards[0], pending: false }, cards[1]], counterparties: [shop('cp-new', 'Ikea', false)] });
  const el = await draw(cards);
  expect(rows(el)).toHaveLength(1);
  await dom.click(named(el, `${words.confirm.create}: IKEA`));
  expect(dom.calls).toEqual([
    { action: 'confirmPendingWithMerchant', args: { id: 'a', counterpartyId: null, newCounterpartyName: 'Ikea' } },
    { action: 'confirmPendingWithMerchant', args: { id: 'b', counterpartyId: 'cp-new', newCounterpartyName: null } },
  ] as never);
});

test('a double press confirms one row; the one that moved up is left alone', async () => {
  const transfers = ['one', 'two', 'three'].map((id) => makeTx({ id, merchant: id, kind: 'interledger', category: null, pending: true }));
  const el = await draw(transfers);
  const first = () => el.querySelector<HTMLButtonElement>('[data-pending-action="confirm"]')!;
  await pressAgain(first(), 1);
  expect(first().getAttribute('aria-label')).toContain('two');
  await pressAgain(first(), 2);
  await pressAgain(first(), 0); // Enter, on the button that got the focus
  await pressAgain(el.querySelector('[data-slot="money-row"] button')!, 3);
  expect(document.querySelector('[role$="dialog"]')).toBeNull();
  await dom.click(document.body);
  expect(dom.calls).toEqual([{ action: 'confirmTransaction', args: { id: 'one' } }] as never);
  // A click of its own, on another row, is always meant.
  await pressAgain(first(), 1);
  await dom.click(document.body);
  expect(dom.calls).toHaveLength(2);
});

test('a row can be opened, to read a note there is no room for; voiding removes it', async () => {
  const el = await draw([pending({ note: 'a very long note' })]);
  // MoneyRow is a button only when it opens something.
  expect(rows(el)[0].querySelector(':scope > button')!.textContent).toContain('a very long note');
  await dom.click(named(el, 'Void Target'));
  // It asks first, and the second half of a double press is not an answer.
  await pressAgain(button(question(), words.void), 2);
  expect(dom.calls).toEqual([]);
  expect(question().textContent).toContain('Void Target?');
  await pressAgain(button(question(), en.common.cancel), 1);
  await dom.flush();
  expect(rows(el)).toHaveLength(1);
  await voidIt(el, 'Target');
  expect(dom.calls.map((c) => c.action)).toEqual(['deleteTransactionSkippingOccurrence']);
  expect(rows(el)).toHaveLength(0);
});

test('voiding half of a transfer between ledgers says the other half goes too', async () => {
  const el = await draw(halves(), { ledgers: LEDGERS });
  await dom.click(named(el, 'Void Family · DBS'));
  expect(question().textContent).toContain('Its other half in Family is deleted too.');
});

const ids = (over: Partial<Tx>, ...names: string[]) => names.map((id) => makeTx({ id, merchant: id, kind: 'interledger', category: null, pending: true, ...over }));
const focused = () => document.activeElement?.getAttribute('aria-label');

test('the focus stays on the same kind of button and in the section, so Enter never does something else', async () => {
  const el = await draw([...ids({}, 'one', 'two', 'three'), ...ids({ date: '2027-01-01' }, 'later')]);
  named(el, 'Void two').focus();
  await voidIt(el, 'two');
  expect(focused()).toBe('Void three');
  named(el, 'Confirm: three').focus();
  await pressAgain(named(el, 'Confirm: three'), 1);
  await dom.flush();
  expect(focused()).toBe('Confirm: one');
  await pressAgain(named(el, 'Confirm: one'), 1);
  await dom.flush();
  // Nothing left to confirm there: not on to Upcoming, but to the page itself.
  expect(rows(el)).toHaveLength(1);
  expect(document.activeElement!.tagName).toBe('DIV');
  expect(document.activeElement!.hasAttribute('data-pending-home')).toBe(true);
});

test('holding Enter down does not go on to the next row', async () => {
  const el = await draw(ids({}, 'one', 'two'));
  for (const label of ['Confirm: one', 'Void one']) {
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    await act(() => { named(el, label).dispatchEvent(held); });
    expect(held.defaultPrevented).toBe(true);
  }
});

/** A server that answers when told to. */
function slowServer() {
  const waiting: ((answer: object) => void)[] = [];
  dom.serve((_, init) => (init?.body
    ? new Promise((resolve) => { waiting.push((answer) => resolve(new Response(JSON.stringify(answer), { status: 200 }))); })
    : undefined));
  return async (answer: object = {}) => { waiting.shift()!(answer); await dom.flush(); };
}

test('an iOS purchase is off the page until every entry is answered, never shown by halves', async () => {
  const card = { groupId: 'g', merchant: 'IKEA', pending: true };
  const cards = [makeTx({ ...card, id: 'a', amount: -70 }), makeTx({ ...card, id: 'b', account: 'sav', amount: -50 })];
  const el = await draw([...cards, ...ids({ date: '2026-12-01' }, 'other')]);
  const answer = slowServer();
  await dom.click(named(el, `${words.confirm.create}: IKEA`));
  expect(rows(el)).toHaveLength(1);
  expect(button(el, 'Confirm due (1)').disabled).toBe(true);
  const half = [{ ...cards[0], pending: false }, cards[1], ...ids({ date: '2026-12-01' }, 'other')];
  await answer({ transactions: half, counterparties: [shop('cp-new', 'Ikea', false)] });
  expect(rows(el)).toHaveLength(1);
  expect(el.textContent).not.toContain('IKEA');
  await answer({ transactions: half.map((t) => (t.id === 'b' ? { ...t, pending: false } : t)) });
  expect(button(el, 'Confirm due (1)').disabled).toBe(false);
  expect(dom.calls.filter((c) => c.args!.newCounterpartyName)).toHaveLength(1);
});

test('voiding says so only once the server has done it', async () => {
  const { toast } = await import('sonner');
  const said = () => JSON.stringify(toast.getHistory()).includes('Voided gone');
  const el = await draw(ids({}, 'gone'));
  const answer = slowServer();
  await voidIt(el, 'gone');
  expect(said()).toBe(false);
  await answer();
  expect(said()).toBe(true);
});

test('“Confirm due” files each row under the merchant chosen in it, and counts them all', async () => {
  const { toast } = await import('sonner');
  const el = await draw([
    pending({ id: 'typed', merchant: 'QWXZ BAKERY' }), pending({ id: 'same', merchant: 'QWXZ BAKERY' }),
    pending({ id: 'picked', merchant: 'STARBUCKS' }), pending({ id: 'plain', merchant: 'Shell' }),
    pending({ id: 'later', merchant: 'Rent', date: '2027-01-01' }),
  ], { counterparties: starbucks });
  dom.answer({ counterparties: [...starbucks, shop('cp-b', 'My Bakery', false)] });
  const [first, second, , later] = el.querySelectorAll('input');
  await dom.type(first, 'My Bakery');
  await dom.type(second, 'my bakery');
  await dom.type(later, 'Landlord');
  await dom.click(withText(el, 'Starbucks MB'));
  await dom.click(button(el, 'Confirm due (4)'));
  await dom.flush();
  expect(dom.calls).toEqual([
    { action: 'confirmPendingWithMerchant', args: { id: 'typed', counterpartyId: null, newCounterpartyName: 'My Bakery' } },
    { action: 'confirmPendingWithMerchant', args: { id: 'same', counterpartyId: 'cp-b', newCounterpartyName: null } },
    { action: 'confirmPendingWithMerchant', args: { id: 'picked', counterpartyId: 'cp-2', newCounterpartyName: null } },
    { action: 'confirmAllPending', args: { ledgerId: 'personal', dueAsOf: '2026-12-22' } },
  ] as never);
  expect(JSON.stringify(toast.getHistory())).toContain('4 items confirmed');
});

test('a refusal says nothing was confirmed or voided', async () => {
  dom.refuse('error.notFound.transaction');
  const { toast } = await import('sonner');
  const el = await draw(ids({}, 'refused', 'kept'));
  await pressAgain(named(el, 'Confirm: refused'), 1);
  await dom.flush();
  await voidIt(el, 'kept');
  expect(dom.calls).toHaveLength(2);
  expect(JSON.stringify(toast.getHistory())).not.toMatch(/(Confirmed|Voided) (refused|kept)/);
});

test('a merchant one typo away is offered, not chosen: confirming keeps the name', async () => {
  const el = await draw([pending({ merchant: 'STARBUKCS' })], { counterparties: [shop('cp-1', 'Starbucks', false)] });
  expect(withText(el, 'Starbucks').getAttribute('aria-pressed')).toBe('false');
  expect(named(el, `${words.confirm.create}: STARBUKCS`).disabled).toBe(false);
  await dom.click(withText(el, 'Starbucks'));
  await dom.click(named(el, `${words.confirm.default}: STARBUKCS`));
  expect(dom.calls).toEqual([{ action: 'confirmPendingWithMerchant', args: { id: 't1', counterpartyId: 'cp-1', newCounterpartyName: null } }] as never);
});
