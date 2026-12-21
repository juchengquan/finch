'use client';

import * as React from 'react';
import { Accordion as AccordionPrimitive } from '@base-ui/react/accordion';
import { ChevronDownIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

// Base UI classes may be strings or state -> string callbacks; keep both
// working while prepending the wrapper's own classes.
type ClassNameProp<State> = string | ((state: State) => string | undefined) | undefined;

function composeClassName<State>(base: string, className: ClassNameProp<State>) {
  return typeof className === 'function'
    ? (state: State) => cn(base, className(state))
    : cn(base, className);
}

type FocusIntent = 'next' | 'prev' | 'first' | 'last';

// Radix's Accordion moved focus between triggers with ArrowUp/ArrowDown
// (wrapping around) and Home/End (plus PageUp/PageDown). Base UI 1.10 dropped
// roving focus, so keep the old keyboard behaviour in the wrapper and leave
// consumers unchanged.
const FOCUS_INTENT_BY_KEY: Record<string, FocusIntent> = {
  ArrowDown: 'next',
  ArrowUp: 'prev',
  Home: 'first',
  End: 'last',
  PageUp: 'first',
  PageDown: 'last',
};

function handleAccordionKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    return;
  }
  const intent = FOCUS_INTENT_BY_KEY[event.key];
  if (!intent) return;

  const target = event.target as HTMLElement | null;
  if (!target || typeof target.closest !== 'function') return;
  const trigger = target.closest<HTMLElement>('[data-slot="accordion-trigger"]');
  if (!trigger || trigger !== target) return;
  if (trigger.closest('[data-slot="accordion"]') !== event.currentTarget) return;

  const triggers = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[data-slot="accordion-trigger"]'),
  ).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true',
  );
  const index = triggers.indexOf(trigger);
  if (index === -1) return;

  event.preventDefault();

  let candidates: HTMLElement[];
  if (intent === 'first') {
    candidates = triggers;
  } else if (intent === 'last') {
    candidates = [...triggers].reverse();
  } else if (intent === 'next') {
    candidates = [...triggers.slice(index + 1), ...triggers.slice(0, index)];
  } else {
    candidates = [
      ...triggers.slice(0, index).reverse(),
      ...triggers.slice(index + 1).reverse(),
    ];
  }

  // Focus each candidate in turn; one that is hidden or otherwise not
  // focusable leaves activeElement unchanged, so try the next one.
  const previous = trigger.ownerDocument.activeElement;
  for (const candidate of candidates) {
    if (candidate === previous) return;
    candidate.focus();
    if (candidate.ownerDocument.activeElement !== previous) return;
  }
}

function Accordion({ onKeyDown, ...props }: AccordionPrimitive.Root.Props) {
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      {...props}
      onKeyDown={(event) => {
        handleAccordionKeyDown(event);
        if (!event.defaultPrevented) onKeyDown?.(event);
      }}
    />
  );
}

function AccordionItem({ className, ...props }: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={composeClassName('border-b last:border-b-0', className)}
      {...props}
    />
  );
}

function AccordionTrigger({
  className,
  children,
  chevronSide = 'right',
  action,
  ...props
}: AccordionPrimitive.Trigger.Props & {
  chevronSide?: 'left' | 'right';
  // Rendered as a sibling of the trigger button (not a child), so interactive
  // controls like a dropdown menu don't nest a <button> inside the trigger's
  // <button> — invalid HTML that breaks hydration.
  action?: React.ReactNode;
}) {
  const chevron = (
    <ChevronDownIcon className="text-muted-foreground pointer-events-none size-4 shrink-0 translate-y-0.5 transition-transform duration-200" />
  );
  return (
    <AccordionPrimitive.Header className="flex items-center">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={composeClassName(
          'focus-visible:border-ring focus-visible:ring-ring/50 flex flex-1 items-start justify-between gap-4 rounded-md py-4 text-left text-sm font-medium transition-all outline-none hover:underline focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 state-open:[&>svg]:rotate-180 cursor-pointer',
          className,
        )}
        {...props}
      >
        {chevronSide === 'left' && chevron}
        {children}
        {chevronSide === 'right' && chevron}
      </AccordionPrimitive.Trigger>
      {action}
    </AccordionPrimitive.Header>
  );
}

function AccordionContent({
  className,
  children,
  ...props
}: Omit<AccordionPrimitive.Panel.Props, 'className'> & { className?: string }) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      className="h-[var(--accordion-panel-height)] overflow-hidden text-sm transition-[height] duration-200 ease-out data-starting-style:h-0 data-ending-style:h-0"
      {...props}
    >
      <div className={cn('pt-0 pb-4', className)}>{children}</div>
    </AccordionPrimitive.Panel>
  );
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };
