// Privacy mode where the browser refuses storage: it still hides the figures.

import { expect, test } from 'bun:test';
import * as React from 'react';
import { setupDom } from './dom.fixtures';
import { MONEY_MASK } from './money-mask';
import { writeStored } from './stored';

const dom = setupDom();

async function draw() {
  const { usePrivacy } = await import('./use-privacy');
  const { Amount } = await import('@/components/ui/amount');
  function Page() {
    const { privacy, toggle } = usePrivacy();
    return <><button type="button" onClick={toggle}>{privacy ? 'on' : 'off'}</button><Amount value={12} /></>;
  }
  dom.setStore();
  return dom.render(<Page />);
}

test('the toggle is kept in the browser, and hides every figure', async () => {
  const el = await draw();
  expect(el.textContent).toBe('off$12.00');
  await dom.click(el.querySelector('button')!);
  expect(el.textContent).toBe(`on${MONEY_MASK}`);
  expect(window.localStorage.getItem('finch.privacy')).toBe('1');
  await dom.click(el.querySelector('button')!);
  expect(window.localStorage.getItem('finch.privacy')).toBe('0');
});

test('without storage the toggle still works, both ways', async () => {
  const real = Object.getOwnPropertyDescriptor(window, 'localStorage');
  Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  try {
    const el = await draw();
    expect(el.textContent).toBe('off$12.00');
    await dom.click(el.querySelector('button')!);
    expect(el.textContent).toBe(`on${MONEY_MASK}`);
    await dom.click(el.querySelector('button')!);
    expect(el.textContent).toBe('off$12.00');
  } finally {
    // Before the shared clean-up, which clears the storage.
    if (real) Object.defineProperty(window, 'localStorage', real);
    else delete (window as { localStorage?: unknown }).localStorage;
    // What was held for the page's life would reach the next test file.
    writeStored('localStorage', 'finch.privacy', null);
  }
});
