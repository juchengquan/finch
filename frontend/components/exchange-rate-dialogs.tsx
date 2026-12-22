'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { localToday } from '@/lib/local-today';
import { useFinanceStore } from '@/lib/store';

const SOURCES = ['ECB', 'Yahoo', 'manual'];

/** Enter a rate by hand. One for a day that has a rate already replaces it. */
export function AddRateDialog({
  open,
  onOpenChange,
  currencies,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The choice, the first picked. On one currency's page it is that one alone. */
  currencies: string[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>{open && <AddRateForm currencies={currencies} onDone={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function AddRateForm({ currencies, onDone }: { currencies: string[]; onDone: () => void }) {
  const t = useTranslations('exchangeRates');
  const tCommon = useTranslations('common');
  const setExchangeRate = useFinanceStore((s) => s.setExchangeRate);
  const [draft, setDraft] = useState(() => ({ date: localToday(), currency: currencies[0], rate: '', source: 'manual' }));

  const submit = () => {
    const rate = Number(draft.rate);
    if (!(rate > 0)) return void toast.error(t('rateError'));
    if (!draft.date) return void toast.error(t('dateError'));
    setExchangeRate({ date: draft.date, currency: draft.currency, rate, source: draft.source });
    toast.success(t('setToast', { currency: draft.currency }), { description: t('setDescription', { rate, date: draft.date }) });
    onDone();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('dialog.title')}</DialogTitle>
        <DialogDescription>{t('dialog.description')}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Field className="flex flex-col gap-1.5">
            <Label>{t('dialog.currency')}</Label>
            <Select value={draft.currency} onValueChange={(v) => setDraft({ ...draft, currency: v })} disabled={currencies.length === 1}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {currencies.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="rate-date">{t('dialog.date')}</Label>
            <Input id="rate-date" type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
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
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {SOURCES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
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
    </>
  );
}

/** Ask before a rate is deleted. `rate` stays set through the closing animation, so
 *  the question doesn't blank out: open it with `open`. */
export function DeleteRateDialog({
  open,
  onOpenChange,
  rate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rate: { currency: string; date: string } | null;
}) {
  const t = useTranslations('exchangeRates');
  const tCommon = useTranslations('common');
  const deleteExchangeRate = useFinanceStore((s) => s.deleteExchangeRate);
  const confirm = () => {
    if (!rate) return;
    deleteExchangeRate(rate.date, rate.currency);
    toast.success(t('removedToast', { currency: rate.currency }), { description: rate.date });
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('deleteConfirm.title', { currency: rate?.currency ?? '' })}</DialogTitle>
          <DialogDescription>
            {t('deleteConfirm.description', { currency: rate?.currency ?? '', date: rate?.date ?? '' })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{tCommon('cancel')}</Button>
          </DialogClose>
          <Button variant="destructive" onClick={confirm}>{tCommon('delete')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
