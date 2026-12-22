'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowD, ArrowU, Grip } from '@/components/icons';
import { cn } from '@/lib/utils';

/** Every row is this tall, so where a dragged one lands is arithmetic. */
const ROW_PX = 52;
/** Dragging this close to the end of the scroll area scrolls it. */
const EDGE_PX = 44;

interface Drag<T> { id: T; from: number; to: number; offset: number }

interface SortableListProps<T extends string> {
  items: readonly { id: T; name: string }[];
  onMove: (id: T, index: number) => void;
  /** The row's own control, at its end. */
  control?: (id: T) => ReactNode;
  /** Draw the row's name faded. */
  dimmed?: (id: T) => boolean;
  className?: string;
}

const scrollParent = (el: HTMLElement | null): HTMLElement | null => {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
  }
  return null;
};

/**
 * A list the user puts in order: by its grip, with a mouse or a finger, or with the two
 * arrow buttons on each row, which a keyboard reaches and which keep the focus while a
 * row travels. Moves are announced. The new order is the caller's to keep.
 */
export function SortableList<T extends string>({ items, onMove, control, dimmed, className }: SortableListProps<T>) {
  const t = useTranslations('sortable');
  const listRef = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<Drag<T> | null>(null);
  const [said, setSaid] = useState('');
  const refocus = useRef<{ id: T; dir: number } | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  // The browser drops the focus of a button whose row is put somewhere else.
  useLayoutEffect(() => {
    const at = refocus.current;
    refocus.current = null;
    if (!at) return;
    const button = listRef.current?.querySelector<HTMLElement>(`[data-id="${at.id}"] [data-dir="${at.dir}"]`);
    button?.focus();
    // A button that kept the focus doesn't scroll the list by itself.
    button?.closest('li')?.scrollIntoView({ block: 'nearest' });
  }, [items]);

  const move = useCallback((id: T, name: string, index: number) => {
    onMove(id, index);
    setSaid(t('moved', { name, position: index + 1, count: items.length }));
  }, [onMove, t, items.length]);

  const startDrag = (e: ReactPointerEvent, id: T, name: string, from: number) => {
    if (e.button !== 0 || stop.current) return;
    e.preventDefault();
    const scroller = scrollParent(listRef.current);
    const startY = e.clientY;
    const startScroll = scroller?.scrollTop ?? 0;
    let pointerY = startY;
    let frame = 0;
    let to = from;
    const place = () => {
      const by = pointerY - startY + (scroller?.scrollTop ?? 0) - startScroll;
      // Inside the list: past its end the row would add room to scroll into, for ever.
      const offset = Math.max(-from * ROW_PX, Math.min((items.length - 1 - from) * ROW_PX, by));
      to = from + Math.round(offset / ROW_PX);
      setDrag({ id, from, to, offset });
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      if (!scroller) return;
      const { top, bottom } = scroller.getBoundingClientRect();
      const by = pointerY < top + EDGE_PX ? -8 : pointerY > bottom - EDGE_PX ? 8 : 0;
      const before = scroller.scrollTop;
      if (by) scroller.scrollTop += by;
      if (scroller.scrollTop !== before) place();
    };
    const onPointer = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      pointerY = ev.clientY;
      place();
    };
    const finish = (keep: boolean) => {
      stop.current?.();
      setDrag(null);
      if (keep && to !== from) move(id, name, to);
    };
    const onUp = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) finish(true); };
    const onCancel = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) finish(false); };
    // Escape puts the row back, and must not also close the dialog around the list.
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    // On the window: the row itself moves about under the pointer.
    window.addEventListener('pointermove', onPointer);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    frame = requestAnimationFrame(scroll);
    stop.current = () => {
      stop.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
    };
    place();
  };

  /** How far a row stands from its place while another is dragged past it. */
  const shiftOf = (id: T, i: number) => {
    if (!drag) return 0;
    if (id === drag.id) return drag.offset;
    if (i > drag.from && i <= drag.to) return -ROW_PX;
    if (i < drag.from && i >= drag.to) return ROW_PX;
    return 0;
  };

  return (
    <>
      <ul ref={listRef} className={cn('list-rows', className)}>
        {items.map(({ id, name }, i) => {
          const dragged = drag?.id === id;
          return (
            <li
              key={id}
              data-id={id}
              className={cn(
                'flex items-center gap-1 pr-4 pl-1',
                dragged ? 'bg-card relative z-10 rounded-lg shadow-lg' : drag && 'transition-transform duration-150',
              )}
              style={{ height: ROW_PX, transform: drag ? `translateY(${shiftOf(id, i)}px)` : undefined }}
            >
              <span
                aria-hidden
                data-slot="grip"
                onPointerDown={(e) => startDrag(e, id, name, i)}
                className={cn('text-muted-foreground flex h-full w-9 shrink-0 touch-none items-center justify-center', dragged ? 'cursor-grabbing' : 'cursor-grab')}
              >
                <Grip size={16} />
              </span>
              <span className={cn('line-clamp-2 min-w-0 flex-1 text-[15px] leading-5', dimmed?.(id) && 'text-muted-foreground')}>{name}</span>
              {([-1, 1] as const).map((dir) => {
                const Arrow = dir < 0 ? ArrowU : ArrowD;
                // Not `disabled`: that would drop the focus at the end of the way.
                const atEnd = i + dir < 0 || i + dir >= items.length;
                return (
                  <button
                    key={dir}
                    type="button"
                    data-dir={dir}
                    aria-label={t(dir < 0 ? 'up' : 'down', { name })}
                    aria-disabled={atEnd || undefined}
                    onClick={() => {
                      if (atEnd) return;
                      refocus.current = { id, dir };
                      move(id, name, i + dir);
                    }}
                    className={cn(
                      'text-muted-foreground focus-visible:ring-ring/60 flex h-11 w-8 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2',
                      atEnd ? 'cursor-default opacity-30' : 'hover:text-foreground cursor-pointer',
                    )}
                  >
                    <Arrow size={16} />
                  </button>
                );
              })}
              {control && <span className="ml-2 flex shrink-0">{control(id)}</span>}
            </li>
          );
        })}
      </ul>
      <div role="status" className="sr-only">{said}</div>
    </>
  );
}
