// Currencies and their rates, a category's icon, the theme and single backups: what is
// sent, what is in the ledger afterwards, and what asks first.

import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import * as React from 'react';
import { ThemeProvider } from 'next-themes';
import en from '@/shared/messages/en.json';
import { AddRateDialog } from '@/components/exchange-rate-dialogs';
import { CurrencyPicker } from '@/components/form-pickers';
import { Toaster } from '@/components/ui/sonner';
import { pressMenuItem, setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { sheets, sheet, button, byId, asked, save, close, alerts, choose, search } = formTester(dom);
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
const consoleError = console.error;
afterEach(() => { setSystemTime(); console.error = consoleError; });
const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
const question = () => [...document.querySelectorAll<HTMLElement>('[role="alertdialog"]')].filter((d) => !d.closest('[data-closed]')).at(-1)!;
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent!);

// --- Currencies -----------------------------------------------------------------------

describe('picking a currency', () => {
  function Host({ hub }: { hub?: boolean }) {
    const [value, setValue] = React.useState('');
    return <CurrencyPicker label="Currency" value={value} onChange={setValue} hub={hub} />;
  }

  test('is by code, by symbol or by name; the ledger’s own come first', async () => {
    dom.setStore({ trackedCurrencies: ['JPY'], exchangeRates: [] });
    const el = await dom.render(<Host />);
    const row = () => el.querySelector('button')!;
    expect(row().textContent).toContain(en.picker.currency.placeholder);
    await dom.click(row());
    expect(options().slice(0, 2).map((o) => o.slice(0, 3))).toEqual(['JPY', 'USD']);
    expect(document.querySelector('[role="listbox"]')!.textContent).toMatch(/^Your currencies.*All other currencies/);
    expect(options().length).toBeGreaterThan(150);
    await dom.type(search(), 'swiss');
    expect(options()[0]).toStartWith('CHF');
    await dom.type(search(), '₹');
    expect(options()[0]).toStartWith('INR');
    await dom.key('Enter', search());
    expect(row().textContent).toContain('INR · Indian Rupee');
  });

  test('the dollar is left out where it would have no rate of its own', async () => {
    dom.setStore();
    const el = await dom.render(<Host hub={false} />);
    await dom.click(el.querySelector('button')!);
    expect(options().some((o) => o.startsWith('USD'))).toBe(false);
  });
});

describe('adding a rate', () => {
  const t = en.exchangeRates;
  function Host({ currency }: { currency?: string }) {
    const [open, setOpen] = React.useState(true);
    return <AddRateDialog open={open} onOpenChange={setOpen} currency={currency} />;
  }
  async function start(currency?: string, prepare?: (s: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) {
    const server = await ledgerServer(dom);
    await prepare?.(server);
    await server.load();
    await dom.render(<Host currency={currency} />);
    const rate = async (code: string, date = '2026-12-22') => (await server.state()).exchangeRates.find((r) => r.currency === code && r.date === date);
    return { server, rate };
  }
  const box = () => byId('rate-value') as HTMLInputElement;
  const turn = () => dom.click(button(t.dialog.turn, sheet()));

  test('in either direction it is stored as dollars per unit, as one typed by hand', async () => {
    const a = await start('THB');
    if (box().getAttribute('aria-label') !== '1 THB = ? USD') await turn();
    await dom.type(box(), '0.03');
    expect(sheet().textContent).toContain('1 USD = 33.3333 THB');
    await save();
    expect(await a.rate('THB')).toMatchObject({ rate: 0.03, source: 'manual' });
    expect((await a.server.state()).trackedCurrencies).toContain('THB');
    expect(sheets()).toHaveLength(0);

    const b = await start('THB');
    if (box().getAttribute('aria-label') !== '1 USD = ? THB') await turn();
    await dom.type(box(), '40');
    await save();
    expect(await b.rate('THB')).toMatchObject({ rate: 0.025, source: 'manual' });
  });

  test('turning it round keeps what was typed exactly, also there and back', async () => {
    const { rate } = await start('KRW');
    if (box().getAttribute('aria-label') !== '1 KRW = ? USD') await turn();
    await dom.type(box(), '0.00073');
    await turn();
    expect(box().value).toBe('1369.86');
    await save();
    expect((await rate('KRW'))!.rate).toBe(0.00073);
  });

  test('against a ledger whose base isn’t the dollar it goes through the base’s rate of that day', async () => {
    const { rate } = await start('THB', async (s) => {
      await s.exec("UPDATE ledgers SET base_currency = 'EUR' WHERE id = 'personal'");
      await s.elsewhere('setExchangeRate', { date: '2026-12-22', currency: 'EUR', rate: 1.2 });
    });
    if (box().getAttribute('aria-label') !== '1 EUR = ? THB') await turn();
    await dom.type(box(), '40');
    await save();
    expect((await rate('THB'))!.rate).toBeCloseTo(0.03, 10);
  });

  test('a day that has one asks before it is replaced', async () => {
    const { server, rate } = await start('THB', (s) => s.elsewhere('setExchangeRate', { date: '2026-12-22', currency: 'THB', rate: 0.02, source: 'ECB' }));
    if (box().getAttribute('aria-label') !== '1 THB = ? USD') await turn();
    await dom.type(box(), '0.03');
    expect(sheet().textContent).toContain(t.dialog.replaces);
    await save();
    expect(question().textContent).toContain('Replace the THB rate for 2026-12-22?');
    await dom.click(button(en.common.cancel, question()));
    expect(server.writes).toEqual([]);
    expect(box().value).toBe('0.03');
    await save();
    await dom.click(button(t.replaceConfirm.confirm, question()));
    expect(await rate('THB')).toMatchObject({ rate: 0.03, source: 'manual' });
    expect((await server.state()).exchangeRates.filter((r) => r.currency === 'THB')).toHaveLength(1);
  });

  test('a currency and a rate above zero are needed, and typing is asked about on closing', async () => {
    const { server } = await start();
    await save();
    expect(alerts()).toContain(t.currencyError);
    await choose(t.dialog.currency, 'Thai');
    await dom.type(box(), '0');
    await save();
    expect(sheet().textContent).toContain(t.rateError);
    expect(server.writes).toEqual([]);
    await close();
    expect(asked()).toBe(true);
  });

  test('a refused save keeps the form and says why', async () => {
    console.error = () => {};
    const { server, rate } = await start('THB');
    await dom.type(box(), '30');
    server.breaks(() => 'refused');
    await save();
    expect(alerts()).toContain('Refused by the test');
    expect(box().value).toBe('30');
    expect(await rate('THB')).toBeUndefined();
  });
});

describe('automatic rates', () => {
  const t = en.exchangeRates.auto;
  async function page(status: object, answer?: (init: RequestInit) => Response) {
    dom.serve((path, init) => (path !== 'rates' ? undefined : init?.method === 'GET' ? Response.json(status) : answer?.(init!)));
    dom.setStore({ trackedCurrencies: ['CHF', 'EUR'], exchangeRates: [{ date: '2026-12-22', currency: 'EUR', rate: 1.1, source: 'ECB' }] });
    const { default: Page } = await import('@/app/(main)/settings/currencies/page');
    return dom.render(<><Page /><Toaster /></>);
  }
  const sw = (el: ParentNode) => el.querySelector<HTMLElement>(`[role="switch"][aria-label="${t.label}"]`)!;

  test('where finch may not fetch, both controls are off and it says so', async () => {
    const el = await page({ allowed: false, auto: true, lastUpdated: null, lastFailed: null, held: [] });
    expect(sw(el).getAttribute('aria-checked')).toBe('false');
    expect(sw(el).getAttribute('aria-disabled') ?? String((sw(el) as HTMLButtonElement).disabled)).toBe('true');
    expect((button(t.refreshButton, el) as HTMLButtonElement).disabled).toBe(true);
    expect(el.textContent).toContain(t.notAllowed);
  });

  test('a rate held back is named when the page opens, without pressing Refresh now', async () => {
    const el = await page({ allowed: true, auto: true, lastUpdated: null, lastFailed: null, held: ['CHF', 'EUR', 'THB'] }); // THB isn't on
    await dom.flush();
    expect(el.querySelector('[role="status"]')!.textContent).toBe(
      "Didn't use the new rates for CHF, EUR: they are too far from the last ones. If they are right, type them in yourself.",
    );
  });

  test('the word about a rate held back goes once the right one is typed in', async () => {
    const status = { allowed: true, auto: true, lastUpdated: null, lastFailed: null, held: ['EUR'] };
    const el = await page(status);
    await dom.flush();
    const said = () => el.querySelector('[role="status"]')!.textContent;
    expect(said()).toContain('EUR');
    status.held = [];
    const { useFinanceStore } = await import('@/lib/store');
    await act(async () => { await useFinanceStore.getState().setExchangeRate({ date: '2026-12-23', currency: 'EUR', rate: 1.2, source: 'manual' }); });
    await dom.flush();
    expect(said()).toBe('');
  });

  test('a switch the server didn’t take goes back, with a word', async () => {
    const el = await page({ allowed: true, auto: true, lastUpdated: null, lastFailed: null, held: [] }, () => Response.json({ error: { message: 'No' } }, { status: 500 }));
    await dom.click(sw(el));
    await dom.flush();
    expect(sw(el).getAttribute('aria-checked')).toBe('true');
    expect(document.querySelectorAll('[data-sonner-toast]').length).toBeGreaterThan(0);
  });

  test('switching on a currency without a rate fetches it, after the switch was saved', async () => {
    const asks: string[] = [];
    const el = await page({ allowed: true, auto: true, lastUpdated: null, lastFailed: null, held: [] }, (init) => {
      asks.push(`${init.method} ${init.body} after ${dom.calls.filter((c) => c.action === 'setTrackedCurrencies').length}`);
      return Response.json({ result: { kind: 'done', written: 1, same: 0, kept: 0, held: [], missing: [] }, status: { allowed: true, auto: true, lastUpdated: null, lastFailed: null, held: [] } });
    });
    await dom.type(el.querySelector('input')!, 'THB');
    await dom.click(el.querySelector('[aria-label="Use THB"]')!);
    await dom.flush();
    expect(asks).toEqual(['POST {"force":true} after 1']);
    // One with a rate, or switched off, isn't fetched.
    await dom.click(el.querySelector('[aria-label="Use THB"]')!);
    await dom.flush();
    expect(asks).toHaveLength(1);
  });
});

// --- A category's icon ------------------------------------------------------------------

describe('a category’s icon and colour', () => {
  const t = en.categories.dialog;
  const dialog = () => [...document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"]')].filter((d) => !d.closest('[data-closed]') && !d.hasAttribute('data-closed'))[0];
  const iconBox = () => [...dialog().querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith(`${t.icon}: `))!;
  async function edit(name: string, prepare?: (s: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) {
    const server = await ledgerServer(dom);
    await prepare?.(server);
    await server.load();
    const { default: Page } = await import('@/app/(main)/categories/page');
    const el = await dom.render(<Page />);
    await dom.type(el.querySelector('input')!, name);
    await pressMenuItem(dom, el, `Actions for ${name}`, en.common.edit);
    const patch = () => (dom.calls.filter((c) => c.action === 'updateCategory').at(-1)?.args as { patch: object } | undefined)?.patch;
    const ok = () => dom.click(button(en.common.save, dialog()));
    return { server, patch, ok };
  }
  const tea = (s: Awaited<ReturnType<typeof ledgerServer>>) => s.elsewhere('createCategory', { ledgerId: 'personal', name: 'Tea', type: 'expense', parentId: 'food' });
  const stored = async (s: Awaited<ReturnType<typeof ledgerServer>>) => (await s.state()).categories.find((c) => /tea$/i.test(c.name))!;

  test('renaming one that has its parent’s sends the name only, so it goes on following it', async () => {
    const { server, patch, ok } = await edit('Tea', tea);
    expect(iconBox().getAttribute('aria-label')).toBe(`${t.icon}: ${t.sameAsParent}`);
    await dom.type(dialog().querySelector('input')!, 'Green tea');
    await ok();
    expect(patch()).toEqual({ name: 'Green tea' });
    expect(await stored(server)).toMatchObject({ icon: null, color: null });
  });

  test('an icon is found by its name, and “Same as parent” takes it off again', async () => {
    const { server, patch, ok } = await edit('Tea', tea);
    await dom.click(iconBox());
    const grid = () => [...document.querySelectorAll<HTMLElement>(`[aria-label="${t.iconSearch}"]`)].at(-1)!;
    await dom.type(grid(), 'coffee');
    await dom.click([...document.querySelectorAll('button[aria-label="Coffee"]')].at(-1)!);
    expect(iconBox().getAttribute('aria-label')).toBe(`${t.icon}: Coffee`);
    await ok();
    expect(patch()).toEqual({ icon: 'cup' });
    expect((await stored(server)).icon).toBe('cup');

    const again = await edit('Tea', async (s) => { await tea(s); await s.elsewhere('updateCategory', { id: (await stored(s)).id, patch: { icon: 'cup' } }); });
    await dom.click(iconBox());
    await dom.click([...document.querySelectorAll('button[aria-pressed]')].findLast((b) => b.textContent === t.sameAsParent && b.className.includes('min-h-11'))!);
    await again.ok();
    expect(again.patch()).toEqual({ icon: null });
  });

  test('saved untouched, nothing is sent', async () => {
    const { server, ok } = await edit('Tea', tea);
    await ok();
    expect(server.writes).toEqual([]);
  });
});

// --- Theme ----------------------------------------------------------------------------------

test('the theme follows another tab, and choosing one changes it at once', async () => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) });
  dom.setStore();
  const { default: Page } = await import('@/app/(main)/settings/appearance/page');
  const el = await dom.render(<ThemeProvider attribute="class" defaultTheme="light" enableSystem><Page /></ThemeProvider>);
  const box = () => el.querySelector(`[role="combobox"][aria-label="${en.settings.appearance.theme}"]`)!;
  await act(() => { window.dispatchEvent(new window.StorageEvent('storage', { key: 'theme', newValue: 'dark' })); });
  expect(box().textContent).toBe('Dark');
  expect(document.documentElement.className).toBe('dark');
  await dom.click(box());
  expect(options()).toEqual(['Light', 'Dark', 'Same as device']);
  const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Same as device')!;
  await act(() => { option.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })); });
  await dom.click(option);
  expect(box().textContent).toBe('Same as device');
  expect(window.localStorage.getItem('theme')).toBe('system');
  expect(document.documentElement.className).toBe('light');
  document.documentElement.className = '';
});

// --- One backup -------------------------------------------------------------------------------

describe('the daily copy to iCloud Drive', () => {
  const t = en.settings.backups.outside;
  const HOUR = 3_600_000;
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
  async function page(outsideCopy: unknown) {
    dom.serve((path) => (path === 'backups' ? Response.json({ backups: [], failedAt: null, outsideCopy }) : undefined));
    dom.setStore();
    const { default: Page } = await import('@/app/(main)/settings/backups/page');
    const el = await dom.render(<Page />);
    return { text: el.textContent!, warnings: [...el.querySelectorAll('[role="status"]')].map((w) => w.textContent!) };
  }
  const said = (iso: string) => new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });

  test('without a job that reports one, nothing is said of it', async () => {
    for (const none of [null, undefined]) {
      const { text, warnings } = await page(none);
      expect([text.includes('iCloud'), warnings]).toEqual([false, []]);
    }
  });

  test('its time, and no warning until it is more than two days old', async () => {
    for (const [hours, old] of [[1, false], [47, false], [49, true]] as const) {
      const at = ago(hours);
      const { text, warnings } = await page({ lastGoodAt: at, failedAt: null });
      expect(text).toContain(`${t.row}${said(at)}`);
      expect([hours, warnings]).toEqual([hours, old ? [t.old.replace('{date}', said(at))] : []]);
    }
  });

  test('a page left open reads it again when it is looked at, and never calls one old that it read when it was new', async () => {
    const first = ago(1);
    let copy: unknown = { lastGoodAt: first, failedAt: null };
    let reads = 0;
    dom.serve((path) => {
      if (path !== 'backups') return undefined;
      reads += 1;
      return Response.json({ backups: [], failedAt: null, outsideCopy: copy });
    });
    dom.setStore();
    const { default: Page } = await import('@/app/(main)/settings/backups/page');
    const el = await dom.render(<Page />);
    const warnings = () => [...el.querySelectorAll('[role="status"]')].map((w) => w.textContent!);
    const look = () => act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); await Bun.sleep(20); });
    // Two days later, with a copy made every day.
    setSystemTime(new Date(Date.now() + 49 * HOUR));
    copy = { lastGoodAt: ago(2), failedAt: null };
    await dom.rerender(<Page />);
    expect(warnings()).toEqual([]);
    const before = reads;
    await look();
    expect(reads).toBe(before + 1);
    expect(el.textContent).toContain(`${t.row}${said(ago(2))}`);
    expect(warnings()).toEqual([]);
    // One that failed meanwhile is said, and so is one that really is old.
    copy = { lastGoodAt: ago(2), failedAt: ago(1) };
    await look();
    expect(warnings()).toEqual([t.failed.replace('{date}', said(ago(1)))]);
    copy = { lastGoodAt: first, failedAt: null };
    await look();
    expect(warnings()).toEqual([t.old.replace('{date}', said(first))]);
  });

  test('a failure is said, once, whatever the age of the last good one', async () => {
    const failed = ago(1);
    for (const lastGoodAt of [ago(25), ago(80), null]) {
      const { text, warnings } = await page({ lastGoodAt, failedAt: failed });
      expect(text).toContain(`${t.row}${lastGoodAt ? said(lastGoodAt) : t.none}`);
      expect(warnings).toEqual([t.failed.replace('{date}', said(failed))]);
    }
  });
});

describe('one backup', () => {
  const t = en.settings.backups;
  const file = (name: string, kept = false) => ({ path: `/b/${name}`, name, size: 2048, createdAt: '2026-12-20T10:00:00Z', kept });
  async function page(kept: boolean, refuse = false, beforeUpdate = false) {
    let there = [{ ...file('finch 1.finch.bak', kept), ...(beforeUpdate && { beforeUpdate: true }) }];
    const asked: string[] = [];
    dom.serve((path, init) => {
      if (path === 'backups') return Response.json({ backups: there });
      if (!path.startsWith('backups/')) return undefined;
      asked.push(`${init?.method ?? 'GET'} ${path}`);
      if (refuse) return Response.json({ error: { message: 'Gone' } }, { status: 404 });
      if (init?.method === 'DELETE') { there = []; return Response.json({ ok: true }); }
      return new Response(new Uint8Array([1, 2, 3]));
    });
    dom.setStore();
    const { default: Page } = await import('@/app/(main)/settings/backups/page');
    const el = await dom.render(<><Page /><Toaster /></>);
    const actions = [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Actions for the backup of'))!.getAttribute('aria-label')!;
    return { el, asked, menu: (item: string) => pressMenuItem(dom, el, actions, item) };
  }

  test('is deleted only after asking; a kept copy says that it may be the only one', async () => {
    for (const kept of [false, true]) {
      const { el, asked, menu } = await page(kept);
      await menu(en.common.delete);
      expect(question().textContent!.includes('may be the only one')).toBe(kept);
      await dom.click(button(en.common.cancel, question()));
      expect(asked).toEqual([]);
      await menu(en.common.delete);
      await dom.click(button(en.common.delete, question()));
      expect(asked).toEqual(['DELETE backups/finch%201.finch.bak']);
      expect(el.textContent).toContain(t.restore.none);
    }
  });

  test('one made before an update says that, and not that it stays until it is deleted', async () => {
    const { el, menu } = await page(true, false, true);
    expect(el.textContent).toContain('2.0 KB · before an update');
    expect(el.textContent).not.toContain('2.0 KB · kept copy');
    await menu(en.common.delete);
    expect(question().textContent).toContain('was made before an update of finch, and may be the only one of how things were then');
    expect(question().textContent).not.toContain('until you delete it');
    const zh = (await import('@/shared/messages/zh-CN.json')).default.settings.backups;
    expect(zh.restore.beforeUpdate).toBe('更新前');
    expect(zh.delete.beforeUpdateDescription).toContain('更新前');
    expect(zh.delete.beforeUpdateDescription).not.toContain('一直保留');
    expect(zh.retention.hint).toContain('只保留最近三份');
  });

  test('one that couldn’t be deleted says so', async () => {
    const { menu } = await page(false, true);
    await menu(en.common.delete);
    await dom.click(button(en.common.delete, question()));
    await dom.flush();
    expect([...document.querySelectorAll('[data-sonner-toast]')].map((x) => x.textContent).join()).toContain('Gone');
    expect(document.body.textContent).not.toContain(t.delete.success);
  });

  test('is downloaded under a name that can be imported', async () => {
    const { asked, menu } = await page(false);
    const names: string[] = [];
    const press = spyOn(window.HTMLElement.prototype, 'click').mockImplementation(function (this: HTMLElement) { names.push((this as HTMLAnchorElement).download); });
    try {
      await menu(en.common.download);
      await dom.flush();
      await dom.flush();
    } finally {
      press.mockRestore();
    }
    expect(asked).toEqual(['GET backups/finch%201.finch.bak']);
    expect(names).toEqual(['finch 1.finch']);
  });
});

test('the name of a category, tag or merchant is a field with that name', async () => {
  const pages = [
    [await import('@/app/(main)/categories/page'), en.categories.dialog.name],
    [await import('@/app/(main)/tags/page'), en.tags.createDialog.name],
    [await import('@/app/(main)/merchants/page'), en.merchants.createDialog.name],
  ] as const;
  for (const [{ default: Page }, label] of pages) {
    dom.setStore({
      tags: [{ id: 'biz', ledgerId: 'personal', name: 'Thing', color: null }], counterparties: [{ id: 'm', name: 'Thing', verified: true }],
      categories: [{ id: 'c', ledgerId: 'personal', parentId: null, name: 'Thing', type: 'expense', icon: null, color: null }],
    });
    const el = await dom.render(<Page />);
    await pressMenuItem(dom, el, 'Actions for Thing', en.common.edit);
    const name = document.querySelector<HTMLInputElement>('[data-slot="dialog-content"] input')!;
    expect(name.value).toBe('Thing');
    expect(document.querySelector(`label[for="${name.id}"]`)?.textContent).toBe(label);
  }
});
