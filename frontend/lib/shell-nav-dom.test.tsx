// Phone and desktop navigation: every page in the sidebar can be reached by
// tapping on a phone, the bar is fixed, and the sidebar remembers its state.

import { test, expect } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { makeTx, setupDom } from './dom.fixtures';
import { SIDEBAR_LEDGER_TABS, SIDEBAR_TABS, phoneTabFor } from '@/components/nav-tabs';

const dom = setupDom();

const hrefs = (el: ParentNode) => [...el.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!);

async function drawShell(pathname: string, page: React.ReactNode = null) {
  const { default: MainLayout } = await import('@/app/(main)/layout');
  const el = await dom.render(<MainLayout>{page}</MainLayout>, { pathname });
  return {
    el,
    bar: [...el.querySelectorAll('nav')].find((n) => n.className.includes('md:hidden'))!,
    sidebar: el.querySelector('aside')!,
  };
}

test('phone tabs are Accounts, Budgets, Scheduled, Insights and Settings, whatever an older bottom bar was set to', async () => {
  dom.setStore({ mobileTabIds: ['activity', 'insights'] });
  const { bar } = await drawShell('/accounts');
  expect([...bar.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Accounts', 'Budgets', 'Scheduled', 'Insights', 'Settings']);
  expect(bar.querySelector('[aria-current="page"]')!.textContent).toBe('Accounts');
  // The stored choice is left alone: nothing was written back.
  expect(dom.calls).toEqual([]);
});

test('on a phone every page in the desktop sidebar is reached by tapping', async () => {
  // Pending is reached from Activity's "To confirm", so with something to confirm.
  dom.setStore({ transactions: [makeTx({ pending: true })] });
  const pages: Record<string, () => Promise<{ default: React.ComponentType }>> = {
    // These keep the list in the section's layout, beside whatever is open.
    '/accounts': async () => {
      const { default: Layout } = await import('@/app/(main)/accounts/layout');
      return { default: () => <Layout>{null}</Layout> };
    },
    '/budgets': async () => {
      const { default: Layout } = await import('@/app/(main)/budgets/layout');
      return { default: () => <Layout>{null}</Layout> };
    },
    '/scheduled': async () => {
      const { default: Layout } = await import('@/app/(main)/scheduled/layout');
      return { default: () => <Layout>{null}</Layout> };
    },
    '/insights': () => import('@/app/(main)/insights/page'),
    '/settings': () => import('@/app/(main)/settings/page'),
    '/activity': () => import('@/app/(main)/activity/page'),
  };
  // Follow links from the tab bar, through the pages, leaving out the sidebar.
  const found = new Set<string>();
  const queue = hrefs((await drawShell('/accounts')).bar);
  while (queue.length) {
    const href = queue.shift()!;
    if (found.has(href)) continue;
    found.add(href);
    if (!pages[href]) continue;
    const Page = (await pages[href]()).default;
    queue.push(...hrefs(await dom.render(<Page />, { pathname: href })));
  }
  for (const tab of [...SIDEBAR_TABS, ...SIDEBAR_LEDGER_TABS]) expect([...found]).toContain(tab.path);
});

test('a page inside a tab keeps that tab lit', () => {
  expect(phoneTabFor('/')).toBe('accounts');
  expect(phoneTabFor('/accounts/chk')).toBe('accounts');
  expect(phoneTabFor('/activity')).toBe('accounts');
  expect(phoneTabFor('/pending')).toBe('accounts');
  expect(phoneTabFor('/budgets/b1')).toBe('budgets');
  expect(phoneTabFor('/settings/ledgers')).toBe('settings');
  for (const id of ['categories', 'tags', 'merchants', 'rules']) expect(phoneTabFor(`/${id}`)).toBe('settings');
});

test('the floating + is on every tab but Settings, as on iOS', async () => {
  dom.setStore();
  const fab = async (pathname: string) =>
    [...(await drawShell(pathname)).el.querySelectorAll('button.fixed')]
      .filter((b) => b.getAttribute('aria-label') === en.shell.addExpense).length;
  expect(await fab('/accounts')).toBe(1);
  expect(await fab('/activity')).toBe(1);
  expect(await fab('/settings/backups')).toBe(0);
  expect(await fab('/tags')).toBe(0);
});

test('a phone page header: ledger switcher on a tab, back on a page inside one, one title', async () => {
  dom.setStore();
  const { ScreenHeader } = await import('@/components/ui/screen-header');
  const tab = await dom.render(<ScreenHeader title="Accounts" />);
  expect(tab.querySelector('button')!.getAttribute('aria-label')).toBe('Switch ledger, now Personal');
  expect(tab.querySelectorAll('h1')).toHaveLength(1);
  const inside = await dom.render(<ScreenHeader title="Activity" back backHref="/accounts" />);
  expect(inside.querySelector('button')!.getAttribute('aria-label')).toBe(en.shell.goBack);
});

test('the sidebar remembers that it was collapsed', async () => {
  dom.setStore();
  const first = await drawShell('/accounts');
  const toggle = first.sidebar.querySelector('button')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await dom.click(toggle);
  expect(first.sidebar.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');

  const again = await drawShell('/budgets');
  expect(again.sidebar.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
  // Collapsed, its links still have their names.
  expect(again.sidebar.querySelector('a[href="/rules"]')!.textContent).toBe('Rules');
});
