// frontend/components/ui/screen-header.tsx
// The phone's page header, as on iOS: a fixed top bar (ledger switcher or back on
// the left, page actions on the right) over a large left-aligned title that
// scrolls with the page. Once the large title has scrolled away the bar shows it
// small. `md:hidden`: the desktop top bar has its own title.
//
// The bar's height (above the safe-area inset) comes from
// MOBILE_SCREEN_HEADER_HEIGHT_PX so the mobile toaster can clear it. z-40 keeps
// it under dialogs (z-50). Everything in it is at least 44px (WCAG 2.5.5).
'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevL } from '@/components/icons';
import { SearchButton } from '@/components/command-palette';
import { LedgerSwitcher } from '@/components/ledger-switcher';
import { MOBILE_SCREEN_HEADER_HEIGHT_PX } from '@/components/shell-metrics';
import { cn } from '@/lib/utils';
import { HeaderButton } from './header-button';

interface ScreenHeaderProps {
  title: string;
  /** A page inside a tab: back on the left instead of the ledger switcher. */
  back?: boolean;
  /** Where the back button navigates. Falls back to browser history when omitted. */
  backHref?: string;
  /** Page actions on the right (HeaderButtons). Defaults to search. */
  trailing?: React.ReactNode;
}

export function ScreenHeader({ title, back = false, backHref, trailing }: ScreenHeaderProps) {
  const router = useRouter();
  const tShell = useTranslations('shell');
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const el = titleRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      // On a wide screen the title is hidden by CSS and never intersects.
      ([entry]) => setScrolled(!entry.isIntersecting),
      { rootMargin: `-${MOBILE_SCREEN_HEADER_HEIGHT_PX}px 0px 0px 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [title]);

  return (
    <div className="md:hidden">
      <header
        className={cn(
          'fixed inset-x-0 top-0 z-40 border-b transition-colors',
          scrolled ? 'bg-background/95 border-border backdrop-blur-md' : 'bg-background border-transparent',
        )}
        style={{
          height: `calc(${MOBILE_SCREEN_HEADER_HEIGHT_PX}px + env(safe-area-inset-top))`,
          paddingTop: 'env(safe-area-inset-top)',
        }}
      >
        <div className="flex h-full items-center gap-2 px-4">
          <div className="flex min-w-0 shrink-0 items-center">
            {back ? (
              <HeaderButton
                aria-label={tShell('goBack')}
                onClick={() => (backHref ? router.push(backHref) : router.back())}
              >
                <ChevL size={20} className="-ml-0.5" />
              </HeaderButton>
            ) : (
              <LedgerSwitcher variant="header" />
            )}
          </div>
          <div
            aria-hidden
            className={cn(
              'min-w-0 flex-1 truncate text-center text-[15px] font-semibold transition-opacity duration-150',
              scrolled ? 'opacity-100' : 'opacity-0',
            )}
          >
            {title}
          </div>
          <div className="flex shrink-0 items-center gap-2">{trailing ?? <SearchButton />}</div>
        </div>
      </header>
      {/* Spacer: reserves the fixed bar's height in the scroll flow. Same height
          expression as the bar. */}
      <div aria-hidden style={{ height: `calc(${MOBILE_SCREEN_HEADER_HEIGHT_PX}px + env(safe-area-inset-top))` }} />
      {title && (
        <h1 ref={titleRef} className="text-foreground px-4 pt-1 pb-3 text-[30px] leading-9 font-bold tracking-[-0.02em] break-words">
          {title}
        </h1>
      )}
    </div>
  );
}
