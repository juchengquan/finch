'use client';

import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ArrowD, ArrowU, Chev, Check } from '@/components/icons';
import { MobilePage } from '@/components/mobile-page';
import { ScreenHeader } from '@/components/ui/screen-header';
import { RowActions } from '@/components/row-actions';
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
import { useFinanceStore, type Tx } from '@/lib/store';
import { selectTransfers } from '@/lib/select';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { cn } from '@/lib/utils';
import { useHydrated } from '@/components/use-hydrated';
import { PageSkeleton } from '@/components/ui/skeleton';

export default function TransferDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const { active, activeId } = useLedger();
  const { base, native } = useMoney();
  const t = useTranslations('transfers.detail');
  const tTransfer = useTranslations('transfers');
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const allTxns = useFinanceStore((s) => s.transactions);
  const accountRows = useFinanceStore((s) => s.accounts);
  const ledgerRows = useFinanceStore((s) => s.ledgers);
  const updateInterledgerTransfer = useFinanceStore((s) => s.updateInterledgerTransfer);
  const deleteInterledgerTransfer = useFinanceStore((s) => s.deleteInterledgerTransfer);
  const hydrated = useHydrated();

  const tf = selectTransfers(allTxns, accountRows, activeId).find((tr) => tr.id === id);
  const [editing, setEditing] = useState<null | {
    fromAmount: string;
    toAmount: string;
    date: string;
    time: string;
    note: string;
  }>(null);

  if (!tf) {
    // Before the first server load the store is still the seed: a deep link to
    // a real transfer would paint Not Found. Only say it once hydration ends.
    return (
      <MobilePage header={<ScreenHeader title={t('title')} back backHref="/transfers" />}>
        {hydrated
          ? <div className="text-muted-foreground px-5 pt-16 text-center text-sm">{t('notFound')}</div>
          : <PageSkeleton rows={3} />}
      </MobilePage>
    );
  }

  // A transfer between ledgers is two entries. The list row is this ledger's
  // half; the store holds both halves, so the page can show and edit the pair
  // as one thing (#951).
  const isInter = tf.betweenLedgers === true;
  const half = isInter
    ? allTxns.find((tx) => tx.entryId === tf.id && tx.kind === 'interledger')
    : undefined;
  const partner = half?.interledgerLinkId
    ? allTxns.find((tx) => tx.entryId !== half.entryId && tx.interledgerLinkId === half.interledgerLinkId)
    : undefined;
  const signedNative = (tx?: Tx) => (tx ? tx.nativeAmount ?? tx.amount : 0);
  const both = [half, partner].filter((tx): tx is Tx => tx != null);
  const outTx = both.find((tx) => signedNative(tx) < 0);
  const inTx = both.find((tx) => signedNative(tx) > 0);
  // Partner already gone (an older file whose ledger delete took it): show the
  // half alone, never a made-up 0 on the other side.
  const isOrphan = isInter && !partner;
  const accountName = (accountId?: string) =>
    accountId ? accountRows.find((a) => a.id === accountId)?.name ?? '—' : '—';
  const ledgerName = (ledgerId?: string) =>
    ledgerId ? ledgerRows.find((l) => l.id === ledgerId)?.name ?? ledgerId : '—';
  const currencyOf = (tx?: Tx) =>
    tx?.currency ?? (tx ? accountRows.find((a) => a.id === tx.account)?.currency : undefined) ?? 'USD';
  const halfCurrency = currencyOf(half);
  const halfAmount = Math.abs(signedNative(half));

  const fromAmount = isInter ? (isOrphan ? halfAmount : Math.abs(signedNative(outTx))) : tf.amount; // native, sent
  const toAmount = isInter ? (isOrphan ? halfAmount : Math.abs(signedNative(inTx))) : tf.toAmount; // native, received
  const fromCurrency = isInter ? (isOrphan ? halfCurrency : currencyOf(outTx)) : tf.fromCurrency;
  const toCurrency = isInter ? (isOrphan ? halfCurrency : currencyOf(inTx)) : tf.toCurrency;
  const fromName = isInter ? (isOrphan ? accountName(half?.account) : accountName(outTx?.account)) : tf.fromName;
  const toName = isInter ? (isOrphan ? accountName(half?.account) : accountName(inTx?.account)) : tf.toName;
  const fromLedger = isInter ? (isOrphan ? ledgerName(half?.ledgerId) : ledgerName(outTx?.ledgerId)) : active.name;
  const toLedger = isInter ? (isOrphan ? ledgerName(half?.ledgerId) : ledgerName(inTx?.ledgerId)) : active.name;
  const crossCurrency = fromCurrency !== toCurrency;
  // The locked rate is implied by the two amounts (same-currency ⇒ 1).
  const rate = crossCurrency && fromAmount ? Math.round((toAmount / fromAmount) * 1e6) / 1e6 : 1;
  // `amount_base` is the ledger-base figure of the half in view: the store keeps
  // each leg's base in `amount` (native lives in `nativeAmount`).
  const fromLeg = allTxns.find((tx) => tx.transferGroupId === id && tx.amount < 0);
  const amountBase = isInter
    ? (half ? Math.abs(half.amount) : fromAmount)
    : (fromLeg ? Math.abs(fromLeg.amount) : fromAmount);
  const whenStr = `${tf.date}${tf.time ? ` · ${tf.time}` : ''}`;

  const submitEdit = () => {
    if (!editing) return;
    const fromValue = parseFloat(editing.fromAmount);
    if (!fromValue || fromValue <= 0) return void toast.error(tTransfer('editDialog.errors.sent'));
    const toValue = parseFloat(editing.toAmount);
    if (!toValue || toValue <= 0) return void toast.error(tTransfer('editDialog.errors.received'));
    updateInterledgerTransfer(tf.id, {
      fromAmount: fromValue,
      toAmount: toValue,
      date: editing.date,
      // Absent, not null: the native sheet treats nil as "no change", so an
      // empty field leaves the stored value alone.
      time: editing.time || undefined,
      note: editing.note.trim() || undefined,
    });
    toast.success(tTransfer('editDialog.updatedToast'));
    setEditing(null);
  };

  const actions = isInter ? (
    <RowActions
      // An orphan has no pair to edit; the server would refuse it.
      onEdit={isOrphan ? undefined : () => setEditing({
        fromAmount: String(fromAmount),
        toAmount: String(toAmount),
        date: tf.date,
        time: tf.time ?? '',
        note: tf.note ?? '',
      })}
      onDelete={() => {
        deleteInterledgerTransfer(tf.id);
        toast.success(tTransfer('row.deletedToast'));
        router.push('/transfers');
      }}
      confirmTitle={tTransfer('row.deleteTitle')}
      confirmDescription={isOrphan
        ? tTransfer('row.deleteOrphanDescription', { account: fromName ?? '—' })
        : tTransfer('row.deleteDescription', { from: fromName ?? '—', to: toName ?? '—' })}
    />
  ) : undefined;

  return (
    <MobilePage header={<ScreenHeader title={t('title')} back backHref="/transfers" trailing={actions} />}>
      <div className="px-5 pb-[120px]">
        <div className="mb-5 flex items-center gap-2 text-xs text-muted-foreground md:hidden">
          <Link href="/transfers" className="text-muted-foreground">
            {tNav('transfers')}
          </Link>
          <Chev size={11} />
          <span className="font-mono text-foreground">{tf.id}</span>
        </div>

        <div className="px-1 pb-[22px] text-center">
          <div className="mt-1 font-sans text-[52px] tracking-[-1.8px] leading-none">
            {native(fromAmount, fromCurrency)}
          </div>
          {!isOrphan && (
            <div className="mt-1.5 font-sans text-[18px] italic text-secondary-foreground">
              {t('received', { amount: native(toAmount, toCurrency) })}
            </div>
          )}
          <div className="mt-3.5 inline-flex items-center gap-2 rounded-lg bg-secondary px-3 py-1.5 font-mono text-[10px] tracking-[0.6px] text-secondary-foreground">
            <Check size={12} className="text-success" strokeWidth={2} />
            {crossCurrency ? t('rateLocked', { rate, when: whenStr }) : t('posted', { when: whenStr })}
          </div>
        </div>

        <div className="mb-3 hidden justify-end md:flex">{actions}</div>

        <div className="mb-3 rounded-lg border border-border bg-card">
          {isOrphan ? (
            <div className="flex items-center gap-3 p-4">
              <div className={cn(
                'flex h-8 w-8 items-center justify-center rounded-xl',
                signedNative(half) < 0 ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success',
              )}>
                {signedNative(half) < 0 ? <ArrowU size={16} strokeWidth={2} /> : <ArrowD size={16} strokeWidth={2} />}
              </div>
              <div className="flex-1">
                <div className="font-mono text-[9px] tracking-[1px] text-muted-foreground">{t('halfLine', { ledger: fromLedger.toUpperCase() })}</div>
                <div className="mt-0.5 text-sm font-medium">{fromName ?? '—'}</div>
              </div>
              <div className={cn(
                'font-sans text-base font-medium tabular-nums',
                signedNative(half) < 0 ? 'text-destructive' : 'text-success',
              )}>
                {native(signedNative(half), halfCurrency, { signed: true })}
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3 border-b border-dashed border-border p-4">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                  <ArrowU size={16} strokeWidth={2} />
                </div>
                <div className="flex-1">
                  <div className="font-mono text-[9px] tracking-[1px] text-muted-foreground">{t('fromLine', { ledger: fromLedger.toUpperCase() })}</div>
                  <div className="mt-0.5 text-sm font-medium">{fromName ?? '—'}</div>
                </div>
                <div className="font-sans text-base font-medium tabular-nums text-destructive">{native(-fromAmount, fromCurrency)}</div>
              </div>
              <div className="flex items-center gap-3 p-4">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-success/10 text-success">
                  <ArrowD size={16} strokeWidth={2} />
                </div>
                <div className="flex-1">
                  <div className="font-mono text-[9px] tracking-[1px] text-muted-foreground">{t('toLine', { ledger: toLedger.toUpperCase() })}</div>
                  <div className="mt-0.5 text-sm font-medium">{toName ?? '—'}</div>
                </div>
                <div className="font-sans text-base font-medium tabular-nums text-success">{native(toAmount, toCurrency, { signed: true })}</div>
              </div>
            </>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card px-4 py-1">
          {[
            [isInter ? 'interledger_link_id' : 'transfer_group_id', isInter ? half?.interledgerLinkId ?? '—' : tf.id],
            ['amount_base',       t('amountBaseLocked', { amount: native(amountBase, base) })],
            ['exchange_rate',     crossCurrency ? t('rateField', { rate, from: fromCurrency, to: toCurrency }) : t('sameCurrency')],
            ['from_currency',     fromCurrency],
            ['to_currency',       toCurrency],
            ['time',              tf.time ?? '—'],
            ['notes',             tf.note || '—'],
          ].map((r, i) => (
            <div key={r[0]} className={cn('flex items-center justify-between py-3 text-[13px]', i && 'border-t border-border')}>
              <span className="font-mono text-[11px] tracking-[0.4px] text-muted-foreground">{r[0]}</span>
              <span className="text-right">{r[1]}</span>
            </div>
          ))}
        </div>

        <div className="mt-3.5 px-1 text-[11px] leading-relaxed text-muted-foreground">
          {isInter ? t('interledgerExplainer') : t('explainer')}
        </div>
      </div>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tTransfer('editDialog.title')}</DialogTitle>
            <DialogDescription>{tTransfer('editDialog.interledgerDescription')}</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="flex flex-col gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label>{tTransfer('editDialog.sent', { currency: fromCurrency })}</Label>
                <Input type="number" inputMode="decimal" value={editing.fromAmount} onChange={(e) => setEditing((p) => (p ? { ...p, fromAmount: e.target.value } : p))} autoFocus />
              </Field>
              <Field className="flex flex-col gap-1.5">
                <Label>{tTransfer('editDialog.received', { currency: toCurrency })}</Label>
                <Input type="number" inputMode="decimal" value={editing.toAmount} onChange={(e) => setEditing((p) => (p ? { ...p, toAmount: e.target.value } : p))} />
                {(() => {
                  const f = parseFloat(editing.fromAmount);
                  const ta = parseFloat(editing.toAmount);
                  if (!f || !ta) return null;
                  return (
                    <div className="text-muted-foreground text-[11px]">
                      {tTransfer('editDialog.effectiveRate', { rate: (ta / f).toFixed(6), to: toCurrency, from: fromCurrency })}
                    </div>
                  );
                })()}
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field className="flex flex-col gap-1.5">
                  <Label>{tTransfer('editDialog.date')}</Label>
                  <Input type="date" value={editing.date} onChange={(e) => setEditing((p) => (p ? { ...p, date: e.target.value } : p))} />
                </Field>
                <Field className="flex flex-col gap-1.5">
                  <Label>{tTransfer('editDialog.time')}</Label>
                  <Input type="time" value={editing.time} onChange={(e) => setEditing((p) => (p ? { ...p, time: e.target.value } : p))} />
                </Field>
              </div>
              <Field className="flex flex-col gap-1.5">
                <Label>{tTransfer('editDialog.noteOptional')}</Label>
                <Input value={editing.note} onChange={(e) => setEditing((p) => (p ? { ...p, note: e.target.value } : p))} />
              </Field>
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={submitEdit}>{tCommon('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}
