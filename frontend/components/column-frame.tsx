'use client';

import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { LucideIcon } from '@/components/icons';
import { MOBILE_SCREEN_HEADER_HEIGHT_PX } from '@/components/shell-metrics';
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
const isShown = (el: Element | null | undefined) => el != null && el.getClientRects().length > 0;

/** The open item's row; none while its group is closed or the list is loading. */
const currentRow = (list: HTMLElement) => list.querySelector<HTMLElement>('[aria-current="page"]');

/** The row that opens `href`. A list can hold several (each date of a scheduled item)
 *  and can hide some of them (its other view): the one pressed, else the first shown. */
const rowAt = (list: HTMLElement, href: string | null, pressed: HTMLElement | null) => {
  const rows = [...list.querySelectorAll<HTMLElement>('a[href]')].filter((a) => href !== null && a.getAttribute('href') === href);
  if (pressed && rows.includes(pressed) && isShown(pressed)) return pressed;
  return rows.find(isShown) ?? null;
};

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
  /** The address of the row last opened, to find it again once it isn't current. */
  const openedHref = useRef<string | null>(null);
  const pressedRow = useRef<HTMLElement | null>(null);

  // Another item starts at its top.
  useLayoutEffect(() => {
    if (detailRef.current) detailRef.current.scrollTop = 0;
  }, [openId]);

  // Bring the open item's row into view when another item opens, and when the list
  // appears (closing on a phone, a window made wider), if it isn't in view already.
  const listShown = useRef(false);
  useEffect(() => {
    const list = listRef.current!;
    let wanted = openId !== null;
    if (openId !== null) openedHref.current = null; // until its own row is found
    const reveal = () => {
      const shown = isShown(list);
      if (shown && !listShown.current) wanted = true;
      listShown.current = shown;
      const row = currentRow(list);
      if (row) openedHref.current = row.getAttribute('href');
      const target = row ?? (openId === null ? rowAt(list, openedHref.current, pressedRow.current) : null);
      if (!wanted || !shown || !target) return;
      wanted = false;
      target.scrollIntoView({ block: 'nearest' });
    };
    reveal();
    // The row can come later: the ledger is loading, or its group is closed.
    const rows = new MutationObserver(reveal);
    rows.observe(list, { childList: true, subtree: true });
    const size = new ResizeObserver(reveal);
    size.observe(list);
    return () => {
      rows.disconnect();
      size.disconnect();
    };
  }, [openId]);

  // Opening or closing an item can take away what had the focus. Opened over the
  // list, the item's heading gets it. Closed, the row it was opened from does, or
  // the list itself when that row's group is closed.
  const previousId = useRef(openId);
  useEffect(() => {
    if (previousId.current === openId) return;
    previousId.current = openId;
    const focused = document.activeElement;
    if (focused && focused !== document.body && isShown(focused)) return;
    const list = listRef.current!;
    const next = openId
      ? detailRef.current?.querySelector<HTMLElement>('[data-slot="detail-title"]')
      : rowAt(list, openedHref.current, pressedRow.current) ?? list;
    next?.focus({ preventScroll: true });
  }, [openId]);

  // `absolute` fills the shell's scroll area, padding and all, so the shell itself
  // has nothing to scroll and the page's width limit doesn't apply.
  const column = 'min-w-0 flex-1 overflow-y-auto overscroll-contain pb-(--finch-mobile-bottom-clearance) md:pb-10';
  return (
    <div data-slot="column-frame" className="@container/columns absolute inset-0 flex">
      <section
        ref={listRef}
        aria-label={listLabel}
        tabIndex={-1}
        onClickCapture={(e) => { pressedRow.current = (e.target as Element).closest<HTMLElement>('a[href]') ?? pressedRow.current; }}
        style={{ '--list-bar-height': `calc(${MOBILE_SCREEN_HEADER_HEIGHT_PX}px + env(safe-area-inset-top))` } as CSSProperties}
        // No scroll anchoring: it nudged the list by a few pixels each time it was shown again.
        // On a phone the page's bars lie over the list, so "in view" is what is between them.
        className={cn(column, 'max-md:scroll-pt-(--list-bar-height) max-md:scroll-pb-(--finch-mobile-tab-bar-height) outline-none [overflow-anchor:none] columns:w-[clamp(21rem,36cqw,26rem)] columns:flex-none columns:border-r relative md:pt-6', openId && 'columns:block hidden')}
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
