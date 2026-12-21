'use client';

import * as React from 'react';
import { Switch as SwitchPrimitive } from '@base-ui/react/switch';

import { cn } from '@/lib/utils';

// Base UI's Switch renders a `<span>` plus a hidden `<input type="checkbox">`.
// Unlike Radix's `<button>`, a span does not have a native `:disabled` state,
// so the disabled styling keys on Base UI's `data-disabled` attribute. The
// state-checked / state-unchecked variants match Base UI's boolean state
// attributes (globals.css).
type SwitchProps = Omit<React.ComponentProps<typeof SwitchPrimitive.Root>, 'className'> & {
  className?: string;
};

function Switch({ className, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'peer state-checked:bg-primary state-unchecked:bg-input focus-visible:border-ring focus-visible:ring-ring/50 inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-full border border-transparent shadow-xs transition-all outline-none focus-visible:ring-[3px] data-disabled:cursor-not-allowed data-disabled:opacity-50 cursor-pointer',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          'bg-background pointer-events-none block size-4 rounded-full ring-0 transition-transform state-checked:translate-x-[calc(100%-2px)] state-unchecked:translate-x-0',
        )}
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
