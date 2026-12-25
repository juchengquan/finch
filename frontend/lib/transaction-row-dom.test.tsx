// The shared transaction row as it is drawn: what each kind of transaction shows,
// its stripe, and what pressing it does. The wording rules are in
// lib/transaction-row.test.ts.

import { test, expect, beforeEach, afterEach, setSystemTime } from 'bun:test';
import { detailsOf, makeTx, setupDom } from './dom.fixtures';
import type { Tx } from '@/shared/types/transactions';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());

type RowProps = Omit<import('@/components/transaction-row').TransactionRowProps, 'tx'>;

async function draw(tx: Tx, props: RowProps = {}, others: Tx[] = [], over: Record<string, unknown> = {}) {
  dom.setStore({ transactions: [tx, ...others], ...over });
  const { TransactionRow } = await import('@/components/transaction-row');
  const { ListCard } = await import('@/components/ui/list-card');
  const el = await dom.render(<ListCard><TransactionRow tx={tx} {...props} /></ListCard>);
  const slot = (name: string) => el.querySelector(`[data-slot="${name}"]`);
  /** Without the words only a screen reader gets. */
  const visible = (node: Element | null) => {
    const copy = node?.cloneNode(true) as Element | undefined;
    copy?.querySelectorAll('.sr-only').forEach((n) => n.remove());
    return copy?.textContent ?? null;
  };
  return {
    el,
    title: visible(slot('row-title')),
    subtitle: detailsOf(slot('row-subtitle')),
    amount: visible(slot('row-amount')),
    note: visible(slot('row-amount-note')),
    stripe: slot('kind-stripe')!,
    icon: el.querySelector('svg')!,
    button: el.querySelector('button'),
  };
}

test('normal: category icon and name first, then merchant, date and time; a plain amount', async () => {
  const row = await draw(makeTx());
  expect(row.title).toBe('Groceries');
  expect(row.subtitle).toBe('Target · Dec 20 · 12:00');
  expect(row.amount).toBe('−$58.20');
  expect(row.el.querySelector('[data-slot="row-amount"] .text-foreground')).not.toBeNull();
  expect(row.icon.getAttribute('class')).toContain('lucide-shopping-cart');
  expect(row.note).toBeNull();
});

test('a subcategory without an icon of its own draws its parent’s, in its parent’s colour', async () => {
  const row = await draw(makeTx({ category: 'veg' }));
  expect(row.title).toBe('Vegetables');
  expect(row.icon.getAttribute('class')).toContain('lucide-shopping-cart');
  expect((row.icon.parentElement as HTMLElement).style.color).toBe('#31a773');
});

test('uncategorised: the merchant is the title, once, beside a grey tag', async () => {
  const row = await draw(makeTx({ category: null }));
  expect(row.title).toBe('Target');
  expect(row.subtitle).toBe('Dec 20 · 12:00');
  expect(row.el.textContent!.match(/Target/g)).toHaveLength(1);
  expect(row.icon.getAttribute('class')).toContain('lucide-tag');
  expect((row.icon.parentElement as HTMLElement).style.color).toBe('');
});

test('transfer: each side says which way the money went, both in the transfer colour', async () => {
  const leg = { kind: 'transfer', category: null, merchant: 'Transfer', entryId: 'e-tr', accountLegCount: 2 } as const;
  const out = makeTx({ ...leg, id: 'out', amount: -500 });
  const into = makeTx({ ...leg, id: 'in', account: 'sav', amount: 500 });
  const left = await draw(out, {}, [into]);
  expect([left.title, left.subtitle, left.amount]).toEqual(['To Savings', 'Dec 20 · 12:00', '−$500.00']);
  expect(left.stripe.className).toContain('bg-chart-4');
  // Two account legs, but a transfer is not "part of one purchase".
  expect(left.el.textContent).not.toContain('Part of one purchase');

  const right = await draw(into, {}, [out]);
  expect([right.title, right.amount]).toEqual(['From Checking', '$500.00']);
  expect(right.stripe.className).toContain('bg-chart-4');
});

test('refund: marked, and not taken for income', async () => {
  const row = await draw(makeTx({ kind: 'refund', amount: 20 }));
  expect(row.el.textContent).toContain('Refund');
  expect(row.amount).toBe('$20.00');
  expect(row.stripe.getAttribute('data-kind')).toBe('refund');
});

test('pending: a clock beside the title and a faded icon', async () => {
  const row = await draw(makeTx({ pending: true }));
  expect(row.el.querySelector('[title="Pending"]')).not.toBeNull();
  expect(row.icon.parentElement!.className).toContain('opacity-55');
});

test('split: a purchase paid from two accounts and one split over categories each say so', async () => {
  const cards = await draw(makeTx({ accountLegCount: 2 }));
  expect(cards.el.querySelector('[title="Part of one purchase"]')).not.toBeNull();
  const share = { amount: -29.1, amountBase: -29.1, description: null };
  const cats = await draw(makeTx({ splits: [{ id: 'a', categoryId: 'food', ...share }, { id: 'b', categoryId: 'veg', ...share }] }));
  expect(cats.el.querySelector('[title="Split into 2 categories"]')).not.toBeNull();
});

test('the stripe colour per type', async () => {
  const stripe = async (over: Partial<Tx>) => (await draw(makeTx(over))).stripe.className.match(/bg-[\w-]+/)![0];
  expect(await stripe({ kind: 'expense' })).toBe('bg-negative');
  expect(await stripe({ kind: 'income', amount: 10 })).toBe('bg-success');
  expect(await stripe({ kind: 'transfer', category: null })).toBe('bg-chart-4');
  expect(await stripe({ kind: 'interledger', category: null })).toBe('bg-chart-4');
  expect(await stripe({ kind: 'refund', amount: 10 })).toBe('bg-chart-5');
  expect(await stripe({ kind: 'adjustment', category: null })).toBe('bg-muted-foreground');
});

test('the type is also said in words, for those who cannot see the stripe', async () => {
  const row = await draw(makeTx({ kind: 'income', amount: 10 }));
  expect(row.button!.textContent).toContain('Income');
});

test('tags: the first by name, the rest counted, and no text in a colour the user picked', async () => {
  const tags = ['online', 'gift', 'work'].map((name) => ({ id: name, ledgerId: 'personal', name, color: '#ffff00' }));
  const row = await draw(makeTx({ tags: ['online', 'gift', 'work'] }), {}, [], { tags });
  expect(row.el.textContent).toContain('online');
  expect(row.el.textContent).toContain('+2');
  for (const n of row.el.querySelectorAll<HTMLElement>('[style]')) {
    if (n.textContent) expect(n.style.color).toBe('');
  }
});

test('the balance after a row is shown under the amount, named for a screen reader', async () => {
  const row = await draw(makeTx(), { balance: { value: 8057.6, currency: 'USD' } });
  expect(row.note).toBe('$8,057.60');
  expect(row.el.querySelector('[data-slot="row-amount-note"]')!.textContent).toContain('Balance after');
});

test('the second line gives way from the end: the note first, then a narrow row puts the date below the merchant; date and account stay', async () => {
  const tx = makeTx({ note: 'a long note' });
  const one = (await draw(tx, { showAccount: 'always' })).el.querySelector('[data-lines]')!;
  expect(detailsOf(one)).toBe('Target · Dec 20 · 12:00 · Checking · a long note');
  const cls = (part: string) => one.querySelector(`[data-part="${part}"]`)!.className;
  expect(cls('when')).toContain('whitespace-normal');
  expect(cls('when')).toContain('@xs:shrink-0');
  expect(cls('name')).toContain('truncate');
  // The note is outside the facts, so it can't make the row taller: it wraps out of sight.
  const facts = one.querySelector('[data-group="facts"]')!;
  expect(facts.contains(one.querySelector('[data-part="note"]'))).toBe(false);
  // Date and account go to the second line together, and only where the row is narrow.
  expect(facts.className).toContain('flex-wrap @xs:flex-nowrap');
  const below = one.querySelector('[data-part="when"]')!.parentElement!;
  expect(below.contains(one.querySelector('[data-part="account"]'))).toBe(true);
  expect(below.contains(one.querySelector('[data-part="name"]'))).toBe(false);

  // With two lines the account starts the second, before the note.
  const two = (await draw(tx, { showAccount: 'always', lines: 2 })).el.querySelector('[data-lines]')!;
  expect(two.getAttribute('data-lines')).toBe('2');
  expect(two.querySelector('[data-part="account"]')!.parentElement === two).toBe(true);
  expect(detailsOf(two)).toBe('Target · Dec 20 · 12:00 · Checking · a long note');
});

test('confirm buttons beside a row give its details a second line', async () => {
  const row = await draw(makeTx(), { trailing: <button type="button">Confirm</button> });
  expect(row.el.querySelector('[data-lines]')!.getAttribute('data-lines')).toBe('2');
});

test('amountIn: the figure that counts, the one typed, or the one that moved the account', async () => {
  const ramen = makeTx({ amount: -8.04, nativeAmount: -1200, currency: 'JPY', accountAmount: -7.4, account: 'eur' });
  const accounts = [{ id: 'eur', ledgerId: 'personal', name: 'Euro', currency: 'EUR', type: 'savings', balance: 0, isActive: true }];
  const shown = async (amountIn?: 'typed' | 'account') => (await draw(ramen, { amountIn }, [], { accounts })).amount;
  expect(await shown()).toBe('−$8.04');
  expect(await shown('typed')).toBe('−¥1,200');
  expect(await shown('account')).toBe('−€7,40');
});

test('the icons for a purchase in parts have a tooltip and words for a screen reader', async () => {
  const share = { amount: -29.1, amountBase: -29.1, description: null };
  const row = await draw(makeTx({
    accountLegCount: 2,
    splits: [{ id: 'a', categoryId: 'food', ...share }, { id: 'b', categoryId: 'veg', ...share }],
  }));
  for (const words of ['Part of one purchase', 'Split into 2 categories']) {
    const mark = row.button!.querySelector(`[title="${words}"]`)!;
    expect(mark.querySelector('.sr-only')!.textContent).toBe(words);
    expect(mark.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  }
});

test('selecting: the row is a toggle that carries its state, and does not open the transaction', async () => {
  let toggled = 0;
  const row = await draw(makeTx(), { selection: { on: true, onToggle: () => { toggled++; } } });
  expect(row.button!.getAttribute('aria-pressed')).toBe('true');
  await dom.click(row.button!);
  expect(toggled).toBe(1);
  expect(document.querySelector('[role$="dialog"]')).toBeNull();
});

test('pressing a row opens it; a read-only row is plain text; extra controls sit outside its button', async () => {
  expect((await draw(makeTx(), { readOnly: true })).button).toBeNull();
  const row = await draw(makeTx(), { trailing: <button type="button">Confirm</button> });
  expect(row.button!.querySelector('button')).toBeNull();
  expect(row.el.querySelectorAll('button')).toHaveLength(2);
});

test('the table row: merchant and category in their own columns, the same amount and stripe', async () => {
  const tx = makeTx({ kind: 'transfer', category: null, merchant: 'Transfer', entryId: 'e-tr' });
  const other = makeTx({ ...tx, id: 'in', account: 'sav', amount: 58.2 });
  dom.setStore({ transactions: [tx, other] });
  const { TransactionTableRow } = await import('@/components/transaction-row');
  const el = await dom.render(<table><tbody><TransactionTableRow tx={tx} /><TransactionTableRow tx={makeTx()} /></tbody></table>);
  const cells = (i: number) => [...el.querySelectorAll('tr')[i].querySelectorAll('td')].map((td) => td.textContent);
  // The stored "Transfer" says less than the title does.
  expect(cells(0).slice(0, 4)).toEqual(['2026/12/20 · 12:00', 'To Savings', 'Transfer', 'Checking']);
  expect(cells(1).slice(1, 3)).toEqual(['Target', 'Groceries']);
  expect(el.querySelectorAll('[data-slot="kind-stripe"]')[0].getAttribute('data-kind')).toBe('transfer');
  expect(el.querySelectorAll('tr button')[1].getAttribute('aria-label')).toBe('Open Target');
});
