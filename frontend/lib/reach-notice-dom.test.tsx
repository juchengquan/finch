// The quiet bar: it shows while the server can't be reached, and goes by itself.

import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { NoticeBanner } from '@/components/notice-banner';
import { ReachNotice } from '@/components/reach-notice';
import { NOTICE_HEIGHT_VAR } from '@/components/shell-metrics';
import { UpdateNotice } from '@/components/update-notice';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { trySync } from '@/lib/store/hydrate';
import { useOutdated } from './outdated';
import { _setWaitsForTests, useReach } from './reach';
import { setupDom } from './dom.fixtures';

const dom = setupDom();
afterEach(() => { _setWaitsForTests(null); useOutdated.setState({ outdated: false }); });

/** What the page below keeps clear. Nothing has a height here, so a notice that is up gives 0px. */
const room = () => document.documentElement.style.getPropertyValue(NOTICE_HEIGHT_VAR);
const shown = () => document.querySelector('[data-slot="reach-notice"]') !== null;

test('nothing while the server answers', async () => {
  await dom.render(<ReachNotice />);
  expect(shown()).toBe(false);
});

test('a line while it can’t be reached, gone when it can', async () => {
  _setWaitsForTests({ askAgainMs: 60_000 });
  await dom.render(<ReachNotice />);
  await act(async () => useReach.getState().lost());
  expect(shown()).toBe(true);
  expect(document.body.textContent).toContain("finch can't be reached");
  await act(async () => useReach.getState().back());
  expect(shown()).toBe(false);
});

test('finch can’t open the ledger: a line of the same kind, which makes its room, and goes after the others', async () => {
  _setWaitsForTests({ askAgainMs: 60_000 });
  const line = () => document.querySelectorAll('[data-slot="opening-notice"]').length;
  await dom.render(<><ReachNotice /><UpdateNotice /></>);
  await act(async () => useReach.getState().fault());
  expect([line(), room()]).toEqual([0, '']);
  await act(async () => useReach.getState().fault());
  expect([line(), shown(), room()]).toEqual([1, false, '0px']);
  await act(async () => useOutdated.setState({ outdated: true }));
  expect([line(), document.querySelectorAll('[data-slot="update-notice"]').length]).toEqual([0, 1]);
  await act(async () => useOutdated.setState({ outdated: false }));
  await act(async () => useReach.getState().lost());
  expect([line(), shown()]).toEqual([0, true]);
  await act(async () => { useReach.getState().fault(); useReach.getState().fault(); });
  expect([line(), shown()]).toEqual([0, true]); // never both, whatever is counted
  await act(async () => useReach.getState().sound());
  await act(async () => useReach.getState().back());
  expect([line(), shown(), room()]).toEqual([0, false, '']);
});

test('over an open dialog, and not hidden from a screen reader by it', async () => {
  const form = <Dialog open><DialogContent><DialogTitle>a form</DialogTitle></DialogContent></Dialog>;
  const question = <ConfirmDialog open onOpenChange={() => {}} title="sure?" confirmLabel="yes" onConfirm={() => {}} />;
  for (const open of [form, question]) {
    // As in app/layout.tsx: the app is in a stacking context of its own.
    await dom.render(<div className="isolate"><ReachNotice />{open}</div>);
    await act(async () => useReach.getState().lost());
    await dom.flush();
    const bar = document.querySelector('[data-slot="reach-notice"]')!;
    expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length).toBe(1);
    expect(bar.parentElement === document.body).toBe(true); // a failure would print the whole page
    expect(bar.closest('[aria-hidden="true"], [inert], [data-base-ui-inert]') === null).toBe(true);
    await act(async () => useReach.getState().back());
  }
});

test('one notice at a time: that finch was updated goes first, and keeps its height when the bar goes', async () => {
  await dom.render(<><ReachNotice /><UpdateNotice /></>);
  await act(async () => { useReach.getState().lost(); useOutdated.setState({ outdated: true }); });
  expect([shown(), document.querySelectorAll('[data-slot="update-notice"]').length]).toEqual([false, 1]);
  await act(async () => useReach.getState().back());
  expect([document.querySelectorAll('[data-slot="update-notice"]').length, room()]).toEqual([1, '0px']);
  await act(async () => useOutdated.setState({ outdated: false }));
  expect(room()).toBe('');
});

test('two banners at once: the page keeps clear of the one that is left', async () => {
  const proto = window.HTMLElement.prototype;
  const own = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!;
  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return Number(this.textContent) || 0; } });
  try {
    await dom.render(<><NoticeBanner>40</NoticeBanner><NoticeBanner>70</NoticeBanner></>);
    expect(room()).toBe('70px');
    await dom.rerender(<><NoticeBanner>40</NoticeBanner></>);
    expect(room()).toBe('40px');
    await dom.rerender(<></>);
    expect(room()).toBe('');
  } finally {
    Object.defineProperty(proto, 'offsetHeight', own);
  }
});

// With the real pauses: a form stays busy, and holds Back, until this resolves.
test('a save without an answer says so at once, while the bar goes on', async () => {
  await dom.render(<ReachNotice />);
  dom.serve(() => { throw new TypeError('Failed to fetch'); });
  const error = console.error;
  console.error = () => {};
  try {
    const said = await act(async () => Promise.race([trySync('createTag', { name: 'x' }), Bun.sleep(900).then(() => 'still waiting')]));
    expect(said).toMatchObject({ ok: false, unknown: true });
    expect(shown()).toBe(true);
  } finally {
    console.error = error;
  }
});

test('a save without an answer still settles when the read after it stalls halfway', async () => {
  _setWaitsForTests({ retryDelaysMs: [60_000], readLimitMs: 40 });
  dom.serve((path) => {
    if (path === 'mutate') throw new TypeError('Failed to fetch');
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"tags"')); } }), { status: 200 });
  });
  const error = console.error;
  console.error = () => {};
  try {
    const said = await act(async () => Promise.race([trySync('createTag', { name: 'x' }), Bun.sleep(900).then(() => 'still waiting')]));
    expect(said).toMatchObject({ ok: false, unknown: true });
  } finally {
    console.error = error;
  }
});
