'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Plus } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { CategoryGlyph } from '@/components/category-glyph';
import { Amount } from '@/components/ui/amount';
import { HeaderButton } from '@/components/ui/header-button';
import { ListCard } from '@/components/ui/list-card';
import { MoneyRow } from '@/components/ui/money-row';
import { ScreenHeader } from '@/components/ui/screen-header';
import { EmptyState } from '@/components/empty-state';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { RowActions } from '@/components/row-actions';
import { useFinanceStore } from '@/lib/store';
import { selectTransfers } from '@/lib/select';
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
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { localToday } from '@/lib/local-today';

type Option = { id: string; name: string; ledgerId: string; ledgerName: string; currency: string };

export default function TransfersPage() {
  const router = useRouter();
  const { active, activeId } = useLedger();
  const { native } = useMoney();
  const t = useTranslations('transfers');
  const tCommon = useTranslations('common');
  const createTransfer = useFinanceStore((s) => s.createTransfer);
  const updateTransfer = useFinanceStore((s) => s.updateTransfer);
  const deleteTransfer = useFinanceStore((s) => s.deleteTransfer);
  const createInterledgerTransfer = useFinanceStore((s) => s.createInterledgerTransfer);
  const deleteInterledgerTransfer = useFinanceStore((s) => s.deleteInterledgerTransfer);
  const allTxns = useFinanceStore((s) => s.transactions);
  const accountRows = useFinanceStore((s) => s.accounts);
  const ledgerRows = useFinanceStore((s) => s.ledgers);

  const ledgerName = new Map(ledgerRows.map((l) => [l.id, l.name]));
  const transfers = selectTransfers(allTxns, accountRows, activeId);
  // Every ledger's accounts, the active ledger's first: two accounts in
  // different ledgers make a cross-ledger transfer (#951).
  const accounts: Option[] = accountRows
    .filter((a) => a.isActive !== false)
    .map((a) => ({
      id: a.id,
      name: a.name,
      ledgerId: a.ledgerId,
      ledgerName: ledgerName.get(a.ledgerId) ?? a.ledgerId,
      currency: a.currency,
    }))
    .sort((a, b) => (a.ledgerId === activeId ? -1 : 0) - (b.ledgerId === activeId ? -1 : 0));

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [received, setReceived] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(() => localToday());
  const [time, setTime] = useState(() => new Date().toTimeString().slice(0, 5));
  // The New trigger lives in the mobile header and, for md+, in the page body
  // (the header is md:hidden), so one dialog serves both.
  const [newOpen, setNewOpen] = useState(false);
  const [editing, setEditing] = useState<{
    id: string;
    fromAmount: string;
    toAmount: string;
    fromCurrency: string;
    toCurrency: string;
    date: string;
    time: string;
    note: string;
  } | null>(null);

  const fromAccount = accounts.find((a) => a.id === from);
  const toAccount = accounts.find((a) => a.id === to);
  const fromCurrency = fromAccount?.currency ?? '';
  const toCurrency = toAccount?.currency ?? '';
  const newIsCrossCurrency = !!fromCurrency && !!toCurrency && fromCurrency !== toCurrency;
  const newIsCrossLedger = !!fromAccount && !!toAccount && fromAccount.ledgerId !== toAccount.ledgerId;
  const accountItems = Object.fromEntries(
    accounts.map((a) => [a.id, a.ledgerId !== activeId ? `${a.name} · ${a.ledgerName}` : a.name]),
  );

  const submitEdit = () => {
    if (!editing) return;
    const fromValue = parseFloat(editing.fromAmount);
    if (!fromValue || fromValue <= 0) return void toast.error(t('editDialog.errors.sent'));
    const isCross = editing.fromCurrency !== editing.toCurrency;
    const toValue = isCross ? parseFloat(editing.toAmount) : fromValue;
    if (isCross && (!toValue || toValue <= 0)) return void toast.error(t('editDialog.errors.received'));
    updateTransfer(editing.id, {
      fromAmount: fromValue,
      toAmount: isCross ? toValue : undefined,
      date: editing.date,
      time: editing.time || null,
      note: editing.note.trim() || null,
    });
    toast.success(t('editDialog.updatedToast'));
    setEditing(null);
  };

  // Default the from/to selects to the first two accounts once they're loaded.
  if (accounts.length && !accounts.some((a) => a.id === from)) setFrom(accounts[0].id);
  if (accounts.length > 1 && !accounts.some((a) => a.id === to)) setTo(accounts[1].id);

  const save = () => {
    const value = parseFloat(amount);
    if (!value || value <= 0) return toast.error(t('newDialog.errors.amount'));
    if (from === to) return toast.error(t('newDialog.errors.sameAccount'));
    const recv = received ? parseFloat(received) : undefined;
    if (received && (!recv || recv <= 0)) return toast.error(t('newDialog.errors.received'));
    const trimmedNote = note.trim() || undefined;
    if (newIsCrossLedger) {
      // Two complete entries, one per ledger, written as one transfer.
      createInterledgerTransfer({
        fromAccountId: from,
        toAccountId: to,
        fromAmount: value,
        toAmount: recv,
        date,
        time: time || undefined,
        note: trimmedNote,
      });
    } else {
      createTransfer({
        fromAccountId: from,
        toAccountId: to,
        fromAmount: value,
        toAmount: newIsCrossCurrency ? recv : undefined,
        date,
        time: time || undefined,
        note: trimmedNote,
      });
    }
    toast.success(t('newDialog.createdToast'));
    setAmount('');
    setReceived('');
    setNote('');
    setNewOpen(false);
  };

  const newTransferDialog = (
    <Dialog open={newOpen} onOpenChange={setNewOpen}>
      <DialogTrigger asChild>
        <HeaderButton aria-label={t('newAria')}><Plus size={18} /></HeaderButton>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('newDialog.title')}</DialogTitle>
          <DialogDescription>
            {newIsCrossLedger
              ? t('newDialog.crossLedgerDescription')
              : t('newDialog.description', { ledger: active.name })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Field className="flex flex-col gap-1.5">
            <Label>{t('newDialog.from')}</Label>
            <Select value={from} onValueChange={setFrom} items={accountItems}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {accountItems[a.id]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field className="flex flex-col gap-1.5">
            <Label>{t('newDialog.to')}</Label>
            <Select value={to} onValueChange={setTo} items={accountItems}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {accountItems[a.id]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground w-10 text-xs">{fromCurrency || t('newDialog.sentFallback')}</span>
            <Input type="number" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
            <Input type="date" aria-label={t('newDialog.dateAria')} value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
            <Input type="time" aria-label={t('newDialog.timeAria')} value={time} onChange={(e) => setTime(e.target.value)} className="w-28" />
          </div>
          {(newIsCrossLedger || newIsCrossCurrency) && (
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground w-10 text-xs">{toCurrency}</span>
              <Input
                type="number"
                inputMode="decimal"
                placeholder={t('newDialog.receivedPlaceholder')}
                value={received}
                onChange={(e) => setReceived(e.target.value)}
              />
            </div>
          )}
          <Input placeholder={t('newDialog.noteOptional')} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{tCommon('cancel')}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button onClick={save}>{t('newDialog.submit')}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return (
    <MobilePage header={<ScreenHeader title={t('title')} back backHref="/accounts" trailing={newTransferDialog} />}>
      <PageBody>
        <div className="mb-4 flex items-center justify-between gap-3">
          <p className="text-muted-foreground text-sm">{t('intro')}</p>
          {/* Desktop: the only New control was the mobile header trigger. */}
          <Button size="sm" variant="outline" className="hidden shrink-0 md:flex" onClick={() => setNewOpen(true)}>
            <Plus size={14} />
            {t('newButton')}
          </Button>
        </div>

        {transfers.length === 0 && (
          <EmptyState
            icon="swap"
            title={t('empty.title')}
            description={t('empty.description')}
          />
        )}

        {transfers.length > 0 && <ListCard>{transfers.map((tg) => (
          <MoneyRow
            key={tg.id}
            leading={<CategoryGlyph kind="transfer" />}
            title={`${tg.fromName ?? '—'} → ${tg.toName ?? '—'}`}
            badges={tg.betweenLedgers && (
              <span className="bg-secondary text-secondary-foreground shrink-0 rounded-full px-2 text-[11px] leading-[18px]">
                {t('row.betweenLedgers')}
              </span>
            )}
            subtitle={[
              tg.date.replace(/-/g, '/'),
              tg.time?.slice(0, 5),
              tg.fromCurrency !== tg.toCurrency && tg.amount > 0
                ? `→ ${native(tg.toAmount, tg.toCurrency)} @ ${(tg.toAmount / tg.amount).toFixed(4)}`
                : null,
              tg.note,
            ].filter(Boolean).join(' · ')}
            amount={<Amount value={tg.amount} currency={tg.fromCurrency} />}
            stripe="transfer"
            trailing={
              // A cross-ledger pair is edited as one thing on its detail page,
              // where both halves' amounts are in view (#951).
              tg.betweenLedgers ? (
              <RowActions
                onEdit={() => router.push(`/transfers/${tg.id}`)}
                onDelete={() => { deleteInterledgerTransfer(tg.id); toast.success(t('row.deletedToast')); }}
                confirmTitle={t('row.deleteTitle')}
                confirmDescription={t('row.deleteDescription', { from: tg.fromName ?? '—', to: tg.toName ?? '—' })}
              />
            ) : (
              <RowActions
                onEdit={() => setEditing({
                  id: tg.id,
                  fromAmount: String(tg.amount),
                  toAmount: String(tg.toAmount),
                  fromCurrency: tg.fromCurrency,
                  toCurrency: tg.toCurrency,
                  date: tg.date,
                  time: tg.time ?? '',
                  note: tg.note ?? '',
                })}
                onDelete={() => { deleteTransfer(tg.id); toast.success(t('row.deletedToast')); }}
                confirmTitle={t('row.deleteTitle')}
                confirmDescription={t('row.deleteDescription', { from: tg.fromName ?? '—', to: tg.toName ?? '—' })}
              />
            )
            }
          />
        ))}</ListCard>}
      </PageBody>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('editDialog.title')}</DialogTitle>
            <DialogDescription>{t('editDialog.description')}</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="flex flex-col gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label>{t('editDialog.sent', { currency: editing.fromCurrency })}</Label>
                <Input type="number" inputMode="decimal" value={editing.fromAmount} onChange={(e) => setEditing((p) => (p ? { ...p, fromAmount: e.target.value } : p))} autoFocus />
              </Field>
              {editing.fromCurrency !== editing.toCurrency && (
                <Field className="flex flex-col gap-1.5">
                  <Label>{t('editDialog.received', { currency: editing.toCurrency })}</Label>
                  <Input type="number" inputMode="decimal" value={editing.toAmount} onChange={(e) => setEditing((p) => (p ? { ...p, toAmount: e.target.value } : p))} />
                  {(() => {
                    const f = parseFloat(editing.fromAmount);
                    const ta = parseFloat(editing.toAmount);
                    if (!f || !ta) return null;
                    return (
                      <div className="text-muted-foreground text-[11px]">
                        {t('editDialog.effectiveRate', { rate: (ta / f).toFixed(6), to: editing.toCurrency, from: editing.fromCurrency })}
                      </div>
                    );
                  })()}
                </Field>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field className="flex flex-col gap-1.5">
                  <Label>{t('editDialog.date')}</Label>
                  <Input type="date" value={editing.date} onChange={(e) => setEditing((p) => (p ? { ...p, date: e.target.value } : p))} />
                </Field>
                <Field className="flex flex-col gap-1.5">
                  <Label>{t('editDialog.time')}</Label>
                  <Input type="time" value={editing.time} onChange={(e) => setEditing((p) => (p ? { ...p, time: e.target.value } : p))} />
                </Field>
              </div>
              <Field className="flex flex-col gap-1.5">
                <Label>{t('editDialog.noteOptional')}</Label>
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
