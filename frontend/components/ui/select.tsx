'use client';

import * as React from 'react';
import { Select as SelectPrimitive } from '@base-ui/react/select';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import { MOBILE_INSTANT_CLOSE } from './motion';

// Base UI's Select is generic over its value type and reports a clearing
// selection as `null`. The call sites all use string values, so keep the
// wrapper's string API and drop the null clear (nothing relied on it).
export function toSelectValueChangeHandler(
  onValueChange?: (value: string) => void,
): (value: string | null) => void {
  return (value) => {
    if (value !== null) onValueChange?.(value);
  };
}

// Match Radix's Select positioning: keep the requested alignment and shift
// inside the viewport rather than flipping the popup's alignment, and only
// flip sides when there is no room above or below.
const SELECT_COLLISION_AVOIDANCE = { align: 'shift', fallbackAxisSide: 'none' } as const;

type SelectRootProps = Omit<
  SelectPrimitive.Root.Props<string, false>,
  'value' | 'defaultValue' | 'onValueChange'
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
};

function Select({ onValueChange, ...props }: SelectRootProps) {
  return (
    <SelectPrimitive.Root<string, false>
      {...props}
      onValueChange={toSelectValueChangeHandler(onValueChange)}
    />
  );
}

type SelectGroupProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Group>,
  'className'
> & { className?: string };

function SelectGroup(props: SelectGroupProps) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />;
}

type SelectValueProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Value>,
  'className'
> & { className?: string };

function SelectValue(props: SelectValueProps) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

type SelectTriggerProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Trigger>,
  'className'
> & {
  className?: string;
  size?: 'sm' | 'default';
};

function SelectTrigger({
  className,
  size = 'default',
  children,
  ...props
}: SelectTriggerProps) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "border-input data-[placeholder]:text-muted-foreground [&_svg:not([class*='text-'])]:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive flex w-fit items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-9 data-[size=sm]:h-8 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 cursor-pointer",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon render={<ChevronDownIcon className="size-4 opacity-50" />}>
        {null}
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

// Base UI positions the popup with a Positioner; the Radix wrapper passed the
// same popper props (align/side/sideOffset/...) through Content. Keep that
// surface and map the Radix `position` modes onto Base UI's
// alignItemWithTrigger. Radix's 4px gap came from translate classes on the
// content; Base UI applies it as sideOffset so collision detection sees it.
// collisionPadding matches Radix's SelectPopperPosition (10px).
type SelectContentProps = Omit<
  SelectPrimitive.Positioner.Props,
  'children' | 'className'
> & {
  className?: string;
  children?: React.ReactNode;
  position?: 'popper' | 'item-aligned';
};

function SelectContent({
  className,
  children,
  position = 'popper',
  align = 'start',
  alignItemWithTrigger = position === 'item-aligned',
  sideOffset = 4,
  collisionPadding = 10,
  collisionAvoidance = SELECT_COLLISION_AVOIDANCE,
  ...props
}: SelectContentProps) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        align={align}
        alignItemWithTrigger={alignItemWithTrigger}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        collisionAvoidance={collisionAvoidance}
        className="z-50 outline-hidden pointer-events-auto"
        {...props}
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            'bg-popover text-popover-foreground state-open:animate-in state-closed:animate-out state-closed:fade-out-0 state-open:fade-in-0 state-closed:zoom-out-95 state-open:zoom-in-95 relative min-w-[8rem] origin-[var(--transform-origin)] overflow-hidden rounded-md border shadow-md outline-hidden',
            MOBILE_INSTANT_CLOSE,
            className,
          )}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List className="max-h-[var(--available-height)] min-w-[var(--anchor-width)] scroll-my-1 overflow-x-hidden overflow-y-auto p-1">
            {children}
          </SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

// Radix's SelectLabel was the heading inside a group of options; Base UI
// names that part GroupLabel (its Select.Label is the trigger's accessible
// label). Keep the wrapper's SelectLabel on the in-popup part.
type SelectLabelProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.GroupLabel>,
  'className'
> & { className?: string };

function SelectLabel({ className, ...props }: SelectLabelProps) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      className={cn('text-muted-foreground px-2 py-1.5 text-xs', className)}
      {...props}
    />
  );
}

type SelectItemProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Item>,
  'className'
> & { className?: string };

function SelectItem({
  className,
  children,
  ...props
}: SelectItemProps) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <span className="absolute right-2 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

type SelectSeparatorProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Separator>,
  'className'
> & { className?: string };

function SelectSeparator({ className, ...props }: SelectSeparatorProps) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn('bg-border pointer-events-none -mx-1 my-1 h-px', className)}
      {...props}
    />
  );
}

type SelectScrollUpButtonProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>,
  'className'
> & { className?: string };

function SelectScrollUpButton({ className, ...props }: SelectScrollUpButtonProps) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={cn(
        'bg-popover absolute inset-x-0 top-0 z-[1] flex cursor-default items-center justify-center py-1',
        className,
      )}
      {...props}
    >
      <ChevronUpIcon className="size-4" />
    </SelectPrimitive.ScrollUpArrow>
  );
}

type SelectScrollDownButtonProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>,
  'className'
> & { className?: string };

function SelectScrollDownButton({ className, ...props }: SelectScrollDownButtonProps) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={cn(
        'bg-popover absolute inset-x-0 bottom-0 z-[1] flex cursor-default items-center justify-center py-1',
        className,
      )}
      {...props}
    >
      <ChevronDownIcon className="size-4" />
    </SelectPrimitive.ScrollDownArrow>
  );
}

export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectLabel,
  SelectItem,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
};
