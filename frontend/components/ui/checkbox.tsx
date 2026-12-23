'use client';

import type { ComponentProps } from 'react';
import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { Check } from '@/components/icons';
import { cn } from '@/lib/utils';

/** A tick box. Put it in a `<label>` with its words, or give it an `aria-label`. */
export function Checkbox({ className, ...props }: Omit<ComponentProps<typeof CheckboxPrimitive.Root>, 'className'> & { className?: string }) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'border-input state-checked:border-primary state-checked:bg-primary state-checked:text-primary-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border shadow-xs outline-none focus-visible:ring-[3px] data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="flex">
        <Check size={12} strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
