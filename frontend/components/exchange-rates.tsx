'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Plus, Trash } from '@/components/icons';
import { GroupCard } from '@/components/ui/group-card';
import { ListRow } from '@/components/ui/list-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LEDGER } from '@/lib/data';
import { effectiveTrackedCurrencies } from '@/lib/currencies';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import { localToday } from '@/lib/local-today';

const SOURCE_STYLE: Record<string, string> = {
  ECB: 'bg-success/10 text-success',
  Yahoo: 'bg-primary/10 text-primary',
  manual: 'bg-warning/10 text-warning',
};
const SOURCES = ['ECB', 'Yahoo', 'manual'];

/**
 * Exchange-rate management: a collapsed summary line that expands into the
 * per-currency rate list plus an add/delete dialog. Rates are USD-pivoted
 * ledger reference data, so this lives under Settings › Ledger.
 */
export function ExchangeRates() {
  const t = useTranslations('exchangeRates');
  const tCommon = useTranslations('common');
  const storeRates = useFinanceStore((s) => s.exchangeRates);
  const setExchangeRate = useFinanceStore((s) => s.setExchangeRate);
  const deleteExchangeRate = useFinanceStore((s) => s.deleteExchangeRate);
  // Projected DB rows once hydrated; static LEDGER data as the SSR fallback.
  const rates = storeRates.length ? storeRates : LEDGER.exchangeRates;
  const editable = storeRates.length > 0;
  const currencies = [...new Set(rates.map((r) => r.currency))];
  // The currencies offered when adding a rate: the tracked set, plus any that
  // already have rates (so a tracked-off currency with history stays editable).
  // USD is the hub and never gets a rate row.
  const storedTracked = useFinanceStore((s) => s.trackedCurrencies);
  const tracked = effectiveTrackedCurrencies(storedTracked);
  const addableCurrencies = [...new Set([...tracked, ...currencies])].filter((c) => c !== 'USD').sort();
  const byCurrency = currencies.map((cur) => {
    const series = rates
      .filter((r) => r.currency === cur)
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    return { cur, latest: series[series.length - 1] };
  });
  const lastUpdated = byCurrency.reduce<string | null>(
    (max, r) => (max && max > r.latest.date ? max : r.latest.date),
    null,
  );

  const [expanded, setExpanded] = useState(false);

  const today = localToday();
  const EMPTY = { date: today, currency: 'JPY', rate: '', source: 'manual' };
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  // The rate a delete is being confirmed for: fixed when asked, and kept through
  // the dialog's closing animation so its text doesn't blank out.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState<{ currency: string; date: string } | null>(null);
  const confirmDelete = () => {
    if (!deleting) return;
    deleteExchangeRate(deleting.date, deleting.currency);
    toast.success(t('removedToast', { currency: deleting.currency }), { description: deleting.date });
    setConfirmOpen(false);
  };
  const openAdd = () => {
    setDraft({ ...EMPTY, date: today, currency: addableCurrencies[0] ?? 'JPY' });
    setOpen(true);
  };
  const submit = () => {
    const rate = Number(draft.rate);
    if (!(rate > 0)) return void toast.error(t('rateError'));
    setExchangeRate({ date: draft.date, currency: draft.currency, rate, source: draft.source });
    toast.success(t('setToast', { currency: draft.currency }), { description: t('setDescription', { rate, date: draft.date }) });
    setOpen(false);
  };

  return (
    <div>
      {/* Collapsed summary — the rate list is reference data most sessions
          never touch, so it stays one line until expanded. */}
      <GroupCard
        title={t('summary', { count: byCurrency.length })}
        figure={lastUpdated ? <span className="text-[13px]">{t('updated', { date: lastUpdated })}</span> : undefined}
        open={expanded}
        onOpenChange={setExpanded}
      >
        {byCurrency.map((row) => (
          <ListRow
            key={row.cur}
            title={row.cur}
            subtitle={row.latest.date}
            trailing={
              <>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-[11px]',
                    SOURCE_STYLE[row.latest.source ?? ''] ?? 'bg-secondary text-muted-foreground',
                  )}
                >
                  {row.latest.source ?? t('manualFallback')}
                </span>
                <div className="w-20 text-right text-[15px] tabular-nums">{row.latest.rate.toFixed(5)}</div>
                {editable && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('deleteLatestAria', { currency: row.cur })}
                    onClick={() => {
                      setDeleting({ currency: row.cur, date: row.latest.date });
                      setConfirmOpen(true);
                    }}
                    className="text-muted-foreground hover:text-destructive -mr-2 rounded-full"
                  >
                    <Trash size={15} />
                  </Button>
                )}
              </>
            }
          />
        ))}
      </GroupCard>
      {expanded && (
        <div className="mt-2.5 flex items-center justify-end">
          <Button variant="outline" size="sm" onClick={openAdd} disabled={addableCurrencies.length === 0}>
            <Plus size={12} />
            {t('addRate')}
          </Button>
        </div>
      )}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteConfirm.title', { currency: deleting?.currency ?? '' })}</DialogTitle>
            <DialogDescription>
              {t('deleteConfirm.description', { currency: deleting?.currency ?? '', date: deleting?.date ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={confirmDelete}>{tCommon('delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('dialog.title')}</DialogTitle>
            <DialogDescription>{t('dialog.description')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label>{t('dialog.currency')}</Label>
                <Select value={draft.currency} onValueChange={(v) => setDraft({ ...draft, currency: v })}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {addableCurrencies.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="rate-date">{t('dialog.date')}</Label>
                <Input
                  id="rate-date"
                  type="date"
                  value={draft.date}
                  onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                />
              </Field>
            </div>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="rate-value">{t('dialog.rateLabel', { currency: draft.currency })}</Label>
              <Input
                id="rate-value"
                type="number"
                inputMode="decimal"
                step="0.000001"
                value={draft.rate}
                onChange={(e) => setDraft({ ...draft, rate: e.target.value })}
                placeholder="0.0064"
                autoFocus
              />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label>{t('dialog.source')}</Label>
              <Select value={draft.source} onValueChange={(v) => setDraft({ ...draft, source: v })}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SOURCES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={submit}>{tCommon('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
