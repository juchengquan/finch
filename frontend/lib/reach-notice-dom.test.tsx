// The quiet bar: it shows while the server can't be reached, and goes by itself.

import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { ReachNotice } from '@/components/reach-notice';
import { UpdateNotice } from '@/components/update-notice';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { trySync } from '@/lib/store/hydrate';
import { useOutdated } from './outdated';
import { _setWaitsForTests, useReach } from './reach';
import { setupDom } from './dom.fixtures';

const dom = setupDom();
afterEach(() => { _setWaitsForTests(null); useOutdated.setState({ outdated: false }); });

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

test('one notice at a time: that finch was updated goes first', async () => {
  await dom.render(<><ReachNotice /><UpdateNotice /></>);
  await act(async () => { useReach.getState().lost(); useOutdated.setState({ outdated: true }); });
  expect([shown(), document.querySelectorAll('[data-slot="update-notice"]').length]).toEqual([false, 1]);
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
