'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { FORM_BODY, FormAlert, FormBar, FormSheet } from '@/components/form-sheet';
import { CurrencyPicker } from '@/components/form-pickers';
import { Banknote, Calendar, Coins, Swap } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FORM_INPUT, FormCard, FormRow, RowNote } from '@/components/ui/form-row';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useLeaveGuard, useOnce, type FormWork } from '@/components/use-leave-guard';
import { useTrackedCurrencies } from '@/components/use-tracked-currencies';
import { HUB_CURRENCY } from '@/shared/fx';
import { localToday } from '@/shared/local-today';
import { MANUAL_SOURCE, quoteTerms, rateFieldText, rateQuote, usdPerUnit } from '@/shared/rate-entry';
import { currencyName, rateHistory, rateText, readsInverted } from '@/lib/rate-history';
import { useFinanceStore } from '@/lib/store';
import { ownSave, trySync } from '@/lib/store/hydrate';
import { cleanAmount } from '@/lib/transaction-edit';
import { cn } from '@/lib/utils';

/** Enter a rate by hand, in the direction it is known in. `currency` is given on one
 *  currency's own page; elsewhere it is picked. */
export function AddRateDialog({ open, onOpenChange, currency }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currency?: string;
}) {
  const t = useTranslations('exchangeRates.dialog');
  const close = () => onOpenChange(false);
  const { leave, prompt, onWork } = useLeaveGuard({ open, onLeave: close });
  return (
    <FormSheet open={open} onLeave={leave} title={t('title')} size="fit">
      {open && <AddRateForm fixed={currency} leave={leave} onDone={close} onWork={onWork} />}
      {prompt}
    </FormSheet>
  );
}

function AddRateForm({ fixed, leave, onDone, onWork }: {
  fixed?: string;
  leave: () => void;
  onDone: () => void;
  onWork: (work: FormWork) => void;
}) {
  const t = useTranslations('exchangeRates');
  const locale = useLocale();
  const errorText = useErrorText();
  const { active } = useLedger();
  const { activate } = useTrackedCurrencies();
  const rates = useFinanceStore((s) => s.exchangeRates);
  // The way the list reads the currency, so that the figure seen there is the one asked for.
  const listInverts = (code: string) => readsInverted(rateHistory(rates, code)[0]?.rate);

  const [currency, setCurrency] = useState(fixed ?? '');
  const [today] = useState(localToday);
  const [date, setDate] = useState(today);
  const [text, setText] = useState('');
  const [inverted, setInverted] = useState(() => listInverts(currency));
  const [turned, setTurned] = useState(false);
  // What was typed before the last turn, and the rounded figure the turn put in the
  // field. While that is still there the typed one counts: 0.00073 turned reads
  // "1369.86", and saving that would store 0.000730002.
  const [before, setBefore] = useState<{ shown: string; typed: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<{ currency?: boolean; rate?: boolean; date?: boolean }>({});
  useFormWork(onWork, currency !== (fixed ?? '') || text !== '' || date !== today, saving);

  const quote = rateQuote(currency, active.base, date, rates);
  const { one, other } = quoteTerms(quote, inverted);
  const typed = Number(text);
  const turnedFrom = before?.shown === text ? before.typed : null;
  const usd = turnedFrom !== null ? usdPerUnit(quote, Number(turnedFrom), !inverted) : usdPerUnit(quote, typed, inverted);
  const figure = (value: number) => value.toLocaleString(locale, { maximumSignificantDigits: 6 });
  // A 'derived' copy converts nothing and isn't listed, so nothing is lost with it.
  const replaced = rates.find((r) => r.currency === currency && r.date === date && r.source !== 'derived');

  const pick = (code: string) => {
    setCurrency(code);
    setWrong({ ...wrong, currency: false });
    if (!turned && text === '') setInverted(listInverts(code));
  };
  // Turn the sentence round and keep what it says.
  const turn = () => {
    if (turnedFrom !== null) {
      setText(turnedFrom);
      setBefore(null);
    } else if (usd !== null) {
      const shown = rateFieldText(1 / typed);
      setBefore({ shown, typed: text });
      setText(shown);
    }
    setInverted(!inverted);
    setTurned(true);
  };

  const write = useOnce(async () => {
    if (usd === null) return;
    setSaving(true);
    const res = await trySync('setExchangeRate', { date, currency, rate: usd, source: MANUAL_SOURCE });
    setSaving(false);
    setReplacing(false);
    // The answer can get lost after the write went through; the rates are read again then.
    const done = res.ok || useFinanceStore.getState().exchangeRates.some(
      (r) => r.currency === currency && r.date === date && r.rate === usd && r.source === MANUAL_SOURCE,
    );
    if (!done) return setError(errorText(res.ok ? null : res.error));
    activate(currency);
    toast.success(t('setToast', { currency }), { description: `${rateText(usd, currency, locale)} · ${date}` });
    onDone();
  });
  const save = () => {
    const next = { currency: !currency, rate: !!currency && usd === null, date: !!currency && !date };
    setError(null);
    setWrong(next);
    if (next.currency || next.rate || next.date) return;
    if (replaced) setReplacing(true);
    else void write();
  };

  return (
    <>
      <FormBar title={t('dialog.title')} onClose={leave} onSave={save} saving={saving} />
      <div className={FORM_BODY} inert={saving}>
        {error && <FormAlert>{error}</FormAlert>}
        {wrong.currency && <FormAlert>{t('currencyError')}</FormAlert>}
        <FormCard>
          {fixed ? (
            <FormRow icon={Coins} tone="amount" label={t('dialog.currency')}>{`${fixed} · ${currencyName(fixed, locale)}`}</FormRow>
          ) : (
            <CurrencyPicker label={t('dialog.currency')} value={currency} onChange={pick} hub={false} />
          )}
          {currency && (
            <FormRow
              icon={Banknote}
              tone="amount"
              label={t('dialog.rate')}
              htmlFor="rate-value"
              trailing={
                <Button variant="ghost" size="icon" aria-label={t('dialog.turn')} title={t('dialog.turn')} onClick={turn} className="text-muted-foreground -mr-2 rounded-full">
                  <Swap size={16} />
                </Button>
              }
              note={
                <>
                  {wrong.rate && <RowNote id="rate-error" tone="error">{t('rateError')}</RowNote>}
                  {/* The same rate the other way round: one typed upside down shows here. */}
                  {usd !== null && <RowNote>{`1 ${other} = ${figure(turnedFrom !== null ? Number(turnedFrom) : 1 / typed)} ${one}`}</RowNote>}
                  {quote.against !== active.base && active.base !== currency && (
                    <RowNote>{t('dialog.noBaseRate', { base: active.base, hub: HUB_CURRENCY })}</RowNote>
                  )}
                </>
              }
            >
              <span className="flex items-center gap-2">
                <span className="text-muted-foreground shrink-0">{`1 ${one} =`}</span>
                <input
                  id="rate-value"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={`1 ${one} = ? ${other}`}
                  aria-invalid={wrong.rate || undefined}
                  aria-describedby={wrong.rate ? 'rate-error' : undefined}
                  placeholder="0"
                  value={text}
                  onChange={(e) => { setText(cleanAmount(e.target.value)); setWrong({ ...wrong, rate: false }); }}
                  className={cn(FORM_INPUT, 'flex-1 tabular-nums')}
                  data-autofocus
                />
                <span className="shrink-0">{other}</span>
              </span>
            </FormRow>
          )}
          {currency && (
            <FormRow
              icon={Calendar}
              tone="date"
              label={t('dialog.date')}
              htmlFor="rate-date"
              note={wrong.date ? <RowNote tone="error">{t('dateError')}</RowNote> : replaced && <RowNote>{t('dialog.replaces')}</RowNote>}
            >
              <input
                id="rate-date"
                type="date"
                value={date}
                onChange={(e) => { setDate(e.target.value); setWrong({ ...wrong, date: false }); }}
                className="w-full bg-transparent text-base outline-none md:text-[15px]"
              />
            </FormRow>
          )}
        </FormCard>
      </div>
      <ConfirmDialog
        open={replacing}
        onOpenChange={setReplacing}
        title={t('replaceConfirm.title', { currency, date })}
        description={replaced && t('replaceConfirm.description', { rate: rateText(replaced.rate, currency, locale) })}
        confirmLabel={t('replaceConfirm.confirm')}
        destructive
        busy={saving}
        onConfirm={() => void write()}
      />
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
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const confirm = async () => {
    if (!rate || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      // Said and closed only on the server's answer; a refusal keeps the question.
      const res = await ownSave(() => deleteExchangeRate(rate.date, rate.currency));
      if (!res.ok) return;
      toast.success(t('removedToast', { currency: rate.currency }), { description: rate.date });
      onOpenChange(false);
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('deleteConfirm.title', { currency: rate?.currency ?? '' })}
      description={t('deleteConfirm.description', { currency: rate?.currency ?? '', date: rate?.date ?? '' })}
      confirmLabel={tCommon('delete')}
      destructive
      busy={deleting}
      onConfirm={confirm}
    />
  );
}
