'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Drawer } from '@/components/ui/drawer';
import { useIsDesktop } from '@/components/use-is-desktop';
import { guardBack } from '@/lib/back-guard';

/** What a picker opens in: a bottom drawer on a phone, a dialog from tablet width up.
 *  The children are there only while it is open, so they start afresh each time. The part
 *  of them that scrolls needs `min-h-0 flex-1 overflow-y-auto`. Back closes it, and
 *  leaves the form or page under it alone. */
export function PickerFrame({ open, onOpenChange, title, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  const isDesktop = useIsDesktop();
  const close = useRef(() => {});
  useEffect(() => { close.current = () => onOpenChange(false); });
  useEffect(() => {
    if (!open) return;
    const release = guardBack(() => { close.current(); return false; }, { over: true });
    return () => void release();
  }, [open]);
  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        {/* One height, so the box doesn't jump as a search narrows. */}
        <DialogContent aria-describedby={undefined} className="flex h-[min(34rem,80dvh)] flex-col gap-0 overflow-hidden p-0 md:max-w-md">
          <DialogTitle className="px-4 pt-4 pr-12 pb-3 text-base">{title}</DialogTitle>
          {open && children}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Drawer open={open} onOpenChange={onOpenChange} title={title}>
      {open && children}
    </Drawer>
  );
}
