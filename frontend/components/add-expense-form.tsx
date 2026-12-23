'use client';

import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ArrowD, ArrowU, Banknote, Bell, Calendar, Note, Sync } from '@/components/icons';
import { AccountRow, CategoryRow, MerchantRow, TagRow, useCategoryPath } from '@/components/form-pickers';
import { FORM_BAR_PILL, FORM_BODY, FormAlert, FormBar } from '@/components/form-sheet';
import { useLedger } from '@/components/ledger-provider';
import { StatusRow, type TxStatus } from '@/components/status-row';
import { ReceiptsRow } from '@/components/transaction-attachments';
import { FORM_INPUT, FormCard, FormRow, FormTextRow, RowNote } from '@/components/ui/form-row';
import { PillGroup } from '@/components/ui/pill-group';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useOnce, type FormWork } from '@/components/use-leave-guard';
import { useMoney } from '@/components/use-money';
import { useToday } from '@/components/use-today';
import { receiptSavePlan } from '@/lib/attachments/pending';
import { categoryOptions } from '@/lib/category-options';
import { localDateTime } from '@/lib/local-today';
import { findDuplicate, recentExpenses, suggestCategory } from '@/lib/select';
import { newId } from '@/lib/store/_shared/ids';
import { useFinanceStore } from '@/lib/store';
import { amountText, cleanAmount, convertAmountAtDate, type MerchantPick } from '@/lib/transaction-edit';

export type AddType = 'expense' | 'income' | 'transfer';

const TYPES: readonly AddType[] = ['expense', 'income', 'transfer'];

/** What the form starts with, from where it was opened. None of it is a change by the
 *  person, so closing doesn't ask about it. */
export interface AddStart {
  type?: AddType;
  /** Of a transfer, the account it goes from. Left out of account when it is archived
   *  or another ledger's. */
  accountId?: string;
  categoryId?: string;
}

type Field = 'amount' | 'accounts' | 'received';

/** Adds spending, income or a transfer (also between ledgers). Nothing is written
 *  until ✓. */
export function AddExpenseForm({ start = {}, leave, onDone, onWork }: {
  start?: AddStart;
  leave: () => void;
  onDone: () => void;
  onWork: (work: FormWork) => void;
}) {
  const t = useTranslations('add');
  const errorText = useErrorText();
  const { activeId } = useLedger();
  const { base, native } = useMoney();
  const pathOf = useCategoryPath();
  const categories = useFinanceStore((s) => s.categories);
  const allAccounts = useFinanceStore((s) => s.accounts);
  const transactions = useFinanceStore((s) => s.transactions);
  const merchants = useFinanceStore((s) => s.counterparties);
  const allTags = useFinanceStore((s) => s.tags);
  const rates = useFinanceStore((s) => s.exchangeRates);
  const addTransaction = useFinanceStore((s) => s.addTransactionWithAttachments);
  const uploadAttachments = useFinanceStore((s) => s.uploadAttachments);
  const createTransfer = useFinanceStore((s) => s.createTransfer);
  const createInterledgerTransfer = useFinanceStore((s) => s.createInterledgerTransfer);

  const [startedAt] = useState(localDateTime);
  // One transaction however often ✓ is pressed: a retry carries the same id.
  const [entryId] = useState(() => newId('e'));

  // What the person chose; undefined is "the default", worked out below.
  const [type, setType] = useState<AddType>(start.type ?? 'expense');
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState<MerchantPick | null>(null);
  const [pickedCategory, setCategory] = useState<string | null>();
  const [pickedAccount, setAccount] = useState<string>();
  const [pickedTo, setTo] = useState<string>();
  /** What arrived; undefined follows the amount sent. */
  const [typedReceived, setReceived] = useState<string>();
  const [when, setWhen] = useState(startedAt);
  const [pickedStatus, setStatus] = useState<TxStatus>();
  const [note, setNote] = useState('');
  const [pickedTags, setPickedTags] = useState<string[]>([]);
  /** Tags typed here that don't exist yet; saved with the transaction. */
  const [newTags, setNewTags] = useState<{ id: string; name: string }[]>([]);
  const [files, setFiles] = useState<File[]>([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<Field[]>([]);
  /** The transaction is saved; only these receipts are left. */
  const [saved, setSaved] = useState<{ entryId: string } | null>(null);
  // What a try without an answer sent. Until there is one, ✓ sends exactly that again
  // and nothing can be changed: it may be booked already.
  const sent = useRef<(() => Promise<void>) | null>(null);
  const [unsure, setUnsure] = useState(false);
  const locked = saved !== null || unsure;

  const income = type === 'income';
  const transfer = type === 'transfer';
  const own = allAccounts.filter((a) => a.ledgerId === activeId && a.isActive !== false);
  const options = useMemo(() => categoryOptions(categories, activeId, income), [categories, activeId, income]);
  const categoryHere = (id: string | null | undefined) => options.find((c) => c.id === id)?.id ?? null;
  // No category unless there is a reason for one, as on iOS: a guess would file spending
  // where nobody put it. A choice from before the ledger changed may not be there any more.
  const startCategory = categoryHere(start.categoryId);
  const category = pickedCategory === undefined ? startCategory : categoryHere(pickedCategory);
  const tagIds = pickedTags.filter((id) => allTags.some((tag) => tag.id === id && tag.ledgerId === activeId));
  const accountById = (id: string | undefined) => allAccounts.find((a) => a.id === id);
  const startAccount = own.find((a) => a.id === start.accountId) ?? own[0];
  // Only a transfer can reach another ledger's account.
  const picked = accountById(pickedAccount);
  const account = picked && (transfer || picked.ledgerId === activeId) ? picked : startAccount;
  const to = accountById(pickedTo) ?? own.find((a) => a.id !== account?.id);
  const currency = account?.currency ?? base;
  const toCurrency = to?.currency ?? base;
  const between = transfer && !!account && !!to && account.ledgerId !== to.ledgerId;
  const value = parseFloat(amount);
  // A cleared date field falls back to now.
  const moment = when || localDateTime();
  const day = moment.slice(0, 10);
  // What is dated after today hasn't happened, so it starts pending and counts once it is
  // confirmed. By the day, as on iOS: tonight's dinner is today. A status picked by hand
  // stays, whatever the date does then.
  const today = useToday();
  const usualStatus: TxStatus = today !== null && day > today ? 'pending' : 'confirmed';
  const status = pickedStatus ?? usualStatus;

  // The other side of a transfer starts at what the rate for that day gives, in view
  // and open to change: what is on screen is what is booked.
  const asksReceived = transfer && (between || currency !== toCurrency);
  const expected = value > 0 ? convertAmountAtDate(value, currency, toCurrency, day, rates) : null;
  const received = typedReceived ?? (expected === null ? '' : amountText(expected, toCurrency));
  const receivedValue = parseFloat(received);

  const dirty = amount !== '' || merchant !== null || note !== '' || files.length > 0 || tagIds.length > 0 || newTags.length > 0 || typedReceived !== undefined
    || when !== startedAt || category !== startCategory
    || (pickedAccount !== undefined && pickedAccount !== startAccount?.id) || pickedTo !== undefined || status !== usualStatus;
  useFormWork(onWork, saved ? files.length > 0 : dirty, saving, unsure);

  const name = merchant?.name ?? '';
  const term = name.trim().toLowerCase();
  const merchantId = useMemo(() => (term ? merchants.find((c) => c.name.trim().toLowerCase() === term)?.id ?? null : null), [merchants, term]);
  // The category this merchant usually goes under. Only for spending: income and
  // transfers have their own habits.
  const suggestion = useMemo(
    () => (type === 'expense' ? suggestCategory(transactions, activeId, name, merchantId) : null),
    [transactions, activeId, name, merchantId, type],
  );
  const suggestedName = suggestion && suggestion.categoryId !== category ? pathOf(suggestion.categoryId) : null;
  // Recent spending as chips, so a daily purchase takes one tap.
  const recents = useMemo(() => (type === 'expense' ? recentExpenses(transactions, activeId, 5) : []), [transactions, activeId, type]);
  // Warns, never blocks. A transfer has two sides, so it isn't compared.
  const accountId = account?.id ?? '';
  const duplicate = useMemo(
    () => (transfer || !name.trim() || !value || saved || saving
      ? null
      : findDuplicate(transactions, activeId, { merchant: name, amount: value, accountId, date: when })),
    [transfer, name, value, saved, saving, transactions, activeId, accountId, when],
  );

  const failed = ({ error, unknown = false }: { error?: unknown; unknown?: boolean }) => {
    setSaving(false);
    setUnsure(unknown);
    if (!unknown) sent.current = null;
    setError(unknown ? t('noAnswer') : t('failed', { reason: errorText(error) }));
  };

  const saveTransfer = async () => {
    const input = {
      fromAccountId: account!.id,
      toAccountId: to!.id,
      fromAmount: value,
      toAmount: asksReceived ? receivedValue : undefined,
      date: day,
      time: moment.slice(11, 16) || undefined,
      note: note.trim() || undefined,
      status,
    };
    const result = await (between ? createInterledgerTransfer(input, entryId) : createTransfer(input, entryId));
    if (!result.ok) return failed(result);
    toast.success(t('toasts.transferCreated'), {
      description: t('toasts.transferDescription', { from: account!.name, to: to!.name, amount: native(value, currency) }),
    });
    onDone();
  };

  const saveTransaction = async () => {
    const signed = income ? value : -value;
    const title = name.trim() || t(income ? 'fallback.income' : 'fallback.untitled');
    const result = await addTransaction({
      merchant: title,
      category,
      // For the row on screen until the server answers; it works out the real base.
      amount: convertAmountAtDate(signed, currency, base, day, rates) ?? signed,
      currency,
      nativeAmount: signed,
      account: account!.id,
      date: day,
      time: moment.slice(11, 16) || undefined,
      note: note.trim(),
      pending: status === 'pending',
      ledgerId: activeId,
      createMerchant: merchant?.create,
      verifyMerchantId: merchant?.verifyId,
      tags: tagIds,
      newTags,
    }, files, entryId);
    const plan = receiptSavePlan(result);
    if (plan.kind === 'keepOpen') return failed(result);
    setUnsure(false);
    toast.success(t(income ? 'toasts.incomeAdded' : 'toasts.expenseAdded'), {
      description: t('toasts.txnDescription', { merchant: title, amount: native(value, currency) }),
    });
    if (plan.kind === 'retry') receiptsLeft(plan.entryId, plan.failed);
    else {
      // Created, but without an id to send the receipts to: all that is left is to say so.
      if (plan.kind === 'closeAfterFailure') toast.error(t('receiptsFailed', { count: plan.failed.length, names: plan.failed.map((f) => f.name).join(', ') }));
      onDone();
    }
  };

  const receiptsLeft = (id: string, left: File[]) => {
    setSaved({ entryId: id });
    setFiles(left);
    setSaving(false);
    setError(t('receiptsFailed', { count: left.length, names: left.map((f) => f.name).join(', ') }));
  };

  const save = useOnce(async () => {
    setError(null);
    if (saved) {
      if (files.length === 0) return onDone();
      setSaving(true);
      const { failed: left } = await uploadAttachments(saved.entryId, files);
      return left.length > 0 ? receiptsLeft(saved.entryId, left.map((f) => f.file)) : onDone();
    }
    const problems: Field[] = [
      ...(value > 0 ? [] : ['amount' as const]),
      ...(!account || (transfer && (!to || to.id === account.id)) ? ['accounts' as const] : []),
      ...(asksReceived && !(receivedValue > 0) ? ['received' as const] : []),
    ];
    setWrong(problems);
    if (problems.length > 0) return;
    setSaving(true);
    // This drawing's function, so it sends this drawing's values however often.
    sent.current ??= transfer ? saveTransfer : saveTransaction;
    await sent.current();
  });

  const fix = (field: Field) => setWrong((w) => w.filter((f) => f !== field));
  const changeAmount = (text: string) => { setAmount(cleanAmount(text)); fix('amount'); };
  const toggleTag = (id: string) => {
    if (newTags.some((tag) => tag.id === id)) setNewTags((list) => list.filter((tag) => tag.id !== id));
    else setPickedTags((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  };
  const unit = (code: string) => <span className="text-muted-foreground text-[15px]">{code}</span>;

  const amountRow = (
    <FormTextRow
      icon={Banknote}
      tone="amount"
      label={transfer ? t('fields.sent') : t('fields.amount')}
      value={amount}
      onChange={(e) => changeAmount(e.target.value)}
      data-autofocus
      inputMode="decimal"
      placeholder="0"
      className="tabular-nums"
      error={wrong.includes('amount') && t('errors.amount')}
      trailing={unit(currency)}
    />
  );
  const dateRow = (
    <FormRow icon={Calendar} tone="date" label={t('fields.date')} htmlFor="add-when">
      <input id="add-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={FORM_INPUT} />
    </FormRow>
  );

  return (
    <>
      <FormBar
        title={t('title')}
        center={(
          <PillGroup
            aria-label={t('typeAria')}
            items={TYPES.map((id) => ({ id, label: t(`types.${id}`) }))}
            value={type}
            onChange={(next) => { setType(next); setWrong([]); setError(null); }}
            disabled={saving || locked}
            className="p-0.5"
            itemClassName={FORM_BAR_PILL}
          />
        )}
        onClose={leave}
        onSave={save}
        saving={saving}
        saveLabel={saved ? t('retryReceipts') : t(`saveButton.${type}`)}
      />
      <div className={FORM_BODY} aria-busy={saving} inert={saving}>
        {error && <FormAlert>{error}</FormAlert>}

        {recents.length > 0 && !locked && (
          <div>
            <h3 className="text-muted-foreground mb-1.5 px-4 text-[13px] font-semibold">{t('recent')}</h3>
            {/* To the edges, so it is seen to go on. */}
            <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
              {recents.map((r, i) => (
                <button
                  key={`${r.merchant}-${r.amount}-${i}`}
                  type="button"
                  onClick={() => {
                    changeAmount(String(r.amount));
                    setMerchant({ name: r.merchant });
                    setCategory(r.categoryId);
                    setAccount(r.accountId);
                  }}
                  aria-label={t('repeatAria', { merchant: r.merchant, amount: native(r.amount, r.currency) })}
                  className="bg-secondary text-secondary-foreground hover:bg-secondary/80 focus-visible:ring-ring/60 flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
                >
                  <span className="max-w-[14ch] truncate">{r.merchant}</span>
                  <span className="text-muted-foreground tabular-nums">{native(r.amount, r.currency)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Once the transaction is saved only its receipts can still change here; while it
            may be, nothing can. */}
        <div className="flex flex-col gap-3" inert={locked}>
          {transfer ? (
            <FormCard>
              <AccountRow
                label={t('fields.from')} icon={ArrowU} ledgerId={activeId} allLedgers value={account?.id ?? ''}
                onChange={(id) => { setAccount(id); fix('accounts'); }}
              />
              <AccountRow
                label={t('fields.to')} icon={ArrowD} ledgerId={activeId} allLedgers value={to?.id ?? ''}
                onChange={(id) => { setTo(id); fix('accounts'); }}
                note={wrong.includes('accounts') ? <RowNote tone="error">{t(to ? 'errors.sameAccount' : 'errors.accounts')}</RowNote> : undefined}
              />
              {amountRow}
              {asksReceived && (
                <FormTextRow
                  icon={Banknote}
                  tone="amount"
                  label={t('fields.received')}
                  value={received}
                  onChange={(e) => { setReceived(cleanAmount(e.target.value)); fix('received'); }}
                  inputMode="decimal"
                  placeholder="0"
                  className="tabular-nums"
                  error={wrong.includes('received') && t('errors.received', { currency: toCurrency })}
                  trailing={unit(toCurrency)}
                  note={currency !== toCurrency && value > 0 && (receivedValue > 0
                    ? <RowNote>{t(typedReceived === undefined ? 'fields.expectedRate' : 'fields.effectiveRate', { rate: (receivedValue / value).toFixed(6), to: toCurrency, from: currency })}</RowNote>
                    : <RowNote tone="warning">{t('fields.noRate', { currency: toCurrency })}</RowNote>)}
                />
              )}
              {dateRow}
            </FormCard>
          ) : (
            <FormCard>
              <AccountRow
                ledgerId={activeId} value={account?.id ?? ''}
                onChange={(id) => { setAccount(id); fix('accounts'); }}
                note={wrong.includes('accounts') ? <RowNote tone="error">{t('errors.account')}</RowNote> : undefined}
              />
              {amountRow}
              {dateRow}
              <CategoryRow ledgerId={activeId} income={income} value={category} onChange={setCategory} allowNone />
              {suggestion && suggestedName && (
                <button
                  type="button"
                  onClick={() => setCategory(suggestion.categoryId)}
                  aria-label={t('suggestion.aria', { name: suggestedName })}
                  className="hover:bg-muted/50 focus-visible:ring-ring/60 flex min-h-10 w-full cursor-pointer items-center gap-3 px-4 py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
                >
                  <span aria-hidden className="text-muted-foreground flex w-6 justify-center"><Sync size={14} /></span>
                  <span className="min-w-0 flex-1">{t('suggestion.prefix')} <span className="font-medium">{suggestedName}</span></span>
                  <span className="text-muted-foreground">{suggestion.count}×</span>
                </button>
              )}
              <MerchantRow value={name} onChange={setMerchant} />
              <TagRow
                ledgerId={activeId}
                value={[...tagIds, ...newTags.map((tag) => tag.id)]}
                added={newTags}
                onToggle={toggleTag}
                onCreate={(tag) => setNewTags((list) => [...list, tag])}
              />
            </FormCard>
          )}
          <FormCard><StatusRow value={status} onChange={setStatus} /></FormCard>
          {between && <p className="text-muted-foreground px-4 text-[13px] leading-snug">{t('betweenHint')}</p>}
          {duplicate && (
            <FormAlert tone="warning">
              <span className="flex items-start gap-2.5">
                <Bell size={15} aria-hidden className="text-warning mt-0.5 shrink-0" />
                <span>{t('duplicateWarning', { merchant: duplicate.merchant, date: duplicate.date.slice(0, 10) })}</span>
              </span>
            </FormAlert>
          )}
        </div>
        <FormCard inert={unsure}>
          {!transfer && <ReceiptsRow files={files} onFiles={setFiles} />}
          {!saved && <FormTextRow icon={Note} label={t('fields.note')} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('fields.notePlaceholder')} />}
        </FormCard>
      </div>
    </>
  );
}
