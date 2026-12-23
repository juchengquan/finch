import type { ComponentProps } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva('inline-flex w-fit shrink-0 items-center gap-1 rounded-full', {
  variants: {
    variant: {
      default: 'bg-secondary text-secondary-foreground',
      success: 'bg-success/10 text-success',
      warning: 'bg-warning/10 text-warning',
      negative: 'bg-negative/10 text-negative',
      outline: 'text-muted-foreground border',
      'outline-warning': 'border-warning/40 text-warning border',
    },
    size: {
      /** Beside a row's name. */
      sm: 'px-2 text-[11px] leading-[18px]',
      /** Beside a figure. */
      md: 'px-2 py-0.5 text-xs font-medium',
      /** A picked value in a form. */
      lg: 'px-2.5 text-[13px] leading-6',
    },
  },
  defaultVariants: { variant: 'default', size: 'sm' },
});

/** A small label that says one thing about what it stands beside. It can't be
 *  pressed: a chip that can is a ToggleChip. */
export function Badge({ className, variant, size, ...props }: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant, size }), className)} {...props} />;
}
