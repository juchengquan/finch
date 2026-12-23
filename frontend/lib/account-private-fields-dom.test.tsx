// With amounts hidden, the account page's own fields don't give the balance away.

import { beforeEach, expect, test } from 'bun:test';
import en from '@/shared/messages/en.json';
import { pressMenuItem, setupDom } from './dom.fixtures';

const dom = setupDom();
const t = en.accounts.detail;
const HIDDEN = en.txn.hiddenAmount;
beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});

async function open() {
  localStorage.setItem('finch.privacy', '1');
  dom.setStore();
  const { useFinanceStore } = await import('@/lib/store');
  const [checking, savings] = useFinanceStore.getState().accounts;
  dom.setStore({ accounts: [{ ...checking, balance: 4321, openingBalance: 4321 }, savings] });
  const { default: AccountPage } = await import('@/app/(main)/accounts/[id]/page');
  return dom.render(<AccountPage />, { pathname: '/accounts/chk', params: { id: 'chk' } });
}
const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`);
const everything = () => document.body.textContent + [...document.querySelectorAll('input')].map((i) => i.value).join();
const hidden = () => [...document.querySelectorAll('button')].filter((b) => b.textContent!.includes(HIDDEN));

for (const [action, id] of [[t.adjustBalance, 'adjust-target'], [t.reconcile, 'recon-balance'], [t.openingBalance, 'opening-amount']]) {
  test(`${action}: the figure is behind a press, and can then be changed, also below zero`, async () => {
    const page = await open();
    await pressMenuItem(dom, page, 'Actions for Checking', action);
    expect(field(id)).toBeNull();
    expect(everything()).not.toMatch(/4,?321/);
    await dom.click(hidden()[0]);
    expect([field(id)!.value, field(id)!.inputMode]).toEqual(['4321', 'text']);
    await dom.type(field(id)!, '-70.5');
    expect(field(id)!.value).toBe('-70.5');
  });
}

for (const [button, id, figure] of [['editAria', 'he-cost', '87.25'], ['updatePriceAria', 'hp-price', '93.5']] as const) {
  test(`a holding (${id}): its figure is behind a press`, async () => {
    localStorage.setItem('finch.privacy', '1');
    dom.setStore({ holdings: [{ id: 'h1', ledgerId: 'personal', accountId: 'chk', symbol: 'VTI', name: null, shares: 3, costBasis: 87.25, currency: 'USD', lastPrice: 93.5, lastPriceDate: '2026-12-01', sortOrder: 0 }] } as never);
    const { AccountHoldings } = await import('@/components/account-holdings');
    const page = await dom.render(<AccountHoldings accountId="chk" ledgerId="personal" accountCurrency="USD" />);
    const label = en.holdings[button].replace('{symbol}', 'VTI');
    await dom.click([...page.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label)!);
    expect(field(id)).toBeNull();
    expect(everything()).not.toContain(figure);
    await dom.click(hidden()[0]);
    expect(field(id)!.value).toBe(figure);
  });
}
