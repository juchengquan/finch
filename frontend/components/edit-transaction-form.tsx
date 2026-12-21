'use client';

// The body of the edit-transaction sheet. Pre-populated from the row's current
// values; on save, calls `updateTransaction(id, patch)` with a patch covering
// only the fields the user can change from this form. The server is the
// source of truth — the store's optimistic-update + re-projection pattern
// (lib/store/accounts/actions.ts + lib/db/mutations.ts:398) handles the round-trip.

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Banknote, Calendar, Chev, Check, Clock, Coins, Fork, Tag, Wallet } from '@/components/icons';
import { CURRENCIES, convertAmount } from '@/lib/data';
import { minorUnits } from '@/lib/currency';
import { roundToMinorUnits } from '@/lib/round';
import { convertViaRates, latestRateMap } from '@/lib/fx';
import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';
import { categoryPath } from '@/lib/db/domain/categories/queries';
import { useFinanceStore, type Tx } from '@/lib/store';
import { useMerchantPicker } from '@/components/merchant-picker-dialog';
import { PillGroup } from '@/components/ui/pill-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

// Field.icon is a string short-name; resolve to the typed lucide component
// so the form rows can be declared inline. Extend as new field types appear.
const FIELD_ICON: Record<string, typeof Wallet> = {
  banknote: Banknote,
  coins: Coins,
  tag: Tag,
  fork: Fork,
  wallet: Wallet,
  calendar: Calendar,
  clock: Clock,
  check: Check,
};

type Option = { id: string; name: string };

// Static last-resort table (USD per 1 unit), mirroring the server's
// lib/db/queries/rates.ts fallback. Used only when the projected rates table
// has no row for a currency at all.
const FALLBACK_USD_PER_UNIT: Record<string, number> = {
  USD: 1,
  EUR: 1.087,
  GBP: 1.266,
  JPY: 0.0064,
  SGD: 0.741,
  CNY: 0.138,
};

/** USD-per-1-unit of `currency` as of `date`, matching the server's
 *  `rateToHub`: nearest non-derived row on-or-before, else nearest on-or-after,
 *  else the static fallback; null when the currency is unknown. */
export function hubRateAtDate(
  rates: readonly ExchangeRate[],
  currency: string,
  date: string,
): number | null {
  if (currency === 'USD') return 1;
  const rows = rates.filter((r) => r.currency === currency && r.source !== 'derived');
  if (rows.length === 0) return FALLBACK_USD_PER_UNIT[currency] ?? null;
  const before = rows
    .filter((r) => r.date <= date)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (before) return before.rate;
  const after = rows
    .filter((r) => r.date >= date)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  return after ? after.rate : null;
}

/** Convert an amount between two currencies at a date, rounded to the target
 *  currency's minor units (the server's `convertToBase` rule). null when a
 *  rate is unavailable. */
export function convertAmountAtDate(
  amount: number,
  from: string,
  to: string,
  date: string,
  rates: readonly ExchangeRate[],
): number | null {
  if (from === to) return amount;
  const rf = hubRateAtDate(rates, from, date);
  const rt = hubRateAtDate(rates, to, date);
  if (rf == null || rt == null || rt === 0) return null;
  return roundToMinorUnits((amount * rf) / rt, to);
}

/** The edit form's starting amount/currency: the transaction's own currency
 *  (its typed currency when entered in another one, else the account's), not
 *  the account's currency alone — editing a foreign-currency row must keep the
 *  native figure and convert on save. */
export function initialEditMoney(
  tx: Pick<Tx, 'amount' | 'nativeAmount' | 'currency'>,
  accountCurrency: string,
): { amount: string; currency: string } {
  const currency = tx.currency ?? accountCurrency;
  const native = tx.nativeAmount ?? tx.amount;
  return {
    amount: Math.abs(native).toFixed(minorUnits(currency)),
    currency,
  };
}

/** What the amount field becomes when the user switches to an account in
 *  another currency: converted at the transaction's date (the rate the server
 *  will lock on save) and shown in the new currency, editable. */
export function convertOnAccountChange(
  amountText: string,
  fromCurrency: string,
  toCurrency: string,
  date: string,
  rates: ExchangeRate[],
): { amount: string; currency: string } {
  if (fromCurrency === toCurrency) return { amount: amountText, currency: fromCurrency };
  const value = parseFloat(amountText);
  if (!Number.isFinite(value)) return { amount: amountText, currency: toCurrency };
  const atDate = convertAmountAtDate(value, fromCurrency, toCurrency, date, rates);
  let converted = atDate;
  if (converted == null) {
    // Same fallback chain as useMoney: latest projected rate, then the static
    // table, so the user always sees a converted figure.
    const latest = latestRateMap(rates);
    const v = convertViaRates(value, fromCurrency, toCurrency, latest);
    converted = roundToMinorUnits(v != null ? v : convertAmount(value, fromCurrency, toCurrency), toCurrency);
  }
  return { amount: converted.toFixed(minorUnits(toCurrency)), currency: toCurrency };
}

function Field({ icon, label, children }: { icon: string; label: string; children: React.ReactNode }) {
  const Glyph = FIELD_ICON[icon] ?? Wallet;
  return (
    <div className="border-border flex items-center gap-3.5 border-b px-5 py-3.5">
      <div className="bg-secondary text-secondary-foreground flex size-8 shrink-0 items-center justify-center rounded-2xl">
        <Glyph size={15} />
      </div>
      <div className="text-muted-foreground w-20 shrink-0 text-[11px] tracking-[0.4px] uppercase">
        {label}
      </div>
      <div className="flex flex-1 justify-end">{children}</div>
    </div>
  );
}

export function EditTransactionForm({
  txId,
  onSaved,
}: {
  txId: string;
  onSaved?: () => void;
}) {
  const allTxns = useFinanceStore((s) => s.transactions);
  const storeAccts = useFinanceStore((s) => s.accounts);
  const storeCats = useFinanceStore((s) => s.categories);
  const exchangeRates = useFinanceStore((s) => s.exchangeRates);
  const updateTransaction = useFinanceStore((s) => s.updateTransaction);
  const createCounterparty = useFinanceStore((s) => s.createCounterparty);
  const { openMerchantPicker } = useMerchantPicker();
  const t = useTranslations('editTxnForm');

  const tx = allTxns.find((tx2) => tx2.id === txId);

  // The provider mounts this form with `key={txId}` (see edit-transaction-sheet
  // — "Only mount while open so each open starts from the row's current values")
  // and also re-mounts on txId change. So `useState` initializers below run
  // against the new row's values, and an early `tx === undefined` simply
  // means the row was deleted between the click and the form render.
  const ledgerId = tx?.ledgerId ?? 'personal';
  const initialNative = tx ? (tx.nativeAmount ?? tx.amount) : 0;
  const txAccount = storeAccts.find((a) => a.id === tx?.account);
  const initialMoney = tx
    ? initialEditMoney(tx, txAccount?.currency ?? 'SGD')
    : { amount: '0', currency: 'SGD' };
  // Labels render as the full `Parent › Child › Leaf` path, so picks read
  // unambiguously at any depth.
  const ledgerCats = storeCats.filter((c) => c.ledgerId === ledgerId);
  const ledgerCatById = new Map(ledgerCats.map((c) => [c.id, c]));
  const cats: Option[] = ledgerCats
    .map((c) => ({ id: c.id, name: categoryPath(c, ledgerCatById) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const accts: Option[] = storeAccts
    .filter((a) => a.ledgerId === ledgerId)
    .map((x) => ({ id: x.id, name: x.name }));

  const [merchant, setMerchant] = useState(tx?.merchant ?? '');
  const [account, setAccount] = useState(tx?.account ?? '');
  const [category, setCategory] = useState<string | null>(tx?.category ?? null);
  const [date, setDate] = useState(tx?.date ?? '');
  const [time, setTime] = useState(tx?.time ?? '');
  // The form edits the magnitude; the sign is reapplied on submit so the user
  // never has to re-type a minus sign for an existing expense. It starts in the
  // transaction's own currency (Tx.currency: the typed currency when entered in
  // another one, else the account's) with that currency's own digits (#926): a
  // 1.234-dinar amount at two decimals would read 1.23 and save back as 1.23.
  const [amount, setAmount] = useState(initialMoney.amount);
  const [currency, setCurrency] = useState(initialMoney.currency);
  const [status, setStatus] = useState<'pending' | 'confirmed'>(tx?.pending ? 'pending' : 'confirmed');
  const [note, setNote] = useState(tx?.note ?? '');

  if (!tx) {
    return (
      <div className="text-muted-foreground py-20 text-center text-sm">{t('notFound')}</div>
    );
  }
  // The amount is an amount in `currency` (the transaction's own currency;
  // switching to an account in another currency converts it). Its symbol follows.
  const currencySym = CURRENCIES[currency as keyof typeof CURRENCIES]?.sym ?? '$';

  // Changing the account to one in another currency converts the amount at the
  // transaction's date and shows the converted figure in the new currency so it
  // can still be edited before saving.
  const handleAccountChange = (nextId: string) => {
    setAccount(nextId);
    const nextCcy = storeAccts.find((a) => a.id === nextId)?.currency;
    if (!nextCcy || nextCcy === currency) return;
    const converted = convertOnAccountChange(amount, currency, nextCcy, date || tx.date, exchangeRates);
    setAmount(converted.amount);
    setCurrency(converted.currency);
  };

  const save = () => {
    const value = parseFloat(amount);
    if (!Number.isFinite(value) || value <= 0) {
      toast.error(t('errors.amount'));
      return;
    }
    if (!account) {
      toast.error(t('errors.account'));
      return;
    }
    if (!date) {
      toast.error(t('errors.date'));
      return;
    }
    // Re-apply the original sign. Refunds and incomes stay positive;
    // expenses stay negative. The user's figure is a magnitude.
    const signed = initialNative < 0 ? -value : value;

    // The form sends its full state; the server keeps a row's locked figures
    // when the money values it restates are the row's current ones (a
    // category-only save leaves the posting untouched) and re-locks otherwise.
    // `amount` is the native figure in `currency`; the server converts it to
    // the account's currency as usual and re-projects.
    const patch: Partial<Tx> = {
      merchant: merchant.trim() || tx.merchant,
      account,
      category,
      date,
      time: time || undefined,
      amount: signed,
      nativeAmount: signed,
      currency,
      pending: status === 'pending',
      note: note.trim() || undefined,
    };
    updateTransaction(tx.id, patch);
    toast.success(t('updatedToast'));
    onSaved?.();
  };

  return (
    <div className="flex flex-col gap-3.5 px-5 pt-4 pb-8">
      <div>
        <Field icon="banknote" label={t('amount')}>
          <div className="flex items-baseline gap-1">
            <span className="text-muted-foreground text-[15px]">{currencySym}</span>
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
              inputMode="decimal"
              aria-label={t('amountAria')} placeholder="0"
              autoFocus
              className="placeholder:text-muted-foreground w-24 bg-transparent text-right text-[15px] outline-none"
            />
          </div>
        </Field>
        <Field icon="coins" label={t('currency')}>
          <span className="text-muted-foreground text-[15px]" title={t('currencyHint')}>
            {currency}
          </span>
        </Field>
        <Field icon="tag" label={t('merchant')}>
          <button
            type="button"
            onClick={() =>
              openMerchantPicker(merchant, (res) => {
                if (!res) return;
                // "Create new" returns only a name — create the counterparty
                // row here so the save-time name resolution has something to
                // link (the pending flow's server mutation does this itself).
                if (res.kind === 'new') createCounterparty({ name: res.name });
                setMerchant(res.name);
              })
            }
            className="flex w-full items-center justify-end gap-1.5 text-right text-[15px] outline-none"
            aria-label={t('merchantAria')}
          >
            <span className={cn('truncate', merchant ? 'text-foreground' : 'text-muted-foreground')}>
              {merchant || t('merchantPlaceholder')}
            </span>
            <Chev size={12} className="text-muted-foreground shrink-0" />
          </button>
        </Field>
        <Field icon="fork" label={t('category')}>
          <Select
            value={category ?? 'uncategorized'}
            onValueChange={(v) => setCategory(v === 'uncategorized' ? null : v)}
            items={{ uncategorized: '', ...Object.fromEntries(cats.map((c) => [c.id, c.name])) }}
          >
            <SelectTrigger size="sm" className="border-0 shadow-none">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {cats.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field icon="wallet" label={t('account')}>
          <Select
            value={account}
            onValueChange={handleAccountChange}
            items={Object.fromEntries(accts.map((a) => [a.id, a.name]))}
          >
            <SelectTrigger size="sm" className="border-0 shadow-none">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {accts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field icon="calendar" label={t('date')}>
          <input
            type="date" aria-label={t('dateAria')}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="bg-transparent text-right text-[15px] outline-none"
          />
        </Field>
        <Field icon="clock" label={t('time')}>
          <input
            type="time" aria-label={t('timeAria')}
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="bg-transparent text-right text-[15px] outline-none"
          />
        </Field>
        <Field icon="check" label={t('status')}>
          <PillGroup
            aria-label={t('statusAria')}
            items={[
              { id: 'confirmed', label: t('statusPosted') },
              { id: 'pending', label: t('statusPending') },
            ]}
            value={status}
            onChange={setStatus}
            className="p-0.5 text-xs"
            itemClassName="px-3 py-1"
          />
        </Field>
        <Field icon="edit" label={t('note')}>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-label={t('noteAria')} placeholder={t('notePlaceholder')}
            className="placeholder:text-muted-foreground w-full bg-transparent text-right text-[15px] outline-none"
          />
        </Field>
      </div>

      <button
        type="button"
        onClick={save}
        className="bg-foreground text-background mt-2 flex h-[54px] cursor-pointer items-center justify-center rounded-full text-base font-medium -tracking-[0.2px]"
      >
        {t('save')}
      </button>
    </div>
  );
}
