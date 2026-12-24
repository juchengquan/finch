'use client';

import * as React from 'react';
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';
import { useHoldBack } from '@/components/use-hold-back';
import { MOBILE_INSTANT_CLOSE } from './motion';

// Radix's `asChild` composed a single child element through Slot; Base UI's
// `render` prop does the same. Translate asChild at the wrapper boundary so
// call sites keep working until the end of the migration (epic #984).
function renderChild(children: React.ReactNode) {
  return React.Children.only(children) as React.ReactElement;
}

/** Whether the dialog around it is saving. */
const BusyContext = React.createContext(false);

type DialogProps = React.ComponentProps<typeof DialogPrimitive.Root> & {
  /** What it holds is being saved: until the answer is there it can't be dismissed, not by
   *  Escape, a press beside it, ✕ or a DialogClose. A refusal needs the form it came from. */
  busy?: boolean;
};

function Dialog({ busy = false, onOpenChange, ...props }: DialogProps) {
  // Escape, a press beside it and ✕ are held below; the browser's Back button here.
  useHoldBack(busy);
  return (
    <BusyContext.Provider value={busy}>
      <DialogPrimitive.Root
        data-slot="dialog"
        onOpenChange={(open, details) => { if (open || !busy) onOpenChange?.(open, details); }}
        {...props}
      />
    </BusyContext.Provider>
  );
}

type DialogTriggerProps = Omit<React.ComponentProps<typeof DialogPrimitive.Trigger>, 'render'> & {
  asChild?: boolean;
};

function DialogTrigger({ asChild, children, ...props }: DialogTriggerProps) {
  if (asChild) {
    return (
      <DialogPrimitive.Trigger
        data-slot="dialog-trigger"
        {...props}
        render={renderChild(children)}
      />
    );
  }
  return (
    <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props}>
      {children}
    </DialogPrimitive.Trigger>
  );
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

type DialogCloseProps = Omit<React.ComponentProps<typeof DialogPrimitive.Close>, 'render'> & {
  asChild?: boolean;
};

function DialogClose({ asChild, children, ...props }: DialogCloseProps) {
  if (asChild) {
    return (
      <DialogPrimitive.Close
        data-slot="dialog-close"
        {...props}
        render={renderChild(children)}
      />
    );
  }
  return (
    <DialogPrimitive.Close data-slot="dialog-close" {...props}>
      {children}
    </DialogPrimitive.Close>
  );
}

function DialogOverlay({
  className,
  // Base UI hides a nested dialog's backdrop by default. Radix rendered every
  // dialog's overlay, so a dialog opened above another dimmed the screen a
  // second time; force it to keep that visual parity.
  forceRender = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Backdrop>) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      forceRender={forceRender}
      className={cn(
        'state-open:animate-in state-closed:animate-out state-closed:fade-out-0 state-open:fade-in-0 fixed inset-0 z-50 bg-black/50',
        MOBILE_INSTANT_CLOSE,
        className,
      )}
      {...props}
    />
  );
}

type DialogContentProps = Omit<React.ComponentProps<typeof DialogPrimitive.Popup>, 'render'> & {
  showCloseButton?: boolean;
};

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogContentProps) {
  const t = useTranslations('ui');
  const busy = React.useContext(BusyContext);
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Viewport data-slot="dialog-viewport">
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          initialFocus={true}
          // Base UI focuses the popup itself when opened by touch to avoid
          // opening the virtual keyboard. Radix always focused the first
          // tabbable element; keep that behavior.
          className={cn(
            'bg-background state-open:animate-in state-closed:animate-out state-closed:fade-out-0 state-open:fade-in-0 state-closed:zoom-out-95 state-open:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full grid-cols-[minmax(0,1fr)] max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-2xl border p-6 shadow-lg duration-200 sm:max-w-lg',
            MOBILE_INSTANT_CLOSE,
            className,
          )}
          {...props}
        >
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              data-slot="dialog-close"
              disabled={busy}
              className="ring-offset-background focus:ring-ring hover:bg-accent hover:text-foreground absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none disabled:opacity-30 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
            >
              <XIcon />
              <span className="sr-only">{t('dialogClose')}</span>
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-lg leading-none font-semibold', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
