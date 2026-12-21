'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from 'next-themes';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

import { useIsDesktop } from '@/components/use-is-desktop';

function Toaster({ ...props }: ToasterProps) {
  const { theme = 'system' } = useTheme();
  const isDesktop = useIsDesktop();
  // False during SSR and the first client render, true after hydration: the
  // portal target (document.body) only exists on the client.
  const mounted = React.useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  // Toasts are a desktop-only affordance: on mobile they render full-width over
  // the fixed bottom tab bar, so we suppress them there. `toast()` calls become
  // visual no-ops without a mounted Toaster.
  if (!isDesktop || !mounted) return null;

  // Portal to <body>: the app root is an isolated stacking context (Base UI's
  // portal root), so an in-tree toaster would paint UNDER every dialog/menu
  // portal regardless of its z-index.
  return createPortal(
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
        } as React.CSSProperties
      }
      {...props}
    />,
    document.body,
  );
}

export { Toaster };
