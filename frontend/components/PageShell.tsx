// frontend/components/PageShell.tsx — the single-render responsive shell.
// One tree serves both breakpoints and CSS decides which chrome shows:
// DesktopSidebar + DesktopTopBar are `hidden md:flex`, the phone's tab bar and
// floating + are `md:hidden`, and the page children stay in one fixed spot.
// Crossing the md (768px) breakpoint therefore only swaps what CSS displays —
// search text, filters, expanded rows and open page dialogs survive — and a
// desktop load never mounts the page twice while the viewport resolves.

'use client';

import type { CSSProperties } from 'react';
import { DesktopSidebar, DesktopTopBar } from './DesktopShell';
import { AddTransactionButton, MobileTabBar } from './MobileShell';
import { MOBILE_FAB_GAP_PX, MOBILE_FAB_SIZE_PX, MOBILE_TAB_BAR_HEIGHT_PX } from './shell-metrics';
import type { PageShellProps } from './shell-types';

export function PageShell({ children, ...chrome }: PageShellProps) {
  return (
    <div
      data-slot="page-shell"
      className="bg-background text-foreground flex h-[100dvh] overflow-hidden pt-[var(--finch-notice-height,0px)] font-sans"
      style={
        {
          '--finch-mobile-tab-bar-height': `calc(${MOBILE_TAB_BAR_HEIGHT_PX}px + env(safe-area-inset-bottom))`,
          // What a page scrolled to its end has to clear on a phone: the tab bar
          // and the + above it. Pages add no bottom padding of their own for it.
          '--finch-mobile-bottom-clearance': `calc(var(--finch-mobile-tab-bar-height) + ${MOBILE_FAB_SIZE_PX + 2 * MOBILE_FAB_GAP_PX}px)`,
        } as CSSProperties
      }
    >
      <DesktopSidebar {...chrome} />
      <main className="flex min-w-0 flex-1 flex-col">
        <DesktopTopBar {...chrome} />
        {/* `relative`: a page's screen-reader-only text is absolutely positioned
            and would otherwise lay out against <body>, making the document
            itself scroll. */}
        <div className="relative min-h-0 flex-1 overflow-y-auto pb-(--finch-mobile-bottom-clearance) [overscroll-behavior:contain] md:pb-10">
          <div className="md:mx-auto md:w-full md:max-w-6xl md:pt-6">{children}</div>
        </div>
      </main>
      {chrome.mobileAdd && <AddTransactionButton />}
      <MobileTabBar {...chrome} />
    </div>
  );
}

// Re-export the types so existing import paths (e.g.
// `import type { Tab } from '@/components/PageShell'`) still work.
export type { Tab, NavGroup, Brand, PageShellProps } from './shell-types';
