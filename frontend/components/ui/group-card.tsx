'use client';

import type { ReactNode } from 'react';
import { Collapsible } from '@base-ui/react/collapsible';
import { ChevD } from '@/components/icons';
import { CARD_CLASS } from '@/lib/shape';
import { cn } from '@/lib/utils';

export interface GroupCardProps {
  title: ReactNode;
  /** The group's subtotal, shown whether the group is open or closed. */
  figure?: ReactNode;
  /** A control beside the heading (usually a ⋯ menu). It sits outside the
   *  fold button, so pressing it never folds the group. */
  action?: ReactNode;
  /** Open unless told otherwise. */
  defaultOpen?: boolean;
  /** Pass `open` with `onOpenChange` to remember the state somewhere. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  /** The rows. As in ListCard, they get the shared divider by themselves. */
  children: ReactNode;
}

/**
 * A foldable group: one card whose heading — chevron, name, subtotal — is its
 * first row. The whole heading is the button.
 */
export function GroupCard({
  title,
  figure,
  action,
  defaultOpen = true,
  open,
  onOpenChange,
  className,
  children,
}: GroupCardProps) {
  return (
    <Collapsible.Root
      defaultOpen={defaultOpen}
      open={open}
      onOpenChange={(next) => onOpenChange?.(next)}
      className={cn(CARD_CLASS, 'overflow-hidden', className)}
      data-slot="group-card"
    >
      <h2 className="flex items-center">
        <Collapsible.Trigger
          className={cn(
            'group focus-visible:ring-ring/60 flex min-h-[52px] min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2.5 pl-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset',
            action ? 'pr-2' : 'pr-4',
          )}
        >
          <ChevD
            size={16}
            aria-hidden
            className="text-muted-foreground shrink-0 -rotate-90 transition-transform duration-200 group-data-[panel-open]:rotate-0"
          />
          <span className="line-clamp-2 min-w-0 flex-1 text-[15px] leading-5 font-semibold">{title}</span>
          {figure != null && (
            <span className="text-muted-foreground shrink-0 text-[15px] font-normal tabular-nums">{figure}</span>
          )}
        </Collapsible.Trigger>
        {action && <span className="shrink-0 pr-2">{action}</span>}
      </h2>
      <Collapsible.Panel className="h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0">
        <div aria-hidden className="bg-border mx-4 h-px" />
        <div className="list-rows">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
