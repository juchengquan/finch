import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { Button } from './button';

/**
 * A round icon button for the page header: 44px on a phone, 36px in the desktop
 * top bar, where a pointer needs less room. Always give it an `aria-label`.
 */
export function HeaderButton({ className, variant = 'outline', ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant={variant}
      size="icon"
      className={cn('size-11 rounded-full md:size-9', className)}
      {...props}
    />
  );
}
