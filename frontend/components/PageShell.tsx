// frontend/components/PageShell.tsx — the single-render responsive shell.
// One tree serves both breakpoints and CSS decides which chrome shows:
// DesktopSidebar + DesktopTopBar are `hidden md:flex`, MobileTabBar is
// `md:hidden`, and the page children stay in one fixed spot. Crossing the
// md (768px) breakpoint therefore only swaps what CSS displays — search
// text, filters, expanded rows and open page dialogs survive — and a desktop
// load never mounts the page twice while the viewport resolves.

'use client';

import type { CSSProperties } from 'react';
import { DesktopSidebar, DesktopTopBar } from './DesktopShell';
import { MobileTabBar } from './MobileShell';
import { MOBILE_TAB_BAR_HEIGHT_PX } from './shell-metrics';
import type { PageShellProps } from './shell-types';

export function PageShell({ children, ...chrome }: PageShellProps) {
  return (
    <div
      className="bg-background text-foreground flex h-[100dvh] overflow-hidden font-sans"
      style={{ '--finch-mobile-tab-bar-height': `${MOBILE_TAB_BAR_HEIGHT_PX}px` } as CSSProperties}
    >
      <DesktopSidebar {...chrome} />
      <main className="flex min-w-0 flex-1 flex-col">
        <DesktopTopBar {...chrome} />
        {/* Clears the fixed mobile tab bar by the shared height + 0.5rem gap;
            desktop has no bottom bar so md:pb-0 removes it. */}
        <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--finch-mobile-tab-bar-height)+0.5rem)] [overscroll-behavior:contain] md:pb-0">
          <div className="md:mx-auto md:w-full md:max-w-6xl md:pt-6">{children}</div>
        </div>
      </main>
      <MobileTabBar {...chrome} />
    </div>
  );
}

// Re-export the types so existing import paths (e.g.
// `import type { Tab } from '@/components/PageShell'`) still work.
export type { Tab, NavGroup, Brand, PageShellProps } from './shell-types';
