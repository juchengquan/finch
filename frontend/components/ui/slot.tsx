'use client';

import * as React from 'react';
import { useRender } from '@base-ui/react';

/**
 * Drop-in shim for `@radix-ui/react-slot`'s `Slot`, built on Base UI's
 * `useRender` (which merges props through `mergeProps`).
 *
 * It clones its single child element with the props passed to `Slot` merged
 * in, following Radix's rules: child props win for plain attributes, `style`
 * merges with the child winning, `className` strings are joined, event
 * handlers run child first and then the slot's, and refs are composed. Keeps
 * the `asChild` call sites working while the app migrates to Base UI
 * (epic #984).
 */
type SlotProps = React.HTMLAttributes<HTMLElement> & {
  children?: React.ReactNode;
};

const Slot = React.forwardRef<HTMLElement, SlotProps>(function Slot(
  { children, ...slotProps },
  forwardedRef,
) {
  const child = React.isValidElement<React.HTMLAttributes<HTMLElement>>(children) ? children : null;

  // `useRender` clones `render` and merges our props onto it (className is
  // joined, style merged, event handlers composed, child props win), and
  // composes the child's ref with `forwardedRef`.
  const rendered = useRender({
    render: child ?? undefined,
    enabled: child !== null,
    ref: forwardedRef,
    props: slotProps,
    defaultTagName: 'span',
  });

  // Radix's Slot rejects multiple children; keep that behavior.
  if (!child && React.Children.count(children) > 1) {
    React.Children.only(null);
  }

  return rendered;
});

Slot.displayName = 'Slot';

export { Slot };
