'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { useTranslations } from 'next-intl';
import { Check, Sync, X } from '@/components/icons';
import { MOBILE_SCREEN_HEADER_HEIGHT_PX } from '@/components/shell-metrics';
import { DialogOverlay } from '@/components/ui/dialog';
import { HeaderButton } from '@/components/ui/header-button';
import { useIsDesktop } from '@/components/use-is-desktop';
import { cn } from '@/lib/utils';
import { MOBILE_INSTANT_CLOSE } from '@/components/ui/motion';

// The one frame of every form: ✕ on the left, ✓ on the right, both always in view,
// the form's cards scrolling under them. It fills a phone's screen; from tablet
// width up it is a dialog in the middle, or a panel at the side.

export interface FormBarProps {
  /** What the form is, in words. */
  title: ReactNode;
  /** Stands in for the visible title: the type control. */
  center?: ReactNode;
  onClose: () => void;
  onSave: () => void;
  saving?: boolean;
  saveDisabled?: boolean;
  /** Names the ✓ when it does more than save. */
  saveLabel?: string;
}

/** ✕, the title or the type, ✓. */
export function FormBar({ title, center, onClose, onSave, saving, saveDisabled, saveLabel }: FormBarProps) {
  const t = useTranslations('form');
  const label = saveLabel ?? t('save');
  return (
    <div
      data-slot="form-bar"
      className="bg-background md:bg-background/95 border-border sticky top-0 z-10 box-content flex shrink-0 items-center gap-2 border-b px-4 pt-[env(safe-area-inset-top)] md:pt-0 md:backdrop-blur-md"
      style={{ height: MOBILE_SCREEN_HEADER_HEIGHT_PX }}
    >
      <HeaderButton aria-label={t('close')} title={t('close')} onClick={() => onClose()}><X /></HeaderButton>
      <div className="flex min-w-0 flex-1 justify-center">{center || <span className="truncate text-[15px] font-semibold md:text-base">{title}</span>}</div>
      <HeaderButton
        variant="default"
        aria-label={saving ? t('saving') : label}
        title={label}
        disabled={saving || saveDisabled}
        onClick={onSave}
      >
        {saving ? <Sync className="animate-spin" /> : <Check strokeWidth={2.6} />}
      </HeaderButton>
    </div>
  );
}

/** Says what a save did and did not do, above the form's cards. An error comes into
 *  view by itself: ✓ can be pressed from the end of a long form. */
export function FormAlert({ tone = 'error', children }: { tone?: 'error' | 'warning'; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (tone === 'error') box.current?.scrollIntoView({ block: 'nearest' }); }, [tone]);
  return (
    <div
      ref={box}
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'scroll-mt-20 rounded-xl border px-4 py-3 text-[13px] leading-5',
        tone === 'error' ? 'border-destructive/40 bg-destructive/10' : 'border-warning/40 bg-warning/10',
      )}
    >
      {children}
    </div>
  );
}

/** Pills for a FormBar's `center`: all three types fit a 320px phone. */
export const FORM_BAR_PILL = 'px-1.5 py-1.5 text-[12px] font-medium min-[360px]:px-2.5 min-[360px]:text-[13px] sm:px-3';

/** The form's cards, one under the other. */
export const FORM_BODY = 'flex flex-col gap-3 px-4 pt-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))]';

interface FormSheetProps {
  open: boolean;
  /** ✕, Escape, or a press on the dimmed page: ask to close (useLeaveGuard's `leave`). */
  onLeave: () => void;
  /** Named for screen readers. */
  title: string;
  /** `panel` stands at the right edge and leaves the page beside it usable. */
  variant?: 'dialog' | 'panel';
  /** A dialog keeps one height, so it doesn't jump as fields come and go. A form of a
   *  few fixed rows is only as tall as they are. */
  size?: 'tall' | 'fit';
  /** A FormBar and a FORM_BODY. */
  children: ReactNode;
}

export function FormSheet({ open, onLeave, title, variant = 'dialog', size = 'tall', children }: FormSheetProps) {
  const isDesktop = useIsDesktop();
  const panel = variant === 'panel';
  const modal = !(panel && isDesktop);
  const popup = useRef<HTMLDivElement>(null);
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(o) => !o && onLeave()}
      modal={modal}
      // What a press on the page beside a panel does is the panel's to decide.
      disablePointerDismissal={!modal}
    >
      <DialogPrimitive.Portal>
        {/* On a phone the sheet covers the screen, so the dimming layer is never seen
            while it is open - only its fade-out flashes the page bright as the sheet
            slides away. Wide screens keep it. */}
        {modal && <DialogOverlay className={cn('max-md:hidden', panel && 'md:hidden')} />}
        <DialogPrimitive.Popup
          data-slot="form-sheet"
          ref={popup}
          // The form itself, so a phone's keyboard doesn't come up over it. A form that
          // starts with typing marks that field `data-autofocus`.
          // On a phone, keep focus on the sheet itself: a focused field would raise the
          // keyboard while the sheet slides in (or out), resizing the page under both
          // animations - that is the blink. A wide screen has no keyboard, so the field
          // still takes focus there.
          initialFocus={() => {
            const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
            return (phone ? null : popup.current?.querySelector<HTMLElement>('[data-autofocus]')) ?? popup.current;
          }}
          className={cn(
            'bg-background state-open:animate-in state-closed:animate-out fixed z-50 flex flex-col overflow-y-auto overscroll-contain outline-none duration-200',
            MOBILE_INSTANT_CLOSE,
            'max-md:inset-x-0 max-md:top-[var(--finch-notice-height,0px)] max-md:bottom-0 max-md:state-open:slide-in-from-bottom max-md:state-closed:slide-out-to-bottom',
            panel
              ? 'md:border-border md:state-open:slide-in-from-right md:state-closed:slide-out-to-right md:top-[var(--finch-notice-height,0px)] md:right-0 md:bottom-0 md:w-[27rem] md:border-l md:shadow-2xl'
              : 'md:state-open:fade-in-0 md:state-open:zoom-in-95 md:state-closed:fade-out-0 md:state-closed:zoom-out-95 md:top-[calc(50%+var(--finch-notice-height,0px)/2)] md:left-1/2 md:max-h-[calc(90dvh-var(--finch-notice-height,0px))] md:w-full md:max-w-md md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl md:border md:shadow-lg',
            !panel && size === 'tall' && 'md:h-[45rem]',
          )}
        >
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
