'use client';

import type { ComponentProps, ReactNode } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { noRepeat } from '@/lib/no-repeat';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: ReactNode;
  /** Defaults to "Cancel". */
  cancelLabel?: ReactNode;
  /** Does the thing. It closes the question itself, at once or when it is done. */
  onConfirm: () => void;
  /** A red button: something is lost. */
  destructive?: boolean;
  /** Being done: the question stays, and can't be answered or closed. */
  busy?: boolean;
  /** Can't be answered right now, but keeps the focus. */
  waiting?: boolean;
  /** Where the focus goes afterwards. */
  finalFocus?: ComponentProps<typeof DialogContent>['finalFocus'];
  /** More to look at before answering, under the description. */
  children?: ReactNode;
}

/** "Are you sure?" Only its buttons and Escape answer it: a press beside it does
 *  nothing, and neither does the Enter still held from opening it. */
export function ConfirmDialog({
  open, onOpenChange, title, description, confirmLabel, cancelLabel, onConfirm,
  destructive = false, busy = false, waiting = false, finalFocus, children,
}: ConfirmDialogProps) {
  const tCommon = useTranslations('common');
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent showCloseButton={false} finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>{cancelLabel ?? tCommon('cancel')}</Button>
          </DialogClose>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            className="aria-disabled:opacity-50"
            disabled={busy}
            aria-disabled={waiting || undefined}
            onKeyDown={noRepeat}
            onClick={() => { if (!waiting) onConfirm(); }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </AlertDialog.Root>
  );
}
