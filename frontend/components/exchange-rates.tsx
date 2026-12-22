'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Chev, ChevD, Coins, Plus, Trash } from '@/components/icons';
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
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="border-border flex w-full items-center gap-3.5 border-b py-3.5 text-left"
      >
        <div className="bg-secondary text-secondary-foreground flex size-[30px] shrink-0 items-center justify-center rounded-full">
          <Coins size={14} />
        </div>
        <div className="flex-1 text-sm">
          {t('summary', { count: byCurrency.length })}
          {lastUpdated && <span className="text-muted-foreground">{t('updatedSuffix', { date: lastUpdated })}</span>}
        </div>
        {expanded ? <ChevD size={13} className="text-muted-foreground" /> : <Chev size={13} className="text-muted-foreground" />}
      </button>

      {expanded && (
        <>
          <div className="bg-card border-border mt-3 overflow-hidden rounded-xl border">
            {byCurrency.map((row, i) => (
              <div key={row.cur} className={cn('flex items-center gap-3 px-3.5 py-2.5', i && 'border-border border-t')}>
                <div className="w-10 font-mono text-sm font-semibold">{row.cur}</div>
                <div className="text-muted-foreground flex-1 font-mono text-[11px]">{row.latest.date}</div>
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 font-mono text-[9px] uppercase',
                    SOURCE_STYLE[row.latest.source ?? ''] ?? 'bg-secondary text-muted-foreground',
                  )}
                >
                  {row.latest.source ?? t('manualFallback')}
                </span>
                <div className="w-24 text-right font-mono text-[13px] tabular-nums">{row.latest.rate.toFixed(5)}</div>
                {editable && (
                  <button
                    type="button"
                    aria-label={t('deleteLatestAria', { currency: row.cur })}
                    onClick={() => {
                      setDeleting({ currency: row.cur, date: row.latest.date });
                      setConfirmOpen(true);
                    }}
                    className="text-muted-foreground hover:text-destructive ml-1"
                  >
                    <Trash size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="mt-2.5 flex items-center justify-end px-1">
            <Button variant="outline" size="sm" onClick={openAdd} disabled={addableCurrencies.length === 0}>
              <Plus size={12} />
              {t('addRate')}
            </Button>
          </div>
        </>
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
