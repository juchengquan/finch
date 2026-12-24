// The transaction view on the real write path: what a person does in it, and what is
// in the ledger afterwards.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as React from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import en from '@/shared/messages/en.json';
import { TransactionRow } from '@/components/transaction-row';
import { ListCard } from '@/components/ui/list-card';
import { useFinanceStore } from '@/lib/store';
import { applyServerState } from '@/lib/store/hydrate';
import { closeUndo } from '@/lib/store/undo-offer';
import type { Tx } from '@/shared/types/transactions';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';
import { stageGroup } from '@/backend/db/core/ios-shaped';

const dom = setupDom();
const { missing, sheets, sheet, button, field, input, asked, save, close, alerts, pick, choose, attach } = formTester(dom);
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
afterEach(() => {
  console.error = consoleError;
  closeUndo(); // no toaster here to end an offer: the next file would find it
});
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
    expect(holdsTab()).toBe(false);
    await dom.type(input(t.fields.note), 'typed');
    expect(holdsTab()).toBe(true);
  });
});

/** Whether the browser would ask before closing the tab. */
const holdsTab = () => {
  const e = new window.Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

test('while it saves nothing can close it or change it', async () => {
  const { server } = await open(named('Whole Foods Market'));
  const { transactions, accounts } = useFinanceStore.getState();
  const was = structuredClone({ transactions, accounts });
  await dom.type(input(t.fields.note), 'typed');
  const go = server.hold();
  await save();
  await close();
  await dom.key('Escape');
  await dom.back();
  expect(asked()).toBe(false);
  expect(sheets()).toHaveLength(1);
  expect(sheet().querySelector('[aria-busy="true"]')!.hasAttribute('inert')).toBe(true);
  expect(holdsTab()).toBe(true);
  // A read of the ledger as it was, which the page makes when a save hangs, changes nothing in it.
  await React.act(async () => applyServerState(was));
  await dom.flush();
  expect([sheets().length, input(t.fields.note).value, sheet().querySelector('[aria-busy="true"]') !== null]).toEqual([1, 'typed', true]);
  go();
  await dom.flush();
  expect(sheets()).toHaveLength(0);
  expect(server.writes).toEqual(['editTransaction']);
});

test('a row just confirmed and still on its way can be edited: the save waits for it', async () => {
  const { server, tx, now } = await open(named('Lyft'));
  await close();
  const go = server.hold();
  await React.act(async () => { useFinanceStore.getState().confirmPending(tx.id); });
  await dom.click(document.querySelector('[data-slot="money-row"] button')!);
  await dom.type(input(t.fields.note), 'typed');
  await dom.click(button(t.status.pending));
  await save();
  expect(server.writes).toEqual(['confirmTransaction']);
  go();
  await dom.flush();
  await dom.flush();
  expect(server.writes).toEqual(['confirmTransaction', 'editTransaction']);
  expect(sheets()).toHaveLength(0);
  expect(await now()).toMatchObject({ pending: true, note: 'typed' });
});

/** ⌘K, type, Enter. */
const palette = async (query: string) => {
  await dom.key('k', document.body, { metaKey: true });
  const box = document.querySelector(`input[aria-label="${en.palette.ariaLabel}"]`)!;
  await dom.type(box, query);
  await dom.key('Enter', box);
};

describe('⌘K', () => {
  test('over the panel, it asks before going to a page or another transaction', async () => {
    await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.note), 'typed');
    await palette('insights');
    expect(asked()).toBe(true);
    await dom.click(button(en.form.unsaved.keep));
    expect(dom.visits).toEqual([]);
    await palette('Equinox');
    expect(asked()).toBe(true);
    await dom.click(button(en.form.unsaved.discard));
    expect(field('Merchant').textContent).toContain('Equinox');
    // Nothing typed there, so nothing is asked.
    await palette('insights');
    await dom.flush();
    expect(dom.visits).toEqual(['/insights']);
    expect(sheets()).toHaveLength(0);
  });
});

test('every address \u2318K leads to waits for the unsaved changes', async () => {
  const { server } = await open(named('Whole Foods Market'), (s) => s.elsewhere('createTag', { id: 'tag-q', ledgerId: 'personal', name: 'Qtag' }));
  await server.elsewhere('createCategory', { name: 'Qcategory', ledgerId: 'personal', type: 'expense' });
  await server.elsewhere('createCounterparty', { id: 'cp-q', name: 'Qmerchant' });
  await server.elsewhere('createAccount', { id: 'acc-q', ledgerId: 'personal', name: 'Qaccount', type: 'cash', currency: 'USD', openingBalance: 0 });
  await React.act(async () => { useFinanceStore.setState(await server.state() as never); });
  const category = (await server.state()).categories.find((c) => c.name === 'Qcategory')!.id;
  for (const [query, href] of [
    ['Qmerchant', '/merchants/cp-q'], ['Qcategory', `/categories/${category}`], ['Qtag', '/tags/tag-q'], ['Qaccount', '/accounts/acc-q'], ['backups', '/settings/backups'],
  ]) {
    await dom.type(input(t.fields.note), 'typed');
    await palette(query);
    expect({ query, asked: asked(), visits: dom.visits }).toEqual({ query, asked: true, visits: [] });
    await dom.click(button(en.form.unsaved.discard));
    await dom.flush();
    expect(dom.visits).toEqual([href]);
    dom.visits.length = 0;
    await dom.click(document.querySelector('[data-slot="money-row"] button')!);
  }
});

describe('a transaction as a page', () => {
  const PAGES = [
    ['/tx/<id>', () => import('@/app/tx/[id]/page'), named('Apple')],
    ['/transfers/<id>', () => import('@/app/(main)/transfers/[id]/page'), (x: Tx) => x.kind === 'transfer' && x.time === '10:01'],
  ] as const;
  const onPage = async (load: (typeof PAGES)[number][1], match: Match) => {
    const server = await ledgerServer(dom);
    await server.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-05-25', time: '10:01' });
    const tx = await server.find(match);
    await server.load();
    const { default: Page } = await load();
    const page = await dom.render(
      <div data-slot="page-shell"><Link href="/budgets" data-testid="link">Budgets</Link><Page /></div>,
      { pathname: `/x/${tx.entryId}`, params: { id: tx.entryId! } },
    );
    const form = page.querySelector('[data-slot="transaction-page"]') as HTMLElement;
    const link = page.querySelector('[data-testid="link"]')!;
    let followed = 0;
    link.addEventListener('click', (e) => { e.preventDefault(); followed += 1; });
    return { server, tx, form, link, followed: () => followed, note: () => input(t.fields.note, form) };
  };

  for (const [path, load, match] of PAGES) {
    test(`${path}: ⌘K, a link, Back and ✕ ask about unsaved changes`, async () => {
      const { form, link, followed, note } = await onPage(load, match);
      await dom.type(note(), 'typed');
      for (const go of [
        () => palette('insights'),
        () => dom.click(link),
        () => dom.back(),
        () => dom.click(button(en.form.close, form)),
      ]) {
        await go();
        expect(asked()).toBe(true);
        await dom.click(button(en.form.unsaved.keep));
        expect(note().value).toBe('typed');
      }
      expect(dom.visits).toEqual([]);
      expect(followed()).toBe(0);
      expect(holdsTab()).toBe(true);

      await palette('insights');
      await dom.click(button(en.form.unsaved.discard));
      await dom.flush();
      expect(dom.visits).toEqual(['/insights']);
    });

    test(`${path}: with nothing typed they just go, and ✓ saves and leads to the list`, async () => {
      const { server, tx, form, link, followed, note } = await onPage(load, match);
      await dom.click(link);
      expect(followed()).toBe(1);
      await palette('insights');
      expect(asked()).toBe(false);
      expect(dom.visits).toEqual(['/insights']);
      await dom.type(note(), 'typed');
      await dom.click(button(en.form.save, form));
      await dom.flush();
      expect((await server.find((x) => x.id === tx.id)).note).toBe('typed');
      expect(dom.visits.at(-1)).toBe(path.startsWith('/tx') ? '/activity' : '/transfers');
    });
  }
});

describe('the page or the ledger changes under the panel', () => {
  for (const what of ['page', 'ledger'] as const) {
    test(`another ${what}: a changed one stays open, an untouched one closes`, async () => {
      for (const typed of [true, false]) {
        localStorage.clear();
        const { server, tx } = await open(named('Whole Foods Market'));
        if (typed) await dom.type(input(t.fields.note), 'typed');
        if (what === 'page') await dom.rerender(<Rows ids={[tx.id]} />, { pathname: '/budgets' });
        else {
          await React.act(async () => {
            window.localStorage.setItem('finch.activeLedger', 'family'); // picked in another tab
            window.dispatchEvent(new window.StorageEvent('storage', { key: 'finch.activeLedger' }));
          });
          await dom.flush();
        }
        expect(sheets()).toHaveLength(typed ? 1 : 0);
        if (typed) expect(input(t.fields.note).value).toBe('typed');
        expect(server.writes).toEqual([]);
      }
    });
  }
});

test('the row of what is open is marked, until it closes', async () => {
  const { rows } = await open(named('Whole Foods Market'), undefined, [named('Apple')]);
  const marked = () => rows().map((r) => r.getAttribute('aria-current'));
  expect(marked()).toEqual(['true', null]);
  await dom.click(rows()[1]);
  expect(marked()).toEqual([null, 'true']);
  await close();
  expect(marked()).toEqual([null, null]);
});

test('after a picker the focus is back on the row that opened it, not on the page', async () => {
  // In words: comparing elements prints the whole page when they differ.
  const focused = () => document.activeElement?.getAttribute('role') ?? document.activeElement?.textContent;
  await open(named('Whole Foods Market'));
  for (const label of ['Account', 'Category', 'Merchant', 'Tags']) {
    for (const leave of ['Enter', 'Escape']) {
      const row = field(label) as HTMLElement;
      row.focus();
      await dom.click(row);
      const box = document.querySelector('[role="combobox"]')!;
      expect(focused()).toBe('combobox');
      await dom.key(leave, box);
      if (label === 'Tags' && leave === 'Enter') await dom.key('Escape', box); // several can be picked
      await dom.flush();
      expect(document.activeElement === field(label) ? label : focused()).toBe(label);
    }
  }
});

describe('the offer to make a rule', () => {
  type Offer = { id: string | number; title: string; action: { onClick: () => void } };
  const offers = () => (toast.getToasts() as unknown as Offer[]).filter((x) => x.title?.startsWith('Always file'));
  // Without an id sonner only hides them.
  beforeEach(() => offers().forEach((x) => toast.dismiss(x.id)));

  test('comes after a category was changed by hand and saved, and opens the rule filled in', async () => {
    await open(named('Whole Foods Market'));
    await choose('Category', 'Entertainment');
    expect(offers()).toEqual([]);
    await save();
    expect(offers().map((x) => x.title)).toEqual(['Always file Whole Foods Market under Entertainment?']);
    await React.act(async () => { offers()[0].action.onClick(); });
    await dom.flush();
    const names = [...document.querySelectorAll('[role$="dialog"] input')].map((i) => (i as HTMLInputElement).value);
    expect(names).toContain('Whole Foods Market → Entertainment');
  });

  test('not when another field was saved, nor when there is such a rule', async () => {
    await open(named('Whole Foods Market'));
    await dom.type(input(t.fields.note), 'typed');
    await save();
    await open(named('Whole Foods Market'), (s) => s.elsewhere('createRule', {
      ledgerId: 'personal', condition: { field: 'merchant', op: 'contains', value: 'whole foods market' }, actions: [{ type: 'set_category', categoryId: 'enter' }],
    }));
    await choose('Category', 'Entertainment');
    await save();
    expect(sheets()).toHaveLength(0);
    expect(offers()).toEqual([]);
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
    expect(missing(() => field('Category'))).toBe(true);
    expect(missing(() => button(t.actions.split))).toBe(true);
    expect(missing(() => button(t.actions.refund))).toBe(true);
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
      expect(missing(() => button(t.actions.split))).toBe(true);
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
    expect(missing(() => input(t.fields.amount))).toBe(true);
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

  test('neither the type nor the category of such a purchase can be changed', async () => {
    await open(named('Furniture'), (s) => add(s, {
      merchant: 'Furniture', accountId: undefined, amount: -90, accounts: [{ accountId: 'cc', amount: -60 }, { accountId: 'chk', amount: -30 }],
    }));
    expect(missing(() => button(t.kinds.income))).toBe(true);
    expect(title()).toContain(t.kinds.expense);
    expect(missing(() => field('Category'))).toBe(true);
  });

  test('half of a transfer whose other half is gone is only read', async () => {
    const half = (x: Tx) => x.kind === 'interledger';
    const { server } = await open(half, async (s) => {
      await s.elsewhere('createInterledgerTransfer', {
        fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 100, toAmount: 134, date: '2026-05-25', time: '10:00', note: 'Rent',
      });
      // As an older file has it, whose ledger delete took the other half.
      await s.exec("DELETE FROM entries WHERE kind = 'interledger' AND ledger_id = 'family'");
    });
    expect(fields()).toContain(t.orphanHint);
    expect(fields()).toContain('Rent');
    for (const label of [t.fields.amount, t.fields.sent, t.fields.date, t.fields.note]) expect(missing(() => input(label))).toBe(true);
    // What is its own can still change.
    await dom.click(button(t.fields.reviewed));
    await save();
    expect((await server.find(half)).reviewedAt).toBeTruthy();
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

  test('a purchase is not offered as its own refund', async () => {
    await open(named('Apple'));
    await dom.click(button(t.kinds.refund));
    await dom.click(field(t.refundOf.label));
    await dom.type(document.querySelector('[role="combobox"]')!, 'Apple');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);
  });

  test('no answer to a refund: it may be booked, so ✓ sends the same again and the amount stays', async () => {
    quiet();
    const { server } = await open(named('Apple'));
    await dom.click(button(t.actions.refund));
    await dom.type(input(t.refundForm.amount), '29');
    server.breaks(() => 'lost');
    server.offline(true);
    await save();
    expect(alerts()).toBe(t.refundForm.noAnswer);
    expect(input(t.refundForm.amount).readOnly).toBe(true);
    await close();
    expect(document.body.textContent).toContain(en.form.unsaved.unsure);
    await dom.click(button(en.form.unsaved.keep));
    server.breaks(null);
    server.offline(false);
    await save();
    expect(sheets()).toHaveLength(1);
    expect((await server.state()).transactions.filter((x) => x.kind === 'refund' && x.nativeAmount === 29)).toHaveLength(1);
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

describe('privacy mode', () => {
  const hide = () => localStorage.setItem('finch.privacy', '1');

  test('hides the amount until it is asked for', async () => {
    hide();
    await open((x) => x.currency === 'JPY');
    expect(sheet().textContent).not.toContain('24.83');
    expect(sheet().innerHTML).not.toContain('3820');
    await dom.click(field(t.fields.amount));
    expect(input(t.fields.amount).value).toBe('3820');
  });

  test('hides the parts of a split, and their number stays', async () => {
    hide();
    await open(named('Apple'), async (s) => {
      const tx = await s.find(named('Apple'));
      await s.elsewhere('setTransactionSplits', { id: tx.id, splits: [{ categoryId: 'shop', amount: -100 }, { categoryId: 'enter', amount: -29 }] });
    });
    expect(sheet().textContent).toContain('Split across 2 categories');
    expect(sheet().innerHTML).not.toMatch(/100\.00|29\.00/);
    await dom.click(field(t.fields.amount));
    expect(input('Amount of part 1').value).toBe('100.00');
  });

  test('hides the amount of a refund too', async () => {
    hide();
    await open(named('Apple'));
    await dom.click(button(t.actions.refund));
    expect(sheet().innerHTML).not.toContain('129');
    await dom.click(field(t.refundForm.amount));
    expect(input(t.refundForm.amount).value).toBe('129.00');
  });
});
