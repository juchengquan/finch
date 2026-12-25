'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChargeNote } from '@/components/charge-note';
import { useAddExpense } from '@/components/add-expense-dialog';
import { ArrowD, ArrowU, Banknote, Calendar, Copy, Grid, Note, Seal, Split, Sync, Trash, Wallet } from '@/components/icons';
import { AccountRow, CategoryRow, CurrencyPicker, MerchantRow, TagRow, useCategoryPath } from '@/components/form-pickers';
import { FORM_BAR_PILL, FORM_BODY, FormAlert, FormBar } from '@/components/form-sheet';
import { RefundForm } from '@/components/refund-form';
import { RefundOfRow } from '@/components/refund-of-row';
import { SplitEditor, biggestPart, firstSplit } from '@/components/split-editor';
import { StatusRow } from '@/components/status-row';
import { ReceiptsRow } from '@/components/transaction-attachments';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import {
  FORM_INPUT, FormActionRow, FormCard, FormControlRow, FormRow, FormNumberRow, FormTextRow, RowNote,
} from '@/components/ui/form-row';
import { PillGroup } from '@/components/ui/pill-group';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useErrorText } from '@/components/use-error-text';
import { useHydrated } from '@/components/use-hydrated';
import { useFormWork, useOnce, type FormWork, type Leaving } from '@/components/use-leave-guard';
import { HiddenAmount } from '@/components/hidden-amount';
import { useMoney } from '@/components/use-money';
import { useUndoToast } from '@/components/use-undo-toast';
import { useRowLinkLabel } from '@/components/use-row-link';
import { findTransaction, useTransaction, type LiveTransaction } from '@/components/use-transaction';
import { duplicateStart } from '@/lib/add-start';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';
import {
  EMPTY_DRAFT, accountCharge, buildEdit, change, changeAccount, changeCurrency, changeKind, changeRefundOf, conflicts, editedKeys,
  isDirty, keepMine, problems, settle, shown, takeTheirs, type DraftProblem, type EditableKind, type TxDraft,
} from '@/lib/transaction-edit';
import { cleanAmount } from '@/lib/number-text';
import type { SnapshotKey } from '@/shared/transaction-snapshot';
import { txnDetailActions } from '@/lib/txn-detail-actions';
import { cn } from '@/lib/utils';

export interface TransactionViewProps {
  /** A row's id or an entry's. */
  id: string;
  /** Leave the view: asks first when there are unsaved changes. */
  leave: (leaving?: Leaving) => void;
  /** Saved or deleted: close without asking. */
  onDone: () => void;
  /** What leaving would interrupt. */
  onWork: (work: FormWork) => void;
  openTransaction: (id: string) => void;
  /** A category was chosen by hand and saved; there is no rule for it yet. */
  onCategorised?: (merchant: string, categoryId: string) => void;
}

const isTransfer = (tx: Tx) => tx.kind === 'transfer' || tx.kind === 'interledger';

/**
 * A transaction with everything in it, editable in place. Nothing is written until
 * ✓, and then all of it at once (lib/transaction-edit.ts); receipts follow, because
 * each is an upload of its own.
 */
export function TransactionView(props: TransactionViewProps) {
  const t = useTranslations('txn');
  const hydrated = useHydrated();
  const row = useTransaction(props.id);
  // What was on screen last, for the moment between deleting it and the view closing.
  const [last, setLast] = useState(row);
  // A new amount can give a transfer's half another row; the entry stays the same.
  const entry = useTransaction(last?.entryId ?? '');
  const found = row ?? entry;
  if (found && found !== last) setLast(found);
  const [deleted, setDeleted] = useState(false);
  const live = found ?? (deleted ? last : null);

  if (!live) {
    return (
      <>
        <FormBar title={t('title')} onClose={() => props.leave()} onSave={() => {}} saveDisabled />
        {hydrated ? <p className="text-muted-foreground px-6 py-20 text-center text-sm">{t(last ? 'deletedElsewhere' : 'notFound')}</p> : <PageSkeleton rows={5} />}
      </>
    );
  }
  return <OpenTransaction {...props} live={live} onDeleted={() => setDeleted(true)} />;
}

/** What a save that did not go through left behind. */
type Failure =
  | { kind: 'edit'; error: unknown; unknown?: boolean }
  | { kind: 'receipts'; names: string[]; savedRest: boolean };

function OpenTransaction({
  live, leave, onDone, onWork, openTransaction, onCategorised, onDeleted,
}: TransactionViewProps & { live: LiveTransaction; onDeleted: () => void }) {
  const t = useTranslations('txn');
  const tCommon = useTranslations('common');
  const errorText = useErrorText();
  const { native, privacy } = useMoney();
  const rowLinkLabel = useRowLinkLabel();
  const pathOf = useCategoryPath();
  const accounts = useFinanceStore((s) => s.accounts);
  const ledgers = useFinanceStore((s) => s.ledgers);
  const rates = useFinanceStore((s) => s.exchangeRates);
  const transactions = useFinanceStore((s) => s.transactions);
  const editTransaction = useFinanceStore((s) => s.editTransaction);
  const uploadAttachments = useFinanceStore((s) => s.uploadAttachments);
  const deleteTransaction = useFinanceStore((s) => s.deleteTransaction);
  const undoToast = useUndoToast();
  const { openAddExpense } = useAddExpense();

  const { tx, other, entryId, snapshot, receipts } = live;
  const [draft, setDraft] = useState<TxDraft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  /** How often ✓ found something to put right. From the first time on the fields say
   *  what is wrong with them. */
  const [checks, setChecks] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refunding, setRefunding] = useState(false);
  // In privacy mode the fields would show what every other figure hides.
  const [revealed, setRevealed] = useState(false);

  const ledgerId = tx.ledgerId ?? 'personal';
  const base = ledgers.find((l) => l.id === ledgerId)?.base ?? 'USD';
  const accountOf = (id: string | undefined) => accounts.find((a) => a.id === id);
  const otherCurrency = other?.currency ?? accountOf(other?.account)?.currency ?? '';
  const facts = useMemo(
    () => ({ entryId, tags: tx.tags ?? [], attachmentIds: receipts.map((r) => r.id) }),
    [entryId, tx.tags, receipts],
  );

  const d = settle(draft, snapshot);
  const now = shown(d, snapshot, facts.tags, otherCurrency);
  const currency = now.currency || accountOf(now.account)?.currency || base;
  const dirty = isDirty(d, snapshot, facts);
  const clashes = conflicts(d, snapshot);
  const wrong = checks > 0 ? problems(d, snapshot) : [];
  const edit = (edits: Parameters<typeof change>[2]) => setDraft(change(d, snapshot, edits));

  useFormWork(onWork, dirty, busy, failure?.kind === 'edit' && failure.unknown);

  const failureReason = failure?.kind === 'edit' ? errorText(failure.error) : null;
  const actions = txnDetailActions(tx);
  const transfer = isTransfer(tx);
  const between = tx.kind === 'interledger';
  const orphan = between && !other;
  const paidFromSeveral = !transfer && live.legs.length > 1;
  const kind = now.kind as EditableKind | 'transfer' | 'interledger' | 'adjustment';
  // What a new type means for a split, and for money on several accounts, isn't
  // settled, so those keep the one they have.
  const canRetype = !transfer && kind !== 'adjustment' && !paidFromSeveral;
  const income = kind === 'income';
  const hidden = privacy && !revealed;
  const copy = duplicateStart(live, accounts);

  const edits = editedKeys(d, snapshot);
  const moneyTouched = edits.some((k) => ['amount', 'currency', 'account', 'date', 'kind'].includes(k));
  // Typed in another currency than the account's: what the account is charged once it is
  // worked out again. A new date alone, or an account in the same currency, keeps the
  // figure that was booked (`updateTransaction`).
  const account = accountOf(now.account);
  const recharged = edits.includes('amount') || edits.includes('currency')
    || (edits.includes('account') && account?.currency !== accountOf(snapshot.account)?.currency);
  const charge = recharged && !transfer && !paidFromSeveral && account
    ? accountCharge(now.amount, currency, account.currency, now.date || snapshot.date, rates)
    : null;
  const noCharge = charge !== null && ('missing' in charge || charge.charged === 0);

  const save = useOnce(async () => {
    if (!dirty) return onDone();
    if (clashes.length > 0 || noCharge || problems(d, snapshot).length > 0) {
      setChecks((n) => n + 1);
      if (noCharge) setRevealed(true);
      return;
    }
    setBusy(true);
    setFailure(null);
    const request = buildEdit(d, snapshot, facts);
    if (request) {
      const result = await editTransaction(request);
      if (!result.ok) {
        // The store holds the server's answer by now. When nothing of the draft is
        // left to save, the save had gone through and only its answer got lost.
        const after = findTransaction(useFinanceStore.getState(), entryId);
        const left = after && buildEdit(settle(d, after.snapshot), after.snapshot, {
          entryId, tags: after.tx.tags, attachmentIds: after.receipts.map((r) => r.id),
        });
        if (!after || left) {
          setFailure({ kind: 'edit', error: result.error, unknown: result.unknown });
          setBusy(false);
          return;
        }
      }
    }
    // Saved. Only the receipts are left to do, now and on any retry.
    if (d.files.length > 0) {
      const { failed } = await uploadAttachments(entryId, d.files);
      setDraft({ ...EMPTY_DRAFT, files: failed.map((f) => f.file) });
      if (failed.length > 0) {
        setFailure({ kind: 'receipts', names: failed.map((f) => f.file.name), savedRest: request !== null });
        setBusy(false);
        return;
      }
    }
    const category = editedKeys(d, snapshot).includes('category') && !d.adoptedCategory ? now.category : null;
    toast.success(t('saved'));
    if (category && now.merchant.trim()) onCategorised?.(now.merchant.trim(), category);
    onDone();
  });

  const remove = () => {
    onDeleted();
    // A refusal is told by the store, which also brings it back.
    void deleteTransaction(tx.id).then((r) => {
      if (r.ok) undoToast({ message: t('deleteDialog.deletedToast'), count: 1, undo: r.undo });
    });
    setConfirmDelete(false);
    onDone();
  };

  const says = (key: DraftProblem) => (wrong.includes(key) ? t(`errors.${key}`) : undefined);
  const link = rowLinkLabel(tx);
  const title = between ? link ?? t('kinds.interledger') : t(`kinds.${kind}`);
  const amountField = (which: 'amount' | 'otherAmount', label: string, unit: string, note?: ReactNode) => {
    const text = which === 'amount' ? now.amountText : now.otherAmountText;
    if (hidden) return <HiddenAmount label={label} onShow={() => setRevealed(true)} />;
    return (
      <FormNumberRow
        icon={Banknote}
        tone="amount"
        label={label}
        value={text}
        read={cleanAmount}
        onValue={(text) => edit(which === 'amount'
          ? { amount: text, converted: false, rateMissing: undefined }
          : { otherAmount: text })}
        placeholder="0"
        className="tabular-nums"
        error={says(which)}
        note={note}
        trailing={which === 'amount' && !transfer && kind !== 'adjustment'
          ? <CurrencyPicker inline label={t('fields.currency')} value={unit} onChange={(code) => code !== unit && setDraft(changeCurrency(d, snapshot, code))} />
          : <span className="text-muted-foreground text-[15px]">{unit}</span>}
      />
    );
  };

  /** What a row in another currency is booked at in the ledger's own. Of a transfer
   *  between ledgers only this ledger's half says it. */
  const booked = (leg: Tx | undefined, from: string) => leg && leg.ledgerId === tx.ledgerId && from !== base && !hidden && !moneyTouched && (
    <RowNote>{t('fx.locked', { amount: native(Math.abs(leg.amount), base), rate: rateText(leg), from, to: base, date: leg.date })}</RowNote>
  );
  const amountNote = d.rateMissing
    ? <RowNote tone="warning">{t('rateMissing', d.rateMissing)}</RowNote>
    : charge && account
      ? <ChargeNote charge={charge} account={account} date={now.date} incoming={now.amount > 0} refused={checks > 0} />
    // A transfer keeps the rate it was made at, so nothing is announced for one.
    : moneyTouched && !transfer && currency !== base
      ? <RowNote>{t('fx.onSave', { currency: base, date: now.date })}</RowNote>
      : booked(tx, currency);

  const dateRow = (
    <FormRow
      icon={Calendar}
      tone="date"
      label={t('fields.when')}
      note={(says('date') || says('time')) && <RowNote tone="error">{says('date') ?? says('time')}</RowNote>}
    >
      <span className="flex flex-wrap gap-x-4">
        <input type="date" aria-label={t('fields.date')} value={now.date} onChange={(e) => edit({ date: e.target.value })} className={cn(FORM_INPUT, 'w-auto')} />
        <input type="time" aria-label={t('fields.time')} value={now.time} onChange={(e) => edit({ time: e.target.value })} className={cn(FORM_INPUT, 'w-auto')} />
      </span>
    </FormRow>
  );
  const noteRow = (
    <FormTextRow
      icon={Note}
      label={t('fields.note')}
      value={now.note}
      onChange={(e) => edit({ note: e.target.value })}
      placeholder={t('fields.notePlaceholder')}
    />
  );
  const fixedAccount = (icon: typeof Wallet, label: string, leg: Tx | undefined) => (
    <FormRow icon={icon} tone="account" label={label}>
      {accountOf(leg?.account)?.name ?? '—'}
      {between && leg && <span className="text-muted-foreground"> · {ledgers.find((l) => l.id === leg.ledgerId)?.name ?? leg.ledgerId}</span>}
    </FormRow>
  );

  // The two sides of a transfer, whichever of them is open.
  const sides = snapshot.amount < 0 || !other ? { from: tx, to: other } : { from: other, to: tx };
  const [sent, received] = snapshot.amount < 0 ? (['amount', 'otherAmount'] as const) : (['otherAmount', 'amount'] as const);
  const unitOf = (side: Tx | undefined) => side?.currency ?? accountOf(side?.account)?.currency ?? '';
  const oneAmount = tx.kind === 'transfer' && unitOf(sides.from) === unitOf(sides.to);
  const [sentValue, receivedValue] = [now[sent], now[received]].map((v) => Math.abs(v ?? 0));

  const refunds = transactions.filter((r) => r.kind === 'refund' && r.refundedTransactionId === tx.id);
  const parts = tx.groupId ? transactions.filter((p) => p.groupId === tx.groupId) : paidFromSeveral ? live.legs : [];

  return (
    <>
      <FormBar
        title={title}
        center={canRetype && (
          <PillGroup
            aria-label={t('fields.kind')}
            items={(['expense', 'income', 'refund'] as const).map((id) => ({ id, label: t(`kinds.${id}`) }))}
            value={kind as EditableKind}
            onChange={(next) => setDraft(changeKind(d, snapshot, next))}
            disabled={busy || now.splits !== null}
            className="p-0.5"
            itemClassName={FORM_BAR_PILL}
          />
        )}
        onClose={() => leave()}
        onSave={save}
        saving={busy}
      />
      <div className={FORM_BODY} aria-busy={busy} inert={busy}>
        {failure?.kind === 'edit' && (failure.unknown || failureReason) && (
          <FormAlert>
            {/* Without an answer it isn't known. What is still unsaved is what differs. */}
            {failure.unknown ? t('failure.noAnswer') : t('failure.edit', { reason: failureReason! })}
          </FormAlert>
        )}
        {failure?.kind === 'receipts' && (
          <FormAlert>
            {t(failure.savedRest ? 'failure.receiptsAfterSave' : 'failure.receipts', { count: failure.names.length, names: failure.names.join(', ') })}
          </FormAlert>
        )}
        {wrong.length > 0 && <FormAlert key={checks}>{wrong.map((p) => <div key={p}>{t(`errors.${p}`)}</div>)}</FormAlert>}
        {clashes.map((key) => (
          <Conflict
            key={key}
            field={t(`conflict.fields.${key}`)}
            theirs={describe(key, live, { native, accountOf, pathOf, t, currency: snapshot.currency || base, otherCurrency })}
            onKeep={() => setDraft(keepMine(d, snapshot, key))}
            onTake={() => setDraft(takeTheirs(d, key))}
          />
        ))}

        {transfer ? (
          <FormCard>
            {orphan ? (
              <>
                {fixedAccount(Wallet, t('fields.account'), tx)}
                <FormRow icon={Banknote} tone="amount" label={t('fields.amount')}>{native(snapshot.amount, currency)}</FormRow>
                <FormRow icon={Calendar} tone="date" label={t('fields.when')}>{[tx.date, tx.time].filter(Boolean).join(' ')}</FormRow>
              </>
            ) : (
              <>
                {fixedAccount(ArrowU, t('fields.from'), sides.from)}
                {fixedAccount(ArrowD, t('fields.to'), sides.to)}
                {oneAmount ? amountField('amount', t('fields.amount'), currency, amountNote) : (
                  <>
                    {amountField(sent, t('fields.sent'), unitOf(sides.from), booked(sides.from, unitOf(sides.from)))}
                    {amountField(received, t('fields.received'), unitOf(sides.to), (
                      <>
                        {!hidden && sentValue > 0 && receivedValue > 0 && unitOf(sides.from) !== unitOf(sides.to) && (
                          <RowNote>{t('fx.effective', { rate: (receivedValue / sentValue).toFixed(6), to: unitOf(sides.to), from: unitOf(sides.from) })}</RowNote>
                        )}
                        {booked(sides.to, unitOf(sides.to))}
                      </>
                    ))}
                  </>
                )}
                {dateRow}
              </>
            )}
          </FormCard>
        ) : (
          <FormCard>
            {paidFromSeveral ? (
              <FormRow icon={Wallet} tone="account" label={t('fields.account')} note={<RowNote>{t('severalAccounts')}</RowNote>}>
                {t('accounts', { count: live.legs.length })}
              </FormRow>
            ) : (
              <AccountRow
                ledgerId={ledgerId}
                value={now.account}
                onChange={(id) => setDraft(changeAccount(d, snapshot, id, (a) => accountOf(a)?.currency, rates))}
              />
            )}
            {paidFromSeveral
              ? <FormRow icon={Banknote} tone="amount" label={t('fields.amount')}><Amount value={live.legs.reduce((sum, l) => sum + l.amount, 0)} kind="inherit" /></FormRow>
              : amountField(
                'amount',
                // Its sign can't be changed, so it is said.
                t(kind !== 'adjustment' ? 'fields.amount' : snapshot.amount < 0 ? 'fields.adjustDown' : 'fields.adjustUp'),
                currency, amountNote,
              )}
            {dateRow}
            {kind === 'adjustment' ? null : paidFromSeveral ? (
              <FormRow icon={Grid} tone="category" label={t('fields.category')}>{pathOf(tx.category) ?? tCommon('uncategorized')}</FormRow>
            ) : now.splits ? (
              <FormRow icon={Grid} tone="category" label={t('fields.category')}>{t('split.summary', { count: now.splits.length })}</FormRow>
            ) : (
              <CategoryRow ledgerId={ledgerId} income={income} value={now.category} onChange={(category) => edit({ category, adoptedCategory: false })} allowNone />
            )}
            <MerchantRow value={now.merchant} onChange={(merchant) => edit({ merchant })} />
            {kind === 'refund' && (
              <RefundOfRow
                refund={entryId}
                ledgerId={ledgerId}
                amount={Math.abs(tx.amount)}
                value={now.refundOf}
                unlinked={snapshot.kind === 'refund' && now.refundOf === null}
                error={says('refundOf')}
                onChange={(purchase) => setDraft(changeRefundOf(d, snapshot, purchase))}
              />
            )}
          </FormCard>
        )}
        {between && <p className="text-muted-foreground px-4 text-[13px] leading-snug">{t(orphan ? 'orphanHint' : 'betweenHint')}</p>}

        {now.splits && !hidden && (
          <SplitEditor
            rows={now.splits}
            amount={Math.abs(now.amount)}
            currency={currency}
            ledgerId={ledgerId}
            income={income}
            // Without the split the category it was filed under stays, as on iOS.
            onChange={(splits) => edit(splits.length === 0 ? { splits, category: d.category ?? biggestPart(now.splits!) } : { splits })}
          />
        )}

        <FormCard>
          <StatusRow value={now.status} onChange={between && !tx.pending ? undefined : (status) => edit({ status })} />
          {now.status === 'confirmed' && (
            <FormControlRow
              icon={Seal}
              label={t('fields.reviewed')}
              control={<Switch aria-label={t('fields.reviewed')} checked={now.reviewed} onCheckedChange={(reviewed) => edit({ reviewed })} />}
            />
          )}
          <TagRow
            ledgerId={ledgerId}
            value={now.tags}
            added={d.newTags}
            onToggle={(id) => setDraft(toggleTag(d, facts.tags, now.tags, id))}
            onCreate={(tag) => setDraft({ ...d, newTags: [...d.newTags, tag] })}
          />
        </FormCard>

        <FormCard>
          <ReceiptsRow
            receipts={receipts}
            removed={d.removeFiles}
            files={d.files}
            onFiles={(files) => setDraft({ ...d, files })}
            onRemoved={(removeFiles) => setDraft({ ...d, removeFiles })}
          />
          {orphan ? <FormRow icon={Note} label={t('fields.note')}>{tx.note || '—'}</FormRow> : noteRow}
        </FormCard>

        {parts.length > 1 && (
          <Section title={t('parts.title')}>
            {parts.map((p) => {
              const row = (
                <>
                  <span className="min-w-0 flex-1 truncate">{accountOf(p.account)?.name ?? '—'}</span>
                  <Amount value={p.nativeAmount ?? p.amount} currency={p.currency} kind="inherit" className="tabular-nums" />
                </>
              );
              return p.id === tx.id || paidFromSeveral
                ? <div key={p.id} aria-current={p.id === tx.id || undefined} className="flex min-h-11 items-center gap-3 px-4 py-2 text-[15px] aria-[current]:font-medium">{row}</div>
                : <button key={p.id} type="button" onClick={() => openTransaction(p.id)} className={PLAIN_ROW}>{row}</button>;
            })}
          </Section>
        )}
        {refunds.length > 0 && <Refunds of={tx} refunds={refunds} openTransaction={openTransaction} />}

        <FormCard>
          {actions.split && !now.splits && !hidden && (
            <FormActionRow
              icon={Split}
              disabled={!(Math.abs(now.amount) > 0)}
              onClick={() => setDraft(change(takeTheirs(d, 'category'), snapshot, { splits: firstSplit(Math.abs(now.amount), currency, now.category) }))}
            >
              {t('actions.split')}
            </FormActionRow>
          )}
          {actions.refund && <FormActionRow icon={Sync} onClick={() => setRefunding(true)}>{t('actions.refund')}</FormActionRow>}
          {/* A copy of what is saved: unsaved changes are asked about first. */}
          {copy && <FormActionRow icon={Copy} onClick={() => leave({ then: () => openAddExpense(copy) })}>{t('actions.duplicate')}</FormActionRow>}
          <FormActionRow icon={Trash} tone="destructive" onClick={() => setConfirmDelete(true)}>{t('actions.delete')}</FormActionRow>
        </FormCard>
      </div>

      <RefundForm open={refunding} onClose={() => setRefunding(false)} purchase={tx} />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('deleteDialog.title')}
        description={(
          <>
            {t('deleteDialog.description', { merchant: transfer ? title : tx.merchant, amount: native(Math.abs(tx.nativeAmount ?? tx.amount), snapshot.currency || base) })}
            {between
              ? ` ${t(orphan ? 'deleteDialog.interledgerOrphanHint' : 'deleteDialog.interledgerHint')}`
              : transfer
                ? ` ${t('deleteDialog.transferHint')}`
                : tx.groupId
                  // A grid member is its own transaction: the siblings stay.
                  ? ` ${t('deleteDialog.groupHint')}`
                  : paidFromSeveral ? ` ${t('deleteDialog.splitHint')}` : ''}
          </>
        )}
        confirmLabel={tCommon('delete')}
        destructive
        onConfirm={remove}
      />
    </>
  );
}

const PLAIN_ROW = 'hover:bg-muted/50 focus-visible:ring-ring/60 flex min-h-11 w-full cursor-pointer items-center gap-3 px-4 py-2 text-left text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-inset';

/** The rate a foreign amount was booked at. */
function rateText(tx: Tx): string {
  const typed = tx.nativeAmount ?? tx.amount;
  return (typed !== 0 ? Math.abs(tx.amount / typed) : 1).toFixed(6);
}

/** Put a tag on or take it off, on top of the ones the transaction has. */
function toggleTag(d: TxDraft, live: readonly string[], showing: readonly string[], id: string): TxDraft {
  const on = showing.includes(id);
  if (d.newTags.some((n) => n.id === id)) return { ...d, newTags: d.newTags.filter((n) => n.id !== id) };
  const [addTags, removeTags] = [d.addTags, d.removeTags].map((list) => list.filter((x) => x !== id));
  if (on === live.includes(id)) (on ? removeTags : addTags).push(id);
  return { ...d, addTags, removeTags };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-muted-foreground mb-2 px-4 text-[13px] font-semibold">{title}</h3>
      <FormCard>{children}</FormCard>
    </section>
  );
}

function Refunds({ of, refunds, openTransaction }: { of: Tx; refunds: Tx[]; openTransaction: (id: string) => void }) {
  const t = useTranslations('txn.refunds');
  const total = refunds.reduce((sum, r) => sum + Math.abs(r.amount), 0);
  const spent = Math.abs(of.amount);
  return (
    <Section title={t('title')}>
      {refunds.map((r) => (
        <button key={r.id} type="button" onClick={() => openTransaction(r.id)} className={PLAIN_ROW}>
          <span className="text-muted-foreground min-w-0 flex-1">{r.date}</span>
          <Amount value={Math.abs(r.amount)} signed />
        </button>
      ))}
      <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-[15px]">
        <span>{t(total >= spent - 0.005 ? 'full' : 'partial')}</span>
        <span className="tabular-nums">{t.rich('summary', { refunded: () => <Amount value={total} kind="inherit" />, total: () => <Amount value={spent} kind="inherit" /> })}</span>
      </div>
    </Section>
  );
}

/** One field that was changed here and elsewhere: the person picks. */
function Conflict({ field, theirs, onKeep, onTake }: { field: string; theirs: string; onKeep: () => void; onTake: () => void }) {
  const t = useTranslations('txn.conflict');
  return (
    <FormAlert tone="warning">
      <p>{t('message', { field, value: theirs })}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onKeep}>{t('keepMine')}</Button>
        <Button size="sm" variant="outline" onClick={onTake}>{t('takeTheirs')}</Button>
      </div>
    </FormAlert>
  );
}

/** What a field says elsewhere, in words. */
function describe(key: SnapshotKey, { snapshot, tx }: LiveTransaction, by: {
  native: (amount: number, currency: string) => string;
  accountOf: (id: string) => { name: string } | undefined;
  pathOf: (id: string | null) => string | null;
  t: ReturnType<typeof useTranslations<'txn'>>;
  currency: string;
  otherCurrency: string;
}): string {
  const none = by.t('conflict.none');
  switch (key) {
    case 'amount': case 'currency': return by.native(Math.abs(snapshot.amount), by.currency);
    case 'otherAmount': return by.native(Math.abs(snapshot.otherAmount ?? 0), by.otherCurrency);
    case 'account': return by.accountOf(snapshot.account)?.name ?? none;
    case 'category': return by.pathOf(snapshot.category) ?? none;
    case 'splits': return tx.splits?.length ? by.t('split.summary', { count: tx.splits.length }) : none;
    case 'status': return by.t(`status.${snapshot.status}`);
    case 'reviewed': return by.t(snapshot.reviewed ? 'conflict.yes' : 'conflict.no');
    case 'kind': return by.t(`kinds.${snapshot.kind as EditableKind}`);
    case 'refundOf': return none;
    default: return String(snapshot[key]) || none;
  }
}
