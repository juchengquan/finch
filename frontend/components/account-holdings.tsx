'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Card } from '@/components/ui/list-card';
import { Edit, Plus, Sync, Trash } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label, labelClassName } from '@/components/ui/label';
import { HideAmount } from '@/components/hidden-amount';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';
import { useMoney } from '@/components/use-money';
import {
  holdingsForAccount,
  holdingValue,
  holdingGainLoss,
  holdingsValueForAccount,
} from '@/shared/select';
import type { Holding } from '@/shared/types/holdings';
import { roundToMinorUnits } from '@/shared/round';
import { cn } from '@/lib/utils';
import { localToday } from '@/shared/local-today';
import type { SyncResult } from '@/lib/store/hydrate';

interface Props {
  accountId: string;
  ledgerId: string;
  /** The account's own currency — used as the default for new holdings. */
  accountCurrency: string;
}

const today = () => localToday();

/** Investment-account holdings panel: lists positions with live valuation +
 *  gain/loss, and offers add / edit (shares + cost basis) / price-update /
 *  delete dialogs. All amounts are in the holding's own currency. */
export function AccountHoldings({ accountId, ledgerId, accountCurrency }: Props) {
  const holdings = useFinanceStore((s) => s.holdings);
  const createHolding = useFinanceStore((s) => s.createHolding);
  const updateHolding = useFinanceStore((s) => s.updateHolding);
  const setHoldingPrice = useFinanceStore((s) => s.setHoldingPrice);
  const deleteHolding = useFinanceStore((s) => s.deleteHolding);
  const { fmtFrom, native, hasRate, display } = useMoney();
  const t = useTranslations('holdings');
  const tCommon = useTranslations('common');

  const rows = holdingsForAccount(holdings, accountId);
  const totalValue = holdingsValueForAccount(holdings, accountId, accountCurrency);
  const totalCost = rows.reduce((s, h) => s + h.costBasis, 0);
  const totalGain = roundToMinorUnits(totalValue - totalCost, accountCurrency);

  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Holding | null>(null);
  const [priceTarget, setPriceTarget] = useState<Holding | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Holding | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);

  return (
    <Card className="overflow-hidden p-0">
      <div className="border-border flex items-center justify-between border-b py-2 pr-2 pl-4">
        <div className="text-[15px] font-semibold">{t('headerCount', { count: rows.length })}</div>
        <Button variant="ghost" size="sm" onClick={() => setAddOpen(true)}>
          <Plus size={13} />{t('addButton')}
        </Button>
      </div>

      {rows.length === 0 ? (
        <div className="px-4 py-8 text-center">
          <div className="text-muted-foreground text-sm">{t('emptyTitle')}</div>
          <div className="text-muted-foreground mt-1 text-xs">
            {t('emptySub')}
          </div>
        </div>
      ) : (
        <>
          {rows.map((h, i) => {
            const value = holdingValue(h);
            const gain = holdingGainLoss(h);
            return (
              <div key={h.id} className={cn('flex items-center gap-3 px-4 py-3', i && 'border-border border-t')}>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px]">{h.symbol}</span>
                    {h.name && <span className="text-muted-foreground truncate text-[13px]">{h.name}</span>}
                  </div>
                  <div className="text-muted-foreground mt-0.5 text-[13px] tabular-nums">
                    {t('sharesLine', {
                      shares: h.shares.toLocaleString(undefined, { maximumFractionDigits: 4 }),
                      cost: native(h.costBasis, h.currency),
                    })}
                    {h.lastPrice != null && h.lastPriceDate && (
                      <>{t('atPrice', { price: native(h.lastPrice, h.currency), date: h.lastPriceDate.replace(/-/g, '/') })}</>
                    )}
                  </div>
                </div>
                <div className="text-right">
                  {value == null ? (
                    <div className="text-muted-foreground text-[13px]">{t('noQuote')}</div>
                  ) : (
                    <>
                      <div className="text-[15px] font-medium tabular-nums">{native(value, h.currency)}</div>
                      {gain != null && (
                        <div className={cn('mt-0.5 text-[13px] tabular-nums', gain >= 0 ? 'text-success' : 'text-destructive')}>
                          {gain >= 0 ? '+' : ''}{native(gain, h.currency)}
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button size="icon" variant="ghost" className="size-8" aria-label={t('updatePriceAria', { symbol: h.symbol })} onClick={() => setPriceTarget(h)}>
                    <Sync size={13} />
                  </Button>
                  <Button size="icon" variant="ghost" className="size-8" aria-label={t('editAria', { symbol: h.symbol })} onClick={() => setEditTarget(h)}>
                    <Edit size={13} />
                  </Button>
                  <Button size="icon" variant="ghost" className="size-8" aria-label={t('deleteAria', { symbol: h.symbol })} onClick={() => setDeleteTarget(h)}>
                    <Trash size={13} />
                  </Button>
                </div>
              </div>
            );
          })}

          <div className="border-border bg-secondary/40 border-t px-4 py-3">
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-muted-foreground">{t('holdingsValue')}</span>
              <span className="font-semibold tabular-nums">{native(totalValue, accountCurrency)}</span>
            </div>
            <div className="text-muted-foreground mt-1 flex items-center justify-between text-[13px]">
              <span>{hasRate(accountCurrency, display) && t('approxPrefix', { amount: fmtFrom(totalValue, accountCurrency) })}</span>
              <span className={cn('tabular-nums', totalGain >= 0 ? 'text-success' : 'text-destructive')}>
                {t('unrealized', { amount: `${totalGain >= 0 ? '+' : ''}${native(totalGain, accountCurrency)}` })}
              </span>
            </div>
          </div>
        </>
      )}

      <AddHoldingDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        accountId={accountId}
        ledgerId={ledgerId}
        defaultCurrency={accountCurrency}
        onCreate={(input) => ownSave(() => createHolding(input))}
      />

      <EditHoldingDialog
        holding={editTarget}
        onClose={() => setEditTarget(null)}
        onSave={async (id, patch) => {
          const res = await ownSave(() => updateHolding(id, patch));
          if (res.ok) {
            toast.success(t('editDialog.updatedToast', { symbol: patch.symbol ?? editTarget?.symbol ?? t('editDialog.updatedFallback') }));
          }
          return res;
        }}
      />

      <PriceDialog
        holding={priceTarget}
        onClose={() => setPriceTarget(null)}
        onSave={async (id, price, date) => {
          const res = await ownSave(() => setHoldingPrice(id, price, date));
          if (res.ok) toast.success(t('priceDialog.updatedToast'));
          return res;
        }}
      />

      <ConfirmDialog
        open={deleteTarget != null}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={t('deleteDialog.title', { symbol: deleteTarget?.symbol ?? '' })}
        description={t('deleteDialog.description')}
        confirmLabel={tCommon('delete')}
        destructive
        busy={deleting}
        onConfirm={async () => {
          if (!deleteTarget || deletingRef.current) return;
          deletingRef.current = true;
          setDeleting(true);
          try {
            const res = await ownSave(() => deleteHolding(deleteTarget.id));
            if (!res.ok) return;
            toast.success(t('deleteDialog.removedToast', { symbol: deleteTarget.symbol }));
            setDeleteTarget(null);
          } finally {
            deletingRef.current = false;
            setDeleting(false);
          }
        }}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Add / Edit / Price dialogs
// ---------------------------------------------------------------------------

interface AddInput {
  accountId: string;
  ledgerId?: string;
  symbol: string;
  name?: string | null;
  shares: number;
  costBasis: number;
  currency?: string;
  lastPrice?: number | null;
  lastPriceDate?: string | null;
}

function AddHoldingDialog({
  open,
  onOpenChange,
  accountId,
  ledgerId,
  defaultCurrency,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string;
  ledgerId: string;
  defaultCurrency: string;
  onCreate: (input: AddInput) => Promise<SyncResult>;
}) {
  const t = useTranslations('holdings.addDialog');
  const tCommon = useTranslations('common');
  const [symbol, setSymbol] = useState('');
  const [name, setName] = useState('');
  const [shares, setShares] = useState('');
  const [costBasis, setCostBasis] = useState('');
  const [lastPrice, setLastPrice] = useState('');
  const [lastPriceDate, setLastPriceDate] = useState(today());
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setSymbol('');
    setName('');
    setShares('');
    setCostBasis('');
    setLastPrice('');
    setLastPriceDate(today());
  };

  const submit = async () => {
    if (saving) return;
    const sym = symbol.trim().toUpperCase();
    if (!sym) return void toast.error(t('errors.symbol'));
    const s = parseFloat(shares);
    if (!Number.isFinite(s) || s <= 0) return void toast.error(t('errors.sharesGt0'));
    const c = parseFloat(costBasis);
    if (!Number.isFinite(c) || c < 0) return void toast.error(t('errors.costGte0'));
    const price = lastPrice === '' ? null : parseFloat(lastPrice);
    if (price !== null && (!Number.isFinite(price) || price < 0)) return void toast.error(t('errors.priceGte0'));
    // Holding currency is locked to the account's currency. Summing values
    // across mixed currencies without conversion would silently corrupt the
    // total — see code-review finding. A foreign-currency position belongs
    // in a foreign-currency investment account.
    setSaving(true);
    try {
      const res = await onCreate({
        accountId,
        ledgerId,
        symbol: sym,
        name: name.trim() || null,
        shares: s,
        costBasis: c,
        currency: defaultCurrency,
        lastPrice: price,
        lastPriceDate: price == null ? null : lastPriceDate,
      });
      // Stay open with the typed values if the server refused it.
      if (!res.ok) return;
      toast.success(t('addedToast', { symbol: sym }));
      reset();
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }} busy={saving}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="h-symbol">{t('symbol')}</Label>
              <Input id="h-symbol" value={symbol} onChange={(e) => setSymbol(e.target.value)} placeholder={t('symbolPlaceholder')} autoFocus />
            </Field>
            <div className="flex flex-col gap-1.5">
              <label data-slot="label" htmlFor="h-currency" className={labelClassName}>{t('currency')}</label>
              <div
                id="h-currency"
                className="border-input bg-muted text-muted-foreground flex h-9 w-full items-center rounded-md border px-3 text-sm"
              >
                {defaultCurrency}
              </div>
            </div>
          </div>
          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="h-name">{t('nameOptional')}</Label>
            <Input id="h-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="h-shares">{t('shares')}</Label>
              <Input id="h-shares" type="number" inputMode="decimal" value={shares} onChange={(e) => setShares(e.target.value)} placeholder={t('sharesPlaceholder')} />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="h-cost">{t('costBasis')}</Label>
              <Input id="h-cost" type="number" inputMode="decimal" value={costBasis} onChange={(e) => setCostBasis(e.target.value)} placeholder={t('costBasisPlaceholder')} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="h-price">{t('priceOptional')}</Label>
              <Input id="h-price" type="number" inputMode="decimal" value={lastPrice} onChange={(e) => setLastPrice(e.target.value)} placeholder={t('pricePlaceholder')} />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="h-pdate">{t('priceDate')}</Label>
              <Input id="h-pdate" type="date" value={lastPriceDate} onChange={(e) => setLastPriceDate(e.target.value)} />
            </Field>
          </div>
        </div>
        <DialogFooter>
          <DialogClose asChild><Button variant="outline" disabled={saving}>{tCommon('cancel')}</Button></DialogClose>
          <Button onClick={submit} disabled={saving}>{t('addButton')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditHoldingDialog({
  holding,
  onClose,
  onSave,
}: {
  holding: Holding | null;
  onClose: () => void;
  onSave: (id: string, patch: { symbol?: string; name?: string | null; shares?: number; costBasis?: number; notes?: string | null }) => Promise<SyncResult>;
}) {
  // Keep the dialog mounted only while there's a target — wrapping the form in
  // a child component means useState seeds from the holding's current values
  // once, on mount, instead of needing an effect to sync them.
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={holding != null} onOpenChange={(o) => !o && onClose()} busy={saving}>
      <DialogContent>
        {holding && <EditHoldingForm key={holding.id} holding={holding} onClose={onClose} onSave={onSave} saving={saving} setSaving={setSaving} />}
      </DialogContent>
    </Dialog>
  );
}

function EditHoldingForm({
  holding,
  onClose,
  onSave,
  saving,
  setSaving,
}: {
  holding: Holding;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
  onSave: (id: string, patch: { symbol?: string; name?: string | null; shares?: number; costBasis?: number; notes?: string | null }) => Promise<SyncResult>;
}) {
  const t = useTranslations('holdings.editDialog');
  const tAdd = useTranslations('holdings.addDialog');
  const tCommon = useTranslations('common');
  const [symbol, setSymbol] = useState(holding.symbol);
  const [name, setName] = useState(holding.name ?? '');
  const [shares, setShares] = useState(String(holding.shares));
  const [costBasis, setCostBasis] = useState(String(holding.costBasis));

  const submit = async () => {
    if (saving) return;
    const sym = symbol.trim().toUpperCase();
    if (!sym) return void toast.error(tAdd('errors.symbol'));
    const s = parseFloat(shares);
    if (!Number.isFinite(s) || s <= 0) return void toast.error(tAdd('errors.sharesGt0'));
    const c = parseFloat(costBasis);
    if (!Number.isFinite(c) || c < 0) return void toast.error(tAdd('errors.costGte0'));
    setSaving(true);
    try {
      const res = await onSave(holding.id, { symbol: sym, name: name.trim() || null, shares: s, costBasis: c });
      if (res.ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('title', { symbol: holding.symbol })}</DialogTitle>
        <DialogDescription>{t('description')}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="he-symbol">{tAdd('symbol')}</Label>
            <Input id="he-symbol" value={symbol} onChange={(e) => setSymbol(e.target.value)} />
          </Field>
          <div className="flex flex-col gap-1.5">
            <label data-slot="label" htmlFor="he-currency" className={labelClassName}>{tAdd('currency')}</label>
            <div
              id="he-currency"
              className="border-input bg-muted text-muted-foreground flex h-9 w-full items-center rounded-md border px-3 text-sm"
            >
              {holding.currency}
            </div>
          </div>
        </div>
        <Field className="flex flex-col gap-1.5">
          <Label htmlFor="he-name">{tAdd('nameOptional')}</Label>
          <Input id="he-name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="he-shares">{tAdd('shares')}</Label>
            <Input id="he-shares" type="number" inputMode="decimal" value={shares} onChange={(e) => setShares(e.target.value)} />
          </Field>
          <HideAmount label={tAdd('costBasis')} className="col-span-2">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="he-cost">{tAdd('costBasis')}</Label>
              <Input id="he-cost" type="number" inputMode="decimal" value={costBasis} onChange={(e) => setCostBasis(e.target.value)} />
            </Field>
          </HideAmount>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving}>{tCommon('cancel')}</Button>
        <Button onClick={submit} disabled={saving}>{tCommon('save')}</Button>
      </DialogFooter>
    </>
  );
}

function PriceDialog({
  holding,
  onClose,
  onSave,
}: {
  holding: Holding | null;
  onClose: () => void;
  onSave: (id: string, price: number | null, date: string | null) => Promise<SyncResult>;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={holding != null} onOpenChange={(o) => !o && onClose()} busy={saving}>
      <DialogContent>
        {holding && <PriceForm key={holding.id} holding={holding} onClose={onClose} onSave={onSave} saving={saving} setSaving={setSaving} />}
      </DialogContent>
    </Dialog>
  );
}

function PriceForm({
  holding,
  onClose,
  onSave,
  saving,
  setSaving,
}: {
  holding: Holding;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
  onSave: (id: string, price: number | null, date: string | null) => Promise<SyncResult>;
}) {
  const t = useTranslations('holdings.priceDialog');
  const tCommon = useTranslations('common');
  const [price, setPrice] = useState(holding.lastPrice != null ? String(holding.lastPrice) : '');
  const [date, setDate] = useState(holding.lastPriceDate ?? today());

  const submit = async () => {
    if (saving) return;
    if (price === '') {
      setSaving(true);
      try {
        const res = await onSave(holding.id, null, null);
        if (res.ok) onClose();
      } finally {
        setSaving(false);
      }
      return;
    }
    const p = parseFloat(price);
    if (!Number.isFinite(p) || p < 0) return void toast.error(t('errors.priceGte0'));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return void toast.error(t('errors.validDate'));
    setSaving(true);
    try {
      const res = await onSave(holding.id, p, date);
      if (res.ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('title', { symbol: holding.symbol })}</DialogTitle>
        <DialogDescription>
          {t('description', { currency: holding.currency })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <HideAmount label={t('price')} className="col-span-2">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="hp-price">{t('price')}</Label>
              <Input id="hp-price" type="number" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} autoFocus />
            </Field>
          </HideAmount>
          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="hp-date">{t('asOf')}</Label>
            <Input id="hp-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving}>{tCommon('cancel')}</Button>
        <Button onClick={submit} disabled={saving}>{tCommon('save')}</Button>
      </DialogFooter>
    </>
  );
}
