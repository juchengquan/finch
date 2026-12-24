// Back while a dialog saves: the page stays. A dialog with something typed in it is
// held too, but that is useLeaveGuard's (picker-back-dom.test.tsx).

import { expect, test } from 'bun:test';
import * as React from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useFollowLedger } from '@/components/use-follow-ledger';
import { useLedger } from '@/components/ledger-provider';
import { backIsFree } from '@/components/use-hold-back';
import { useItemGone } from '@/components/use-item-gone';
import en from '@/shared/messages/en.json';
import { useFinanceStore } from '@/lib/store';
import { pressMenuItem, setupDom } from './dom.fixtures';

const dom = setupDom();

const Box = ({ busy }: { busy: boolean }) => (
  <Dialog open busy={busy}>
    <DialogContent>
      <DialogTitle>saving</DialogTitle>
    </DialogContent>
  </Dialog>
);

test('Back stays while a dialog is saving, and goes once it is done', async () => {
  const start = window.history.length;
  await dom.render(<Box busy />);
  await dom.back();
  expect(window.history.length).toBeGreaterThanOrEqual(start + 1);
  // Not done yet: the entry is put back, so there is still one to take.
  expect(window.history.state?.finchGuard).toBeDefined();
  await dom.rerender(<Box busy={false} />);
  await dom.flush();
  await dom.back();
  expect(window.history.state?.finchGuard).toBeUndefined();
});

test('Back stays while a question is being answered', async () => {
  await dom.render(<ConfirmDialog open onOpenChange={() => {}} title="delete?" confirmLabel="delete" onConfirm={() => {}} busy />);
  await dom.back();
  expect(window.history.state?.finchGuard).toBeDefined();
  await dom.rerender(<ConfirmDialog open onOpenChange={() => {}} title="delete?" confirmLabel="delete" onConfirm={() => {}} />);
  await dom.flush();
  await dom.back();
  expect(window.history.state?.finchGuard).toBeUndefined();
});

// Letting go of Back takes a history entry off, and a navigation under way is lost with it.

const account = (id: string, over = {}) => ({
  id, ledgerId: 'personal', name: id, currency: 'USD', type: 'savings', color: null, groupId: null, groupName: null, balance: 0,
  openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
  lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null, ...over,
});
const press = async (root: ParentNode, name: string) => {
  const found = [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!found) throw new Error(`no button "${name}"`);
  await dom.click(found);
};

test.each([
  ['archived', en.accounts.detail.archive, en.accounts.detail.archiveDialog.confirm, [account('sav'), account('chk', { isActive: false })]],
  ['deleted', en.common.delete, en.common.delete, [account('sav')]],
] as const)('an account that is %s: once the answer is there, the page goes to the list', async (_, item, confirm, accounts) => {
  let answer!: (r: Response) => void;
  const answered = new Promise<Response>((resolve) => { answer = resolve; });
  dom.serve((path) => (path === 'mutate' ? answered : undefined));
  dom.setStore({ accounts: [account('sav'), account('chk')] });
  const { default: Page } = await import('@/app/(main)/accounts/[id]/page');
  await pressMenuItem(dom, await dom.render(<Page />, { pathname: '/accounts/chk', params: { id: 'chk' } }), 'Actions for chk', item);
  await press(document.querySelector('[data-slot="dialog-content"]')!, confirm);
  expect([window.history.state?.finchGuard !== undefined, dom.address()]).toEqual([true, '/accounts/chk']);
  answer(new Response(JSON.stringify({ accounts }), { status: 200 }));
  await dom.flush();
  await dom.arrive();
  expect([dom.address(), window.history.state?.finchGuard]).toEqual(['/accounts', undefined]);
});

/** A page of one thing, with a dialog that saves until `done`. */
function Item({ how }: { how: 'gone' | 'ledger' }) {
  const there = useFinanceStore((s) => s.tags.length > 0);
  const { activeId, setActiveId } = useLedger();
  const [busy, setBusy] = React.useState(true);
  useItemGone('x', how !== 'gone' || there, '/list');
  useFollowLedger(how === 'ledger' ? { id: 'x', ledgerId: 'personal' } : undefined, '/list');
  return (
    <>
      <Box busy={busy} />
      <button id="save" onClick={() => { if (how === 'gone') useFinanceStore.setState({ tags: [] }); else setActiveId('travel'); }}>{activeId}</button>
      <button id="done" onClick={() => setBusy(false)}>done</button>
    </>
  );
}

test.each(['gone', 'ledger'] as const)('the page of an item goes to its list only once Back is let go (%s)', async (how) => {
  const ledger = (id: string) => ({ id, name: id, base: 'USD', isDefault: id === 'personal' ? 1 : 0, color: null, tagline: null, accounts: 0, txns: 0 });
  dom.setStore({ tags: [{ id: 'x', ledgerId: 'personal', name: 'x', color: null }], ledgers: [ledger('personal'), ledger('travel')] });
  await dom.render(<Item how={how} />, { pathname: '/list/x' });
  await dom.click(document.querySelector('#save')!);
  expect([dom.visits, dom.address()]).toEqual([[], '/list/x']);
  await dom.click(document.querySelector('#done')!);
  await dom.flush();
  await dom.arrive();
  expect([dom.visits, dom.address()]).toEqual([['/list'], '/list']);
});

test('a history that refuses an entry once doesn’t hold up the pages after it', async () => {
  const error = console.error;
  console.error = () => {};
  const { history } = window;
  const { pushState } = history;
  await dom.render(<Box busy={false} />);
  history.pushState = () => { throw new DOMException('too many calls', 'SecurityError'); };
  await dom.rerender(<Box busy />);
  history.pushState = pushState;
  await dom.rerender(<Box busy={false} />);
  await dom.flush();
  console.error = error;
  expect(await Promise.race([backIsFree().then(() => 'free'), Bun.sleep(300).then(() => 'held')])).toBe('free');
  // The next one is held, and let go, as ever.
  await dom.rerender(<Box busy />);
  await dom.flush();
  expect(window.history.state?.finchGuard).toBeDefined();
  await dom.rerender(<Box busy={false} />);
  await dom.flush();
  await dom.flush();
  expect(window.history.state?.finchGuard).toBeUndefined();
});
