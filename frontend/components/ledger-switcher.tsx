'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { ChevD, Cog, Plus, Swap } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { useCurrency } from '@/components/use-currency';
import { useHydrated } from '@/components/use-hydrated';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { NewLedgerDialog } from '@/components/new-ledger-dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function LedgerSwitcher({
  variant = 'sidebar',
  className,
}: {
  /** 'sidebar' is the desktop footer; 'header' the pill at a phone page's top left. */
  variant?: 'sidebar' | 'header';
  className?: string;
}) {
  const { ledgers, active, activeId, setActiveId } = useLedger();
  // The active chip shows the display currency (what amounts are shown in); the
  // dropdown list shows each ledger's own base currency.
  const { currency } = useCurrency();
  // Until the user's ledgers are there, the ones to pick from are the seed's.
  const hydrated = useHydrated();
  const [createOpen, setCreateOpen] = useState(false);
  const t = useTranslations('ledgerSwitcher');

  return (
    <>
    <DropdownMenu>
      {variant === 'header' ? (
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            disabled={!hydrated}
            aria-label={t('switchToAria', { name: active.name })}
            className={cn('h-11 max-w-[44vw] gap-2 rounded-full px-3.5', className)}
          >
            <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: active.color }} />
            <span className="min-w-0 truncate text-sm">{active.name}</span>
            <ChevD aria-hidden className="text-muted-foreground size-4" />
          </Button>
        </DropdownMenuTrigger>
      ) : (
        // Collapsed, only the dot is left (`sidebar-collapsed:` in globals.css): the
        // transparent border and the invisible text keep it exactly where it was.
        <div
          className={cn(
            'border-sidebar-border sidebar-collapsed:border-transparent sidebar-collapsed:pr-0 flex items-center gap-0.5 rounded-lg border pr-1',
            className,
          )}
        >
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={!hydrated}
              aria-label={t('switchAria')}
              title={active.name}
              // pl-[9px] = the usual 10px inset minus the chip's 1px border, so the
              // dot rides the same icon column (x=30) as the collapsed state and
              // the nav icons — no shift when the sidebar toggles.
              className="hover:bg-sidebar-accent sidebar-collapsed:rounded-md flex min-w-0 flex-1 items-center gap-2.5 rounded-l-lg py-1.5 pl-[9px] text-left transition-colors"
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                <span
                  className="size-2.5 rounded-full"
                  style={{ background: active.color }}
                />
              </span>
              <span className="sidebar-collapsed:invisible sidebar-collapsed:w-0 sidebar-collapsed:flex-none min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{active.name}</span>
                <span className="text-muted-foreground block text-[11px]">
                  {currency}
                </span>
              </span>
              <Swap
                size={14}
                className="text-muted-foreground sidebar-collapsed:hidden mr-0.5 shrink-0"
              />
            </button>
          </DropdownMenuTrigger>
          <Link
            href={`/settings/ledgers/${activeId}`}
            aria-label={t('settingsAria')}
            title={t('settingsAria')}
            className="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground sidebar-collapsed:hidden flex size-7 shrink-0 items-center justify-center rounded-md transition-colors"
          >
            <Cog size={15} />
          </Link>
        </div>
      )}
      <DropdownMenuContent side={variant === 'header' ? 'bottom' : 'top'} align="start" className="w-64">
        <DropdownMenuLabel className="text-muted-foreground text-xs font-medium">{t('header')}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {ledgers.map((l) => (
          <DropdownMenuItem
            key={l.id}
            onClick={() => setActiveId(l.id)}
            className="items-start gap-2.5 py-2"
          >
            <span
              className="mt-1 size-2.5 shrink-0 rounded-full"
              style={{ background: l.color }}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[13px] font-medium">
                <span className="truncate">{l.name}</span>
                <span className="text-muted-foreground text-[11px]">{l.base}</span>
              </div>
              {l.tagline && (
                <div className="text-muted-foreground truncate text-xs">{l.tagline}</div>
              )}
              {/* Live counts straight from the projected row (commit 1's
                  subselects). Replaces the previous static-JSON numbers. */}
              <div className="text-muted-foreground text-[11px]">
                {t('accountsCount', { count: l.accounts })} · {t('txnsCount', { count: l.txns })}
              </div>
            </div>
            {l.id === activeId && <Check className="text-primary mt-0.5 size-4 shrink-0" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          // Keep the menu open while the dialog opens; Base UI closes on item
          // click by default.
          closeOnClick={false}
          onClick={() => setCreateOpen(true)}
          className="text-muted-foreground gap-2.5 py-2"
        >
          <Plus size={16} className="shrink-0" />
          <span className="text-[13px] font-medium">{t('newLedger')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <NewLedgerDialog
      open={createOpen}
      onOpenChange={setCreateOpen}
      // Made from the switcher, it is the one to work in next.
      onCreated={setActiveId}
      createdNote={t('newDialog.createdDescription')}
    />
    </>
  );
}
