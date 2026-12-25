// Numbers typed the way a person types them, one key at a time: every field reads what it
// holds on each key, so "1,234" is read as "1,23" on the way.

import { expect, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { AccountHoldings } from '@/components/account-holdings';
import { useAddExpense } from '@/components/add-expense-dialog';
import { AddRateDialog } from '@/components/exchange-rate-dialogs';
import { RuleBuilderDialog } from '@/components/rule-builder-dialog';
import { FormNumberRow } from '@/components/ui/form-row';
import { Tag } from '@/components/icons';
import { cleanAmount } from '@/lib/number-text';
import { pressMenuItem, setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { input, choose, save } = formTester(dom);

/** Press each key in turn, after what the field then shows. */
async function keys(field: () => HTMLInputElement, text: string) {
  await dom.type(field(), '');
  for (const key of text) await dom.type(field(), field().value + key);
}
const byId = (id: string) => document.getElementById(id) as HTMLInputElement;
const named = (name: string, root: ParentNode = document) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name)!;

function Opener() {
  const { openAddExpense } = useAddExpense();
  return <button type="button" onClick={() => openAddExpense({ type: 'expense' })}>open</button>;
}

for (const [typed, booked] of [['10,50', -10.5], ['1,234', -1234], ['1,234.50', -1234.5], ['1.234,50', -1234.5], ['10.50,', -10.5], ['1,234,56', -1234.56], ['1.234.567,89', -1234567.89], ['1,2,50', -1.25]] as const) {
  test(`adding a transaction: ${typed} books ${booked}, and the field shows what was typed`, async () => {
    const server = await ledgerServer(dom);
    await server.load();
    const before = new Set((await server.state()).transactions.map((x) => x.id));
    const page = await dom.render(<Opener />);
    await dom.click(page.querySelector('button')!);
    await keys(() => input(en.add.fields.amount), typed);
    expect(input(en.add.fields.amount).value).toBe(typed);
    await choose('Account', 'Checking');
    await save();
    expect((await server.state()).transactions.filter((x) => !before.has(x.id)).map((x) => x.nativeAmount)).toEqual([booked]);
  });
}

test('an exchange rate: 1,234 is a little over one', async () => {
  dom.setStore({ exchangeRates: [] });
  await dom.render(<AddRateDialog open onOpenChange={() => {}} currency="EUR" />);
  await keys(() => byId('rate-value'), '1,234');
  expect(byId('rate-value').value).toBe('1,234');
  await save();
  const sent = dom.calls.find((c) => c.action === 'setExchangeRate')!.args as { rate: number };
  expect([sent.rate, 1 / sent.rate].map((n) => Number(n.toFixed(6)))).toContain(1.234);
});

const holding = { id: 'h1', ledgerId: 'personal', accountId: 'chk', symbol: 'VTI', name: null, shares: 1, costBasis: 10, currency: 'USD', lastPrice: 12, lastPriceDate: '2026-12-01', notes: null };

test('holdings: shares, cost and price take a comma', async () => {
  dom.setStore({ holdings: [holding] });
  const t = en.holdings;
  await dom.render(<AccountHoldings accountId="chk" ledgerId="personal" accountCurrency="USD" />);
  await dom.click(named(t.addButton));
  await dom.type(byId('h-symbol'), 'BND');
  await keys(() => byId('h-shares'), '2,5');
  await keys(() => byId('h-cost'), '1,234');
  await keys(() => byId('h-price'), '10,50');
  await dom.click(named(t.addDialog.addButton, document.querySelector('[role="dialog"]')!));
  expect(dom.calls.find((c) => c.action === 'createHolding')!.args).toMatchObject({ shares: 2.5, costBasis: 1234, lastPrice: 10.5 });
});

test('a rule: its amount takes a comma and a minus', async () => {
  dom.setStore({ rules: [] });
  await dom.render(<RuleBuilderDialog rule={null} open onClose={() => {}} prefill={{ name: 'Small', leaves: [{ field: 'amount', op: 'lt', value: 0 }], actions: [{ type: 'mark_reviewed' }] }} />);
  const amount = () => document.querySelector<HTMLInputElement>('input[inputmode="text"]')!;
  await keys(amount, '-10,50');
  expect(amount().value).toBe('-10,50');
  await dom.click(named(en.ruleBuilder.footer.createRule));
  expect(JSON.stringify(dom.calls.find((c) => c.action === 'createRule')!.args)).toContain('"value":-10.5');
});

test('a rule: an amount left empty shows the 0 it is saved as', async () => {
  dom.setStore({ rules: [] });
  await dom.render(<RuleBuilderDialog rule={null} open onClose={() => {}} prefill={{ name: 'Small', leaves: [{ field: 'amount', op: 'gt', value: 10 }], actions: [{ type: 'mark_reviewed' }] }} />);
  const amount = document.querySelector<HTMLInputElement>('input[inputmode="text"]')!;
  for (const left of ['', '-']) {
    await React.act(async () => { amount.focus(); });
    await dom.type(amount, left);
    expect(amount.value).toBe(left);
    await React.act(async () => { amount.blur(); });
    expect(amount.value).toBe('0');
  }
  await React.act(async () => { amount.focus(); });
  await keys(() => amount, '10,50');
  await React.act(async () => { amount.blur(); });
  expect(amount.value).toBe('10,50');
});

test('a rule: in a share of a split, one comma is always the decimal sign', async () => {
  dom.setStore({ rules: [] });
  const splits = [{ categoryId: 'food', fraction: 0.5 }, { categoryId: 'fun', fraction: 0.5 }];
  await dom.render(<RuleBuilderDialog rule={null} open onClose={() => {}} prefill={{ name: 'Shared', leaves: [{ field: 'amount', op: 'lt', value: 0 }], actions: [{ type: 'split', splits }] }} />);
  const share = (i: number) => document.querySelectorAll<HTMLInputElement>(`input[aria-label="${en.ruleBuilder.split.shareAria}"]`)[i];
  await keys(() => share(0), '33,333');
  expect(share(0).value).toBe('33,333');
  await keys(() => share(1), '66,667');
  await dom.click(named(en.ruleBuilder.footer.createRule));
  const sent = JSON.stringify(dom.calls.find((c) => c.action === 'createRule')!.args);
  expect([...sent.matchAll(/"fraction":([\d.]+)/g)].map((m) => Number(m[1]).toFixed(2))).toEqual(['0.33', '0.67']);
});

test('reconciling: a missing transaction takes a comma', async () => {
  dom.setStore({
    accounts: [{
      id: 'chk', ledgerId: 'personal', name: 'Checking', currency: 'USD', type: 'savings', color: null, groupId: null, balance: 100,
      openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
      lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null,
    }],
  });
  const { default: Layout } = await import('@/app/(main)/accounts/layout');
  const { default: Page } = await import('@/app/(main)/accounts/[id]/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: '/accounts/chk', params: { id: 'chk' } });
  const t = en.accounts.detail.reconcileCard;
  await pressMenuItem(dom, el, 'Actions for Checking', en.accounts.detail.reconcile);
  await dom.click(named(t.addMissing));
  await dom.type(el.querySelector(`input[aria-label="${t.merchant}"]`)!, 'Bank fee');
  await keys(() => el.querySelector<HTMLInputElement>(`input[aria-label="${t.amountAria.replace('{currency}', 'USD')}"]`)!, '10,50');
  await dom.click([...el.querySelectorAll('button')].find((b) => b.textContent === t.addButton)!);
  expect(JSON.stringify(dom.calls.find((c) => c.action === 'addTransaction')!.args)).toContain('"amount":-10.5');
});

test('a figure put in by the form replaces what was typed', async () => {
  function Field() {
    const [value, setValue] = React.useState('');
    return (
      <>
        <FormNumberRow id="n" icon={Tag} label="n" value={value} read={cleanAmount} onValue={setValue} />
        <button type="button" onClick={() => setValue('7.00')}>convert</button>
        <output>{value}</output>
      </>
    );
  }
  dom.setStore();
  const el = await dom.render(<Field />);
  await keys(() => byId('n'), '1,234');
  expect([byId('n').value, el.querySelector('output')!.textContent]).toEqual(['1,234', '1234']);
  await dom.click(named('convert'));
  expect(byId('n').value).toBe('7.00');
  // Without a comma the field shows what it takes, as it always did.
  await keys(() => byId('n'), '1.2.3x');
  expect(byId('n').value).toBe('1.23');
});
