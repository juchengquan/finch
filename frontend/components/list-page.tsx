'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Dots, Plus } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { HeaderButton } from '@/components/ui/header-button';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SearchField } from '@/components/ui/search-field';

/**
 * A page inside Settings that is a list of things: categories, merchants, currencies.
 * Its actions are at the top right on a phone, as on iOS, and beside the search box on
 * a wide screen: + for a new one, everything else in the ⋯ menu, by name.
 */
export function ListPage({
  title,
  backHref = '/settings',
  search,
  intro,
  add,
  menu,
  children,
}: {
  title: string;
  /** Where Back goes on a phone. */
  backHref?: string;
  search?: { value: string; onChange: (value: string) => void; label: string; placeholder: string };
  /** What the page is for, in a line, where the name doesn't say it. Below the search box
   *  when there is one. */
  intro?: ReactNode;
  add?: { label: string; onPress: () => void; disabled?: boolean };
  /** DropdownMenuItems. */
  menu?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('common');
  const more = menu && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HeaderButton aria-label={t('moreActions')}><Dots size={18} /></HeaderButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <MobilePage
      header={
        <ScreenHeader
          title={title}
          back
          backHref={backHref}
          // Never empty: that would put the search button there.
          trailing={
            <>
              {more}
              {add && (
                <HeaderButton variant="default" aria-label={add.label} disabled={add.disabled} onClick={add.onPress}><Plus size={18} /></HeaderButton>
              )}
            </>
          }
        />
      }
    >
      <PageBody>
        {(search || intro || add || menu) && (
          <div className={search || intro ? 'mb-4 flex items-center gap-2' : 'mb-4 flex items-center gap-2 max-md:hidden'}>
            {search && (
              <SearchField value={search.value} onChange={search.onChange} label={search.label} placeholder={search.placeholder} className="flex-1" />
            )}
            {!search && <p className="text-muted-foreground min-w-0 flex-1 text-[13px] leading-snug max-md:px-4">{intro}</p>}
            <div className="flex shrink-0 items-center gap-2 max-md:hidden">
              {more}
              {add && (
                <Button variant="outline" disabled={add.disabled} onClick={add.onPress}><Plus size={14} />{add.label}</Button>
              )}
            </div>
          </div>
        )}
        {search && intro && <p className="text-muted-foreground mb-4 px-4 text-[13px] leading-snug">{intro}</p>}
        {children}
      </PageBody>
    </MobilePage>
  );
}
