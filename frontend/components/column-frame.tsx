'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useHydrated } from '@/components/use-hydrated';
import type { LucideIcon } from '@/components/icons';
import { cn } from '@/lib/utils';

export interface ColumnFrameProps {
  /** The list. It stays mounted while items are opened, switched and closed. */
  list: ReactNode;
  /** What the list is, for screen readers. */
  listLabel: string;
  /** The open item's id, from the address, or null when none is open. */
  openId: string | null;
  /** The open item, or what fills its place when none is (ColumnPlaceholder). */
  children: ReactNode;
}

/** Whether CSS is showing the element. */
const isShown = (el: Element | null) => el != null && el.getClientRects().length > 0;

/**
 * A list and the item opened from it: side by side where there is room for both,
 * one at a time where there isn't (the list, or the open item over it). Put it in
 * the section's `layout.tsx`, so moving between items never draws the list again.
 *
 * Which of the two it is, is CSS alone (the `columns:` variant in globals.css), so
 * a window dragged across the limit keeps everything on the page. The limit is the
 * room the frame has, not the window's width: collapsing the sidebar counts.
 *
 * Each column scrolls by itself, and brings the space a phone's bottom bar needs.
 */
export function ColumnFrame({ list, listLabel, openId, children }: ColumnFrameProps) {
  const listRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const hydrated = useHydrated();

  // Another item starts at its top.
  useLayoutEffect(() => {
    if (detailRef.current) detailRef.current.scrollTop = 0;
  }, [openId]);

  // A reload or a link to an item far down the list: bring its row into view.
  useEffect(() => {
    if (hydrated) listRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [hydrated]);

  // Opening or closing an item can take away what had the focus. Opened over the
  // list, the item's heading gets it; closed, the row it was opened from.
  const openedFrom = useRef<{ id: string | null; row: HTMLElement | null }>({ id: openId, row: null });
  useEffect(() => {
    const before = openedFrom.current;
    const row = listRef.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? null;
    openedFrom.current = { id: openId, row };
    if (before.id === openId) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && isShown(focused)) return;
    const next = openId ? detailRef.current?.querySelector<HTMLElement>('[data-slot="detail-title"]') : before.row;
    next?.focus({ preventScroll: true });
  }, [openId, hydrated]);

  // `absolute` fills the shell's scroll area, padding and all, so the shell itself
  // has nothing to scroll and the page's width limit doesn't apply.
  const column = 'min-w-0 flex-1 overflow-y-auto overscroll-contain pb-(--finch-mobile-bottom-clearance) md:pb-10';
  return (
    <div data-slot="column-frame" className="@container/columns absolute inset-0 flex">
      <section
        ref={listRef}
        aria-label={listLabel}
        // No scroll anchoring: it nudged the list by a few pixels each time it was shown again.
        className={cn(column, '[overflow-anchor:none] columns:w-[clamp(21rem,36cqw,26rem)] columns:flex-none columns:border-r relative md:pt-6', openId && 'columns:block hidden')}
      >
        {list}
      </section>
      <div ref={detailRef} data-slot="column-detail" className={cn(column, 'relative', !openId && 'columns:block hidden')}>
        {children}
      </div>
    </div>
  );
}

/** What the detail column says while nothing is open. */
export function ColumnPlaceholder({ icon: Icon, title }: { icon: LucideIcon; title: ReactNode }) {
  return (
    <div className="text-muted-foreground flex min-h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <Icon size={36} strokeWidth={1.5} aria-hidden />
      <p className="text-[15px]">{title}</p>
    </div>
  );
}
