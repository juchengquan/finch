// Back while a dialog saves: the page stays. A dialog with something typed in it is
// held too, but that is useLeaveGuard's (picker-back-dom.test.tsx).

import { expect, test } from 'bun:test';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { setupDom } from './dom.fixtures';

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
