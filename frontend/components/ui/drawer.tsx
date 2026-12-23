'use client';

import type { ReactNode } from 'react';
import { Drawer as DrawerPrimitive } from '@base-ui/react/drawer';
import { useTranslations } from 'next-intl';
import { X } from '@/components/icons';

const EASE = 'ease-[cubic-bezier(0.32,0.72,0,1)]';

/**
 * A phone's bottom sheet: slides up over the page, follows a finger down, and closes
 * on a swipe, ✕, or a press on the dimmed page. It keeps one height, so it doesn't
 * jump as its content changes. Children fill it below the title; the part that
 * scrolls needs `min-h-0 flex-1 overflow-y-auto`.
 */
export function Drawer({ open, onOpenChange, title, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('ui');
  return (
    <DrawerPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DrawerPrimitive.Portal>
        {/* Forced: Base UI leaves out the backdrop of one opened over another popup. */}
        <DrawerPrimitive.Backdrop
          forceRender
          data-slot="drawer-overlay"
          className={`fixed inset-0 z-50 bg-black opacity-[calc(0.5*(1-var(--drawer-swipe-progress)))] transition-opacity duration-300 ${EASE} data-ending-style:opacity-0 data-ending-style:duration-200 data-starting-style:opacity-0 data-swiping:duration-0`}
        />
        <DrawerPrimitive.Viewport className="fixed inset-0 z-50 flex items-end justify-center">
          {/* 3rem of it hang below the screen, so pulling it up shows no gap. */}
          <DrawerPrimitive.Popup
            data-slot="drawer"
            className={`bg-background relative -mb-12 h-[calc(85dvh+3rem)] w-full touch-auto rounded-t-2xl border border-b-0 pb-12 shadow-lg outline-none [transform:translateY(var(--drawer-swipe-movement-y))] transition-transform duration-300 ${EASE} data-ending-style:[transform:translateY(100%)] data-ending-style:duration-[calc(var(--drawer-swipe-strength)*250ms)] data-starting-style:[transform:translateY(100%)] data-swiping:select-none motion-reduce:transition-none`}
          >
            <DrawerPrimitive.Content className="flex h-full flex-col">
              <div aria-hidden className="bg-border mx-auto mt-2 h-1 w-10 shrink-0 rounded-full" />
              <DrawerPrimitive.Title className="shrink-0 px-4 pt-3 pr-14 pb-3 text-base font-semibold">{title}</DrawerPrimitive.Title>
              {children}
              <DrawerPrimitive.Close
                aria-label={t('dialogClose')}
                className="text-muted-foreground hover:text-foreground focus-ring absolute top-2 right-2 flex size-11 cursor-pointer items-center justify-center rounded-full"
              >
                <X size={18} />
              </DrawerPrimitive.Close>
            </DrawerPrimitive.Content>
          </DrawerPrimitive.Popup>
        </DrawerPrimitive.Viewport>
      </DrawerPrimitive.Portal>
    </DrawerPrimitive.Root>
  );
}
