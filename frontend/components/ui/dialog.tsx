'use client';

import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'state-open:animate-in state-closed:animate-out state-closed:fade-out-0 state-open:fade-in-0 fixed inset-0 z-50 bg-black/50',
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { showCloseButton?: boolean }) {
  const t = useTranslations('ui');

  // TEMPORARY (#981): remove once Dialog is on Base UI.
  React.useEffect(() => {
    // Base UI Select moves focus into its portaled popup, which sits outside
    // this dialog's DOM. Radix's FocusScope listens for focus events at the
    // document and would drag focus back to the trigger, breaking keyboard
    // navigation in the popup. Stop those focus events at <html> (after React
    // and the popup's own handlers, before document-level listeners) while a
    // Select popup is open.
    const inSelectPopup = (target: EventTarget | null) =>
      target instanceof Element && target.closest('[data-slot="select-content"]') !== null;
    const stopFocusBubble = (event: FocusEvent) => {
      if (!document.querySelector('[data-slot="select-content"][data-open]')) return;
      if (inSelectPopup(event.target) || inSelectPopup(event.relatedTarget)) {
        event.stopPropagation();
      }
    };
    document.documentElement.addEventListener('focusin', stopFocusBubble);
    document.documentElement.addEventListener('focusout', stopFocusBubble);
    return () => {
      document.documentElement.removeEventListener('focusin', stopFocusBubble);
      document.documentElement.removeEventListener('focusout', stopFocusBubble);
    };
  }, []);

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        onEscapeKeyDown={(event) => {
          // TEMPORARY (#981): remove once Dialog is on Base UI.
          // A Base UI Select popup owns Escape while it is open and closes
          // itself; Radix's document-capture listener would otherwise also
          // dismiss this dialog.
          onEscapeKeyDown?.(event);
          if (document.querySelector('[data-slot="select-content"][data-open]')) {
            event.preventDefault();
          }
        }}
        className={cn(
          'bg-background state-open:animate-in state-closed:animate-out state-closed:fade-out-0 state-open:fade-in-0 state-closed:zoom-out-95 state-open:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg',
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="ring-offset-background focus:ring-ring state-open:bg-accent state-open:text-muted-foreground absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">{t('dialogClose')}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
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
