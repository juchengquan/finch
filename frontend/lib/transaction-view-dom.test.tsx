// The transaction view on the real write path: what a person does in it, and what is
// in the ledger afterwards.

import { afterEach, describe, expect, test } from 'bun:test';
import * as React from 'react';
import Link from 'next/link';
import en from '@/messages/en.json';
import { TransactionRow } from '@/components/transaction-row';
import { ListCard } from '@/components/ui/list-card';
import { useFinanceStore, type Tx } from '@/lib/store';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';
import { stageGroup } from './db/core/ios-shaped';

const dom = setupDom();
const { sheets, sheet, button, field, input, asked, save, close, alerts, pick, choose, attach } = formTester(dom);
const t = en.txn;

type Server = Awaited<ReturnType<typeof ledgerServer>>;
type Match = (tx: Tx) => boolean;
const named = (merchant: string): Match => (tx) => tx.merchant === merchant;

/** Rows of these transactions, as on any page. */
function Rows({ ids }: { ids: string[] }) {
  const transactions = useFinanceStore((s) => s.transactions);
  return (
    <div data-slot="page-shell">
      <Link href="/budgets" data-testid="link">Budgets</Link>
      <p data-testid="empty">Nothing here</p>
      <ListCard>{ids.map((id) => <Row key={id} tx={transactions.find((x) => x.id === id)} />)}</ListCard>
    </div>
  );
}
const Row = ({ tx }: { tx?: Tx }) => (tx ? <TransactionRow tx={tx} /> : <p>gone</p>);

/** Open one transaction from its row. */
async function open(match: Match, prepare?: (server: Server) => Promise<unknown>, more: Match[] = []) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  const tx = await server.find(match);
  const others = await Promise.all(more.map((m) => server.find(m)));
  await server.load();
  const page = await dom.render(<Rows ids={[tx.id, ...others.map((o) => o.id)]} />, { pathname: '/activity' });
  const rows = () => [...page.querySelectorAll('[data-slot="money-row"] button')];
  await dom.click(rows()[0]);
  const now = () => server.find((x) => x.entryId === tx.entryId && x.account === (tx.kind === 'transfer' ? tx.account : x.account));
  return { server, tx, page, rows, now };
}

const consoleError = console.error;
afterEach(() => { console.error = consoleError; });
/** A refused write is logged by design. */
const quiet = () => { console.error = () => {}; };

describe('nothing is written before \u2713, and then all of it once', () => {
  test('every kind of change at once', async () => {
    const { server, now } = await open(named('Whole Foods Market'), async (s) => {
      const tx = await s.find(named('Whole Foods Market'));
      await s.exec(
        `INSERT INTO entry_attachments (id,entry_id,ledger_id,kind,rel_path,mime_type,byte_size,sha256,original_filename,created_at,updated_at)
         VALUES ('old','${tx.entryId}','personal','image','attachments/x/old.jpg','image/jpeg',1,'x','old.jpg','2026-05-25','2026-05-25')`,
      );
    });
    await dom.type(input(t.fields.amount), '90');
    await dom.type(input(t.fields.date), '2026-05-22');
    await dom.type(input(t.fields.time), '');
    await dom.type(input(t.fields.note), 'For the party');
    await choose('Account', 'Checking');
    await dom.click(field('Merchant'));
    await pick('Corner Bakery'); // not a merchant yet: Enter creates it
    await dom.click(field('Tags'));
    await pick('Business');
    await pick('Party');
    await dom.key('Escape', document.querySelector('[role="combobox"]')!);
    await dom.click(button(t.fields.reviewed));
    await dom.click(button(t.actions.split));
    await dom.click(button('Category of part 2: Pick a category'));
    await pick('Entertainment');
    await dom.type(input('Amount of part 1'), '50');
    await dom.click(button(t.split.fillLast));
    await dom.click(button('Open old.jpg'));
    await dom.click(button(en.attachments.viewer.deleteAria));
    await attach('new.jpg');

    expect(server.writes).toEqual([]);
    await save();
    expect(server.writes).toEqual(['editTransaction', 'upload:new.jpg']);
    expect(sheets()).toHaveLength(0);

    const { tags, counterparties, attachments } = await server.state();
    const tx = await now();
    expect(tx).toMatchObject({ merchant: 'Corner Bakery', nativeAmount: -90, account: 'chk', date: '2026-05-22', note: 'For the party' });
    expect(tx.time).toBeUndefined();
    expect(tx.reviewedAt).toBeTruthy();
    expect(tx.splits!.map((s) => s.amount)).toEqual([-50, -40]);
    expect(tx.tags!.map((id) => tags.find((x) => x.id === id)!.name).sort()).toEqual(['Business', 'Party']);
    expect(counterparties.filter((c) => c.name === 'Corner Bakery')).toHaveLength(1);
    expect(attachments.map((a) => a.originalFilename)).toEqual(['new.jpg']);
    expect(await server.audit()).toEqual([]);
  });

  test('given up, none of it was written', async () => {
    const { server } = await open(named('Whole Foods Market'));
    await dom.click(field('Merchant'));
    await pick('Corner Bakery');
    await dom.click(field('Tags'));
    await pick('Party');
    await dom.key('Escape', document.querySelector('[role="combobox"]')!);
    await dom.click(button(t.fields.reviewed));
    await close();
    await dom.click(button(en.form.unsaved.discard));
    expect(sheets()).toHaveLength(0);
    expect(server.writes).toEqual([]);
  });

  test('\u2713 with nothing changed only closes', async () => {
    const { server } = await open(named('Whole Foods Market'));
    await save();
    expect(sheets()).toHaveLength(0);
    expect(server.writes).toEqual([]);
  });

  test('a second press while it saves does nothing', async () => {
    const { server } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.note), 'x');
    const ok = button(en.form.save, sheet());
    await React.act(async () => {
      (ok as HTMLElement).click();
      (ok as HTMLElement).click();
    });
    await dom.flush();
    expect(server.writes).toEqual(['editTransaction']);
  });
});

describe('unsaved changes', () => {
  const ways: [string, (page: HTMLElement, rows: Element[]) => Promise<void>][] = [
    ['\u2715', () => close()],
    ['Escape', () => dom.key('Escape')],
    ['Back', () => dom.back()],
    ['a press beside it', (page) => dom.click(page.querySelector('[data-testid="empty"]')!)],
    ['a link', (page) => dom.click(page.querySelector('[data-testid="link"]')!)],
    ['another row', (_, rows) => dom.click(rows[1])],
  ];
  for (const [way, go] of ways) {
    test(`${way} asks first, and keeping them keeps them`, async () => {
      const { page, rows, server } = await open(named('Whole Foods Market'), undefined, [named('Apple')]);
      await dom.type(input(t.fields.note), 'typed');
      await go(page, rows());
      expect(asked()).toBe(true);
      await dom.click(button(en.form.unsaved.keep));
      expect(asked()).toBe(false);
      expect(input(t.fields.note).value).toBe('typed');
      // Asked again the next time, too: Back in particular has used up its entry.
      await go(page, rows());
      expect(asked()).toBe(true);
      expect(server.writes).toEqual([]);
    });

    test(`${way} doesn't ask when nothing changed`, async () => {
      const { page, rows } = await open(named('Whole Foods Market'), undefined, [named('Apple')]);
      await dom.type(input(t.fields.amount), '1');
      await dom.type(input(t.fields.amount), '84.32');
      await go(page, rows());
      expect(asked()).toBe(false);
      if (way === 'another row') expect(field('Merchant').textContent).toContain('Apple');
      else expect(sheets()).toHaveLength(0);
    });
  }

  test('giving them up for a link follows it', async () => {
    const { page } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.note), 'typed');
    const link = page.querySelector('[data-testid="link"]')!;
    let followed = 0;
    link.addEventListener('click', () => { followed += 1; });
    await dom.click(link);
    expect(followed).toBe(0);
    await dom.click(button(en.form.unsaved.discard));
    await dom.flush();
    expect(followed).toBe(1);
    expect(sheets()).toHaveLength(0);
  });

  test('giving them up for another row opens that row', async () => {
    const { rows } = await open(named('Whole Foods Market'), undefined, [named('Apple')]);
    await dom.type(input(t.fields.note), 'typed');
    await dom.click(rows()[1]);
    await dom.click(button(en.form.unsaved.discard));
    await dom.flush();
    expect(field('Merchant').textContent).toContain('Apple');
    expect(input(t.fields.note).value).not.toBe('typed');
  });

  test('closing the tab asks only then', async () => {
    await open(named('Whole Foods Market'));
    const leaving = () => {
      const e = new window.Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leaving()).toBe(false);
    await dom.type(input(t.fields.note), 'typed');
    expect(leaving()).toBe(true);
  });
});

describe('a save that fails', () => {
  test('refused, it says nothing was saved, keeps everything, and can be tried again', async () => {
    quiet();
    const { server, tx, now } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.amount), '90');
    await dom.type(input(t.fields.note), 'typed');
    server.breaks(() => 'refused');
    await save();
    expect(alerts()).toBe('Nothing was saved. Refused by the test');
    expect(input(t.fields.amount).value).toBe('90');
    expect(await now()).toMatchObject({ nativeAmount: tx.nativeAmount, note: tx.note });
    server.breaks(null);
    await save();
    expect(sheets()).toHaveLength(0);
    expect(await now()).toMatchObject({ nativeAmount: -90, note: 'typed' });
  });

  test('done with the answer lost, it counts as saved and is not sent again', async () => {
    quiet();
    const { server, now } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.amount), '90');
    await dom.click(field('Merchant'));
    await pick('Corner Bakery');
    server.breaks(() => 'lost');
    await save();
    expect(sheets()).toHaveLength(0);
    expect(server.writes).toEqual(['editTransaction']);
    expect(await now()).toMatchObject({ nativeAmount: -90, merchant: 'Corner Bakery' });
  });

  test('without an answer it does not claim that nothing was saved, and ✓ again settles it', async () => {
    quiet();
    const { server, now } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.amount), '90');
    server.breaks(() => 'lost');
    server.offline(true);
    await save();
    expect(alerts()).toBe(t.failure.noAnswer);
    server.breaks(null);
    server.offline(false);
    await save();
    expect(sheets()).toHaveLength(0);
    expect((await now()).nativeAmount).toBe(-90);
  });

  test('halfway: the changes are saved, one receipt is not; the retry sends only that', async () => {
    quiet();
    const { server, now } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.note), 'typed');
    await attach('a.jpg', 'b.jpg', 'c.jpg');
    server.breaks((w) => (w === 'upload:b.jpg' ? 'refused' : w === 'upload:c.jpg' ? 'lost' : undefined));
    await save();
    expect(alerts()).toBe("Your other changes are saved. A receipt wasn't added: b.jpg. Press \u2713 to try again.");
    expect((await now()).note).toBe('typed');
    // Still unsaved work: the receipt.
    await close();
    expect(asked()).toBe(true);
    await dom.click(button(en.form.unsaved.keep));

    server.breaks(null);
    server.writes.length = 0;
    await save();
    expect(server.writes).toEqual(['upload:b.jpg']);
    expect(sheets()).toHaveLength(0);
    expect((await server.state()).attachments.map((a) => a.originalFilename).sort()).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
  });

  test('a transfer between ledgers whose amount was saved stays open for its receipt', async () => {
    quiet();
    const half = (x: Tx) => x.kind === 'interledger' && x.amount < 0;
    const { server } = await open(half, (s) => s.elsewhere('createInterledgerTransfer', {
      fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 100, toAmount: 134, date: '2026-05-25', time: '10:00',
    }));
    await dom.type(input(t.fields.sent), '110');
    await attach('a.jpg');
    server.breaks((w) => (w === 'upload:a.jpg' ? 'refused' : undefined));
    await save();
    expect(alerts()).toContain("A receipt wasn't added: a.jpg");
    server.breaks(null);
    await save();
    expect(sheets()).toHaveLength(0);
    expect((await server.find(half)).nativeAmount).toBe(-110);
    expect((await server.state()).attachments).toHaveLength(1);
  });

  test('what is missing is said, and nothing is sent', async () => {
    const { server } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.amount), '');
    await dom.type(input(t.fields.date), '');
    await save();
    expect(alerts()).toContain(t.errors.amount);
    expect(alerts()).toContain(t.errors.date);
    expect(server.writes).toEqual([]);
  });
});

describe('changed elsewhere meanwhile', () => {
  test('a save over a value this tab has not seen is refused, then the person picks', async () => {
    quiet();
    const { server, tx, now } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.amount), '90');
    await dom.type(input(t.fields.note), 'typed');
    await server.elsewhere('updateTransaction', { id: tx.id, patch: { amount: -70, date: '2026-05-01' } });
    await save();
    expect(alerts()).toContain(en.error.transaction.changedElsewhere);
    expect(alerts()).toContain('The amount was changed somewhere else while you were editing. It is now: $70.00');
    expect(input(t.fields.date).value).toBe('2026-05-01');
    expect(input(t.fields.amount).value).toBe('90');
    // Not until that is settled.
    server.writes.length = 0;
    await save();
    expect(server.writes).toEqual([]);
    await dom.click(button(t.conflict.takeTheirs));
    expect(input(t.fields.amount).value).toBe('70.00');
    await save();
    expect(await now()).toMatchObject({ nativeAmount: -70, note: 'typed', date: '2026-05-01' });
  });

  test('keeping one\'s own value saves it over the other', async () => {
    const { server, tx, now } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.note), 'mine');
    await server.elsewhere('updateTransaction', { id: tx.id, patch: { note: 'theirs' } });
    // The tab gets the focus back and reads the ledger again.
    await React.act(async () => { useFinanceStore.setState(await server.state() as never); });
    expect(input(t.fields.note).value).toBe('mine');
    await dom.click(button(t.conflict.keepMine));
    await save();
    expect((await now()).note).toBe('mine');
  });

  test('deleted elsewhere, it says so and closes without asking', async () => {
    const { server, tx } = await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.note), 'mine');
    await server.elsewhere('deleteTransaction', { id: tx.id });
    await React.act(async () => { useFinanceStore.setState(await server.state() as never); });
    expect(sheet().textContent).toContain(t.deletedElsewhere);
    await close();
    expect(asked()).toBe(false);
    expect(sheets()).toHaveLength(0);
  });
});

describe('every kind opens and saves', () => {
  const add = (s: Server, args: Record<string, unknown>) => s.elsewhere('addTransaction', {
    ledgerId: 'personal', accountId: 'cc', categoryId: 'food', date: '2026-05-25', time: '10:00', ...args,
  });
  const title = () => sheet().querySelector('[data-slot="form-bar"]')!.textContent;
  const fields = () => sheet().textContent!;

  test('a foreign purchase, in the currency it was typed in', async () => {
    const { server, tx, now } = await open((x) => x.currency === 'JPY');
    // \u00a53820, not $3820, with the rate it was booked at.
    expect(input(t.fields.amount).value).toBe('3820');
    expect(fields()).toContain('JPY');
    expect(fields()).toContain('rate 0.006500 JPY\u2192USD, locked 2026-05-13');
    await dom.type(input(t.fields.amount), '4000');
    await save();
    expect(dom.calls.at(-1)!.args!.patch).toEqual({ amount: -4000 });
    expect(await now()).toMatchObject({ nativeAmount: -4000, currency: 'JPY', amount: -26, account: tx.account });
    expect(await server.audit()).toEqual([]);
  });

  test('income', async () => {
    const { now } = await open(named('Acme Payroll'));
    await dom.type(input(t.fields.amount), '3000');
    await save();
    expect(await now()).toMatchObject({ kind: 'income', nativeAmount: 3000 });
  });

  test('a pending row is posted', async () => {
    const { now } = await open(named('Lyft'));
    expect(fields()).not.toContain(t.fields.reviewed);
    await dom.click(button(t.status.confirmed));
    await save();
    expect(dom.calls.at(-1)!.args!.patch).toEqual({ status: 'confirmed' });
    expect((await now()).pending).toBe(false);
  });

  test('income becomes a refund, of a purchase that has to be picked', async () => {
    const { server, now } = await open(named('Acme Payroll'));
    await dom.click(button(t.kinds.refund));
    await save();
    expect(alerts()).toContain(t.errors.refundOf);
    expect(server.writes).toEqual([]);
    await choose(t.refundOf.label, 'Apple');
    expect(field('Category').textContent).toContain('Shopping');
    await save();
    const purchase = await server.find(named('Apple'));
    expect(await now()).toMatchObject({ kind: 'refund', refundedTransactionId: purchase.id, category: 'shop', nativeAmount: 2900 });
    expect(await server.audit()).toEqual([]);
  });

  test('an adjustment has no category, split or refund, and says which way it goes', async () => {
    const { now } = await open((x) => x.kind === 'adjustment', (s) =>
      s.elsewhere('adjustAccountBalance', { accountId: 'chk', targetBalance: 4000, date: '2026-05-25', time: '09:00' }));
    expect(title()).toContain(t.kinds.adjustment);
    expect(() => field('Category')).toThrow();
    expect(() => button(t.actions.split)).toThrow();
    expect(() => button(t.actions.refund)).toThrow();
    await dom.type(input(t.fields.adjustDown), '10');
    await save();
    expect(dom.calls.at(-1)!.args!.patch).toEqual({ amount: -10 });
    expect(await now()).toMatchObject({ kind: 'adjustment', nativeAmount: -10 });
  });

  test('a split: its parts follow the amount, and it can be taken off', async () => {
    const { now } = await open(named('Apple'), async (s) => {
      const tx = await s.find(named('Apple'));
      await s.elsewhere('setTransactionSplits', { id: tx.id, splits: [{ categoryId: 'shop', amount: -100 }, { categoryId: 'enter', amount: -29 }] });
    });
    expect(input('Amount of part 1').value).toBe('100.00');
    await dom.type(input(t.fields.amount), '258');
    expect(input('Amount of part 2').value).toBe('58.00');
    await dom.click(button(t.split.remove));
    expect(field('Category').textContent).toContain('Shopping');
    await save();
    const tx = await now();
    expect(tx).toMatchObject({ nativeAmount: -258, category: 'shop' });
    expect(tx.splits).toBeUndefined();
  });

  test('a split that does not add up is not saved', async () => {
    const { server } = await open(named('Apple'));
    await dom.click(button(t.actions.split));
    await dom.type(input('Amount of part 1'), '1');
    await save();
    expect(alerts()).toContain(t.errors.splits);
    expect(server.writes).toEqual([]);
  });

  test('a transfer opens the same from either side, and changes both', async () => {
    const legs = (x: Tx) => x.kind === 'transfer' && x.time === '10:01';
    for (const side of [-1, 1]) {
      const { server } = await open((x) => legs(x) && Math.sign(x.amount) === side, (s) =>
        s.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-05-25', time: '10:01' }));
      expect(title()).toContain(t.kinds.transfer);
      expect(fields()).toMatch(/From.*Chase Checking.*To.*Marcus Savings/);
      expect(() => button(t.actions.split)).toThrow();
      await dom.type(input(t.fields.amount), '60');
      await dom.type(input(t.fields.note), 'Rainy day');
      await dom.click(button(t.status.pending));
      await save();
      expect(server.writes).toEqual(['editTransaction']);
      const now = (await server.state()).transactions.filter(legs);
      expect(now.map((x) => x.nativeAmount).sort()).toEqual([-60, 60]);
      expect(now.every((x) => x.pending && x.note === 'Rainy day')).toBe(true);
      expect(await server.audit()).toEqual([]);
    }
  });

  test('a transfer between currencies has both amounts, the rate between them and what the foreign one is booked at', async () => {
    const { server } = await open((x) => x.kind === 'transfer' && x.account === 'eur', async (s) => {
      await s.elsewhere('createAccount', { id: 'eur', ledgerId: 'personal', name: 'Euro Wallet', type: 'cash', currency: 'EUR', openingBalance: 0 });
      await s.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'eur', fromAmount: 110, toAmount: 100, date: '2026-05-24', time: '10:01' });
    });
    expect(fields()).toContain('Effective rate: 0.909091 EUR per USD');
    expect(fields()).toContain('$108.80 · rate 1.088000 EUR→USD, locked 2026-05-24');
    await dom.type(input(t.fields.received), '101');
    await save();
    const now = (await server.state()).transactions.filter((x) => x.time === '10:01' && x.kind === 'transfer');
    expect(now.map((x) => x.nativeAmount).sort()).toEqual([-110, 101]);
    expect(await server.audit()).toEqual([]);
  });

  test('a transfer between ledgers, from the side that received, changes both halves', async () => {
    const half = (sign: number) => (x: Tx) => x.kind === 'interledger' && Math.sign(x.amount) === sign;
    const { server } = await open(half(-1), (s) => s.elsewhere('createInterledgerTransfer', {
      fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 100, toAmount: 134, date: '2026-05-25', time: '10:00', status: 'pending',
    }));
    expect(title()).toContain('Transfer to Family');
    await dom.type(input(t.fields.received), '130');
    await dom.click(button(t.status.confirmed));
    await save();
    expect(await server.find(half(-1))).toMatchObject({ nativeAmount: -100, pending: false });
    expect(await server.find(half(1))).toMatchObject({ nativeAmount: 130, pending: false });
    expect(await server.audit()).toEqual([]);
  });

  test('a purchase paid from two accounts keeps how it was paid; the rest can change', async () => {
    const { server, now } = await open(named('Furniture'), (s) => add(s, {
      merchant: 'Furniture', accountId: undefined, amount: -90, accounts: [{ accountId: 'cc', amount: -60 }, { accountId: 'chk', amount: -30 }],
    }));
    expect(() => input(t.fields.amount)).toThrow();
    expect(fields()).toContain(t.severalAccounts);
    expect(fields()).toMatch(/This purchase.*Amex Gold.*60\.00.*Chase Checking.*30\.00/);
    await dom.type(input(t.fields.note), 'Sofa');
    await dom.type(input(t.fields.date), '2026-05-24');
    await save();
    expect(await now()).toMatchObject({ note: 'Sofa', date: '2026-05-24', accountLegCount: 2 });
    expect(await server.audit()).toEqual([]);
  });

  test('one card of a grouped purchase is edited alone, and leads to the others', async () => {
    const { server, now } = await open(named('Card one'), async (s) => {
      const a = await add(s, { merchant: 'Card one', amount: -20 });
      const b = await add(s, { merchant: 'Card two', amount: -30, accountId: 'chk' });
      await stageGroup(s.exec, 'g1', [a.entryId!, b.entryId!]);
    });
    await dom.type(input(t.fields.amount), '25');
    await save();
    expect(await now()).toMatchObject({ nativeAmount: -25, groupId: 'g1' });
    expect((await server.find(named('Card two'))).nativeAmount).toBe(-30);
  });

  test('a row on an archived account keeps it, and can leave it', async () => {
    const { now } = await open(named('Kiosk'), async (s) => {
      await s.elsewhere('createAccount', { id: 'old', ledgerId: 'personal', name: 'Old Card', type: 'credit_card', currency: 'USD', openingBalance: 0 });
      await add(s, { merchant: 'Kiosk', amount: -5, accountId: 'old' });
      await s.elsewhere('archiveAccount', { id: 'old' });
    });
    expect(field('Account').textContent).toContain('Old Card');
    await dom.type(input(t.fields.note), 'x');
    await save();
    expect(await now()).toMatchObject({ account: 'old', note: 'x' });
  });
});

describe('refund and delete', () => {
  test('a refund is a new transaction, booked once even when the first answer is lost', async () => {
    quiet();
    const { server } = await open(named('Apple'));
    await dom.click(button(t.actions.refund));
    await dom.type(input(t.refundForm.amount), '29');
    server.breaks(() => 'refused');
    await save();
    expect(alerts()).toBe('Refused by the test');
    server.breaks(() => 'lost');
    await save();
    server.breaks(null);
    expect(sheets()).toHaveLength(1); // back on the purchase
    const purchase = await server.find(named('Apple'));
    const refunds = (await server.state()).transactions.filter((x) => x.kind === 'refund' && x.refundedTransactionId === purchase.id);
    expect(refunds).toMatchObject([{ nativeAmount: 29, category: 'shop', account: 'cc' }]);
    expect(sheet().textContent).toContain(t.refunds.title);
  });

  test('deleting asks, then closes', async () => {
    const { server, tx } = await open(named('Apple'));
    await dom.click(button(t.actions.delete));
    expect(server.writes).toEqual([]);
    await dom.click(button(en.common.delete));
    expect(sheets()).toHaveLength(0);
    expect((await server.state()).transactions.some((x) => x.id === tx.id)).toBe(false);
  });
});

test('privacy mode hides the amount until it is asked for', async () => {
  localStorage.setItem('finch.privacy', '1');
  await open((x) => x.currency === 'JPY');
  expect(sheet().textContent).not.toContain('24.83');
  expect(sheet().innerHTML).not.toContain('3820');
  await dom.click(field(t.fields.amount));
  expect(input(t.fields.amount).value).toBe('3820');
});
