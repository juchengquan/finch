'use client';

import type { ComponentProps } from 'react';
import { Toggle } from '@base-ui/react/toggle';
import { cn } from '@/lib/utils';

/** A chip that is on or off: a filter, or one of a few answers. */
export function ToggleChip({ className, size = 'md', ...props }: Omit<ComponentProps<typeof Toggle>, 'className'> & { className?: string; size?: 'sm' | 'md' }) {
  return (
    <Toggle
      data-slot="toggle-chip"
      className={cn(
        'focus-ring bg-secondary text-secondary-foreground hover:bg-secondary/70 data-pressed:bg-primary data-pressed:text-primary-foreground inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full font-medium transition-colors',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-[13px]',
        className,
      )}
      {...props}
    />
  );
}
