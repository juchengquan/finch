'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from 'next-themes';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

import { useIsDesktop } from '@/components/use-is-desktop';
import {
  MOBILE_SCREEN_HEADER_HEIGHT_PX,
  MOBILE_TITLE_HEIGHT_VAR,
  NOTICE_HEIGHT_VAR,
} from '@/components/shell-metrics';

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

  if (!mounted) return null;

  // On mobile the toaster sits top-centre and narrow (max 20rem) so it never
  // spans the viewport. Its top offset is the fixed ScreenHeader height +
  // env(safe-area-inset-top) + the page's large title while that is on screen +
  // a notice along the top (NoticeBanner) + 0.75rem (owner decision Q33, option A). A form fills the phone's screen and
  // its bar is as tall, so the toast stays clear of ✕ and ✓ too, as of the
  // header's buttons and the notch/Dynamic Island. Sonner's own <=600px
  // rules stretch the toaster full-width and centre it via left/right, so the
  // mobile geometry is applied inline (inline styles win over those rules);
  // --width also sizes each toast. The top expression rides in a custom
  // property so it survives as one inline declaration. Desktop keeps Sonner's
  // default bottom-right stack. `mobileOffset: 0` makes the <=600px
  // toast-width rule (`calc(100% - var(--mobile-offset-left) * 2)`) fill the
  // narrow toaster.
  const mobileWidth = 'min(20rem, calc(100vw - 2rem))';
  const mobileTop = `calc(${MOBILE_SCREEN_HEADER_HEIGHT_PX}px + env(safe-area-inset-top) + var(${MOBILE_TITLE_HEIGHT_VAR}, 0px) + var(${NOTICE_HEIGHT_VAR}, 0px) + 0.75rem)`;
  const mobileStyle: React.CSSProperties = {
    '--width': mobileWidth,
    '--finch-mobile-toast-top': mobileTop,
    width: mobileWidth,
    left: '50%',
    right: 'auto',
    transform: 'translateX(-50%)',
    top: 'var(--finch-mobile-toast-top)',
  } as React.CSSProperties;

  // Portal to <body>: the app root is an isolated stacking context (Base UI's
  // portal root), so an in-tree toaster would paint UNDER every dialog/menu
  // portal regardless of its z-index.
  return createPortal(
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      position={isDesktop ? undefined : 'top-center'}
      mobileOffset={isDesktop ? undefined : 0}
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          ...(isDesktop ? {} : mobileStyle),
        } as React.CSSProperties
      }
      {...props}
    />,
    document.body,
  );
}

export { Toaster };
