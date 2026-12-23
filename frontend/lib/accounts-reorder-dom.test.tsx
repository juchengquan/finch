// Putting the accounts in order: what is saved, and when.

import { expect, test } from 'bun:test';
import * as React from 'react';
import { AccountsReorder } from '@/components/accounts-reorder';
import en from '@/shared/messages/en.json';
import { setupDom } from './dom.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();

/** The first account that can go down inside its group is moved there. */
async function moved() {
  const server = await ledgerServer(dom);
  await server.load();
  const page = await dom.render(<AccountsReorder ledgerId="personal" />);
  const titles = () => [...page.querySelectorAll('[data-move$=" 1"]')].map((b) => b.getAttribute('data-move'));
  const before = titles();
  const down = [...page.querySelectorAll('[data-move$=" 1"]')].find((b) => b.getAttribute('aria-label')!.endsWith('down') && b.closest('li, [data-slot]') && b.getAttribute('aria-disabled') !== 'true')!;
  const id = down.getAttribute('data-move')!.split(' ')[0];
  await dom.click(down);
  expect(titles()).not.toEqual(before);
  const place = async () => (await server.state()).accounts.map((a) => a.id).indexOf(id) + (await server.state()).accountGroups.map((g) => g.id).indexOf(id);
  return { server, was: await place(), place };
}
const hide = (state: string) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new window.Event('visibilitychange') as unknown as Event);
};

test('nothing is written while rows move; Done writes it once', async () => {
  const { server, was, place } = await moved();
  expect(server.writes).toEqual([]);
  await dom.rerender(<p>{en.common.done}</p>);
  await dom.flush();
  expect(server.writes).toEqual(['setAccountOrder']);
  expect(await place()).toBe(was + 1);
});

test('hidden, reloaded or closed before Done, it is saved too, once, in a request that outlives the page', async () => {
  const { server, was, place } = await moved();
  const sent: (boolean | undefined)[] = [];
  const stubbed = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) => { if (init?.body) sent.push(init.keepalive); return stubbed(url, init); }) as typeof fetch;
  try {
    await React.act(async () => {
      window.dispatchEvent(new window.Event('pagehide'));
      hide('hidden');
    });
    await dom.flush();
  } finally {
    globalThis.fetch = stubbed;
    hide('visible');
  }
  expect([server.writes, sent]).toEqual([['setAccountOrder'], [true]]);
  expect(await place()).toBe(was + 1);
});
