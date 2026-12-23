'use client';

import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChargeNote } from '@/components/charge-note';
import { ArrowD, ArrowU, Banknote, Bell, Calendar, Grid, Note, Split, Sync } from '@/components/icons';
import { AccountRow, CategoryRow, CurrencyPicker, MerchantRow, TagRow, useCategoryPath } from '@/components/form-pickers';
import { FORM_BAR_PILL, FORM_BODY, FormAlert, FormBar } from '@/components/form-sheet';
import { HiddenAmount } from '@/components/hidden-amount';
import { useLedger } from '@/components/ledger-provider';
import { RefundOfRow } from '@/components/refund-of-row';
import { SplitEditor, biggestPart, firstSplit } from '@/components/split-editor';
import { StatusRow, type TxStatus } from '@/components/status-row';
import { ReceiptsRow } from '@/components/transaction-attachments';
import { FORM_INPUT, FormActionRow, FormCard, FormRow, FormTextRow, RowNote } from '@/components/ui/form-row';
import { PillGroup } from '@/components/ui/pill-group';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useOnce, type FormWork } from '@/components/use-leave-guard';
import { useMoney } from '@/components/use-money';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { useToday } from '@/components/use-today';
import type { AddStart, AddType } from '@/lib/add-start';
import { receiptSavePlan } from '@/lib/attachments/pending';
import { categoryOptions } from '@/lib/category-options';
import { localDateTime } from '@/shared/local-today';
import { roundToMinorUnits } from '@/shared/round';
import { findDuplicate, recentExpenses, suggestCategory } from '@/shared/select';
import { scaleSplitLegs, splitEditorState } from '@/shared/split-allocation';
import { newId } from '@/lib/store/_shared/ids';
import { useFinanceStore } from '@/lib/store';
import { accountCharge, amountText, cleanAmount, convertAmountAtDate, type MerchantPick, type SplitRow } from '@/lib/transaction-edit';

export type { AddStart, AddType };

const TYPES: readonly AddType[] = ['expense', 'income', 'transfer'];

type Field = 'amount' | 'charge' | 'splits' | 'accounts' | 'received';

/** Adds spending, income or a transfer (also between ledgers): blank, as a copy of a
 *  transaction, or for one date of a scheduled item. Nothing is written until ✓. */
export function AddExpenseForm({ start, leave, onDone, onWork }: {
  start: AddStart;
  leave: () => void;
  onDone: () => void;
  onWork: (work: FormWork) => void;
}) {
  const t = useTranslations('add');
  const errorText = useErrorText();
  const tTxn = useTranslations('txn');
  const tScheduled = useTranslations('scheduled');
  const words = useScheduledWords();
  const { activeId: ledgerNow } = useLedger();
  const { base: baseNow, native, privacy } = useMoney();
  const activeId = start.ledgerId ?? ledgerNow;
  const base = useFinanceStore((s) => s.ledgers.find((l) => l.id === activeId)?.base) ?? baseNow;
  const { scheduled } = start;
  /** Filled in from something that exists: its accounts are the ones meant. */
  const given = scheduled !== undefined || start.copyOf !== undefined;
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

  const [startedAt] = useState(() => start.when ?? localDateTime());
  // One transaction however often ✓ is pressed: a retry carries the same id.
  const [entryId] = useState(() => newId('e'));

  // What the person chose; undefined is "the default", worked out below.
  // A refund is only ever a copy of one, and stays one.
  const [type, setType] = useState<AddType | 'refund'>(start.type === 'adjustment' ? 'expense' : start.type ?? 'expense');
  const [amount, setAmount] = useState(start.amount ?? '');
  /** The currency the person chose. Until then it is the account's. */
  const [pickedCurrency, setCurrency] = useState(start.currency);
  const [merchant, setMerchant] = useState<MerchantPick | null>(start.merchant ? { name: start.merchant } : null);
  const [pickedCategory, setCategory] = useState<string | null>();
  /** The split as it was typed; [] took off the one it started with. */
  const [typedSplits, setSplits] = useState<SplitRow[]>();
  const [refundOf, setRefundOf] = useState(start.refundOf ?? null);
  const [pickedAccount, setAccount] = useState<string>();
  const [pickedTo, setTo] = useState<string>();
  /** What arrived; undefined follows the amount sent. */
  const [typedReceived, setReceived] = useState(start.received);
  const [when, setWhen] = useState(startedAt);
  const [pickedStatus, setStatus] = useState<TxStatus>();
  const [note, setNote] = useState(start.note ?? '');
  const [pickedTags, setPickedTags] = useState<string[]>(start.tagIds ?? []);
  /** Tags typed here that don't exist yet; saved with the transaction. */
  const [newTags, setNewTags] = useState<{ id: string; name: string }[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  // In privacy mode the amount it was filled in with is hidden, like every other one.
  const [revealed, setRevealed] = useState(false);
  const hidden = privacy && !revealed && start.amount !== undefined;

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
  const refund = type === 'refund';
  const own = allAccounts.filter((a) => a.ledgerId === activeId && a.isActive !== false);
  const options = useMemo(() => categoryOptions(categories, activeId, income), [categories, activeId, income]);
  const categoryHere = (id: string | null | undefined) => options.find((c) => c.id === id)?.id ?? null;
  // No category unless there is a reason for one, as on iOS: a guess would file spending
  // where nobody put it. A choice from before the ledger changed may not be there any more.
  const startCategory = categoryHere(start.categoryId);
  const category = pickedCategory === undefined ? startCategory : categoryHere(pickedCategory);
  const known = (ids: readonly string[]) => ids.filter((id) => allTags.some((tag) => tag.id === id && tag.ledgerId === activeId));
  const tagIds = known(pickedTags);
  const startTags = known(start.tagIds ?? []);
  const accountById = (id: string | undefined) => allAccounts.find((a) => a.id === id);
  // Only a transfer can reach another ledger's account.
  const inReach = (a: ReturnType<typeof accountById>) => (a && (transfer || a.ledgerId === activeId) ? a : undefined);
  // Money that has a place already is never put on some other account: without its own it
  // is asked for. A scheduled item keeps an archived one, which Post books to as well.
  const givenAccount = (id: string | undefined) => {
    const a = accountById(id);
    return a && (a.isActive !== false || scheduled) ? a : undefined;
  };
  const startAccount = given ? givenAccount(start.accountId) : own.find((a) => a.id === start.accountId) ?? own[0];
  const account = inReach(accountById(pickedAccount)) ?? inReach(startAccount);
  const to = accountById(pickedTo) ?? (given ? givenAccount(start.toAccountId) : own.find((a) => a.id !== account?.id));
  const accountCurrency = account?.currency ?? base;
  const currency = transfer ? accountCurrency : pickedCurrency ?? accountCurrency;
  const toCurrency = to?.currency ?? base;
  // A scheduled date can only be booked inside the item's ledger.
  const between = transfer && !scheduled && !!account && !!to && account.ledgerId !== to.ledgerId;
  // As it will be stored: half a yen is no amount.
  const value = roundToMinorUnits(parseFloat(amount), currency);
  // A cleared date field falls back to now.
  const moment = when || localDateTime();
  const day = moment.slice(0, 10);
  // What is dated after today hasn't happened, so it starts pending and counts once it is
  // confirmed. By the day, as on iOS: tonight's dinner is today. A status picked by hand
  // stays, whatever the date does then. Posting a scheduled date is the exception: it is
  // booked as posted however far off the date is, as plain Post does.
  const today = useToday();
  const usualStatus: TxStatus = !scheduled && today !== null && day > today ? 'pending' : 'confirmed';
  const status = pickedStatus ?? usualStatus;

  const charge = transfer || !account ? null : accountCharge(value, currency, account.currency, day, rates);

  // What a copy was split into follows the amount, by the rule the server uses for an
  // amount that is edited, until the split itself is changed.
  const scaledTo = value > 0 && start.splits ? scaleSplitLegs(start.splits.map((r) => parseFloat(r.amount)), value, currency) : null;
  const startSplits = scaledTo ? start.splits?.map((r, i) => ({ ...r, amount: amountText(scaledTo[i], currency) })) : start.splits;
  const allSplits = typedSplits ?? startSplits;
  const splits = !transfer && allSplits?.length ? allSplits : null;

  // The other side of a transfer starts at what the rate for that day gives, in view
  // and open to change: what is on screen is what is booked.
  const asksReceived = transfer && !!to && (between || currency !== toCurrency);
  const expected = value > 0 ? convertAmountAtDate(value, currency, toCurrency, day, rates) : null;
  const received = typedReceived ?? (expected === null ? '' : amountText(expected, toCurrency));
  const receivedValue = parseFloat(received);

  const dirty = amount !== (start.amount ?? '') || (merchant?.name ?? '') !== (start.merchant ?? '') || note !== (start.note ?? '')
    || files.length > 0 || newTags.length > 0 || tagIds.length !== startTags.length || tagIds.some((id) => !startTags.includes(id))
    || typedReceived !== start.received || (pickedCurrency ?? accountCurrency) !== (start.currency ?? accountCurrency)
    || (typedSplits !== undefined && (typedSplits.length > 0 || start.splits !== undefined)) || refundOf !== (start.refundOf ?? null)
    || when !== startedAt || category !== startCategory
    || (pickedAccount !== undefined && pickedAccount !== startAccount?.id) || (pickedTo !== undefined && pickedTo !== start.toAccountId)
    || status !== usualStatus;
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
  const recents = useMemo(() => (type === 'expense' && !given ? recentExpenses(transactions, activeId, 5) : []), [transactions, activeId, type, given]);
  // Warns, never blocks. A transfer has two sides, so it isn't compared.
  const accountId = account?.id ?? '';
  const duplicate = useMemo(
    () => (transfer || refund || !name.trim() || !parseFloat(amount) || saved || saving
      ? null
      : findDuplicate(transactions, activeId, { merchant: name, amount: parseFloat(amount), accountId, date: when, excludeId: start.copyOf })),
    [transfer, refund, name, amount, saved, saving, transactions, activeId, accountId, when, start.copyOf],
  );

  const failed = ({ error, unknown = false }: { error?: unknown; unknown?: boolean }) => {
    setSaving(false);
    setUnsure(unknown);
    if (!unknown) sent.current = null;
    const reason = errorText(error);
    setError(unknown ? t('noAnswer') : reason && t('failed', { reason }));
  };

  const scheduledDone = () => tScheduled(status === 'pending' ? 'toasts.postedPending' : 'toasts.posted');

  /** The date it fulfils. The server refuses it when that was posted or skipped since. */
  const link = scheduled && { sourceTemplateId: scheduled.templateId, occurrenceDate: scheduled.date };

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
      ...(link && { ...link, expectOpen: true }),
    };
    const result = await (between ? createInterledgerTransfer(input, entryId) : createTransfer(input, entryId));
    if (!result.ok) return failed(result);
    setUnsure(false);
    toast.success(scheduled ? scheduledDone() : t('toasts.transferCreated'), {
      description: t('toasts.transferDescription', { from: account!.name, to: to!.name, amount: native(value, currency) }),
    });
    // Between ledgers they are with the side the money left from.
    const { failed: left } = await uploadAttachments(entryId, files);
    if (left.length > 0) receiptsLeft(entryId, left.map((f) => f.file));
    else onDone();
  };

  const saveTransaction = async () => {
    const signed = income || refund ? value : -value;
    const inBase = (figure: number) => convertAmountAtDate(figure, currency, base, day, rates) ?? figure;
    const title = name.trim() || t(income ? 'fallback.income' : 'fallback.untitled');
    const result = await addTransaction({
      merchant: title,
      category: splits ? biggestPart(splits) : category,
      splits: splits?.map((r) => {
        const part = Math.sign(signed) * parseFloat(r.amount);
        return { id: r.key, categoryId: r.categoryId, amount: part, amountBase: inBase(part), description: null };
      }),
      kind: refund ? 'refund' : undefined,
      refundedTransactionId: refund ? refundOf ?? undefined : undefined,
      ...link,
      // For the row on screen until the server answers; it works out the real base.
      amount: inBase(signed),
      accountAmount: charge && 'charged' in charge ? Math.sign(signed) * charge.charged : undefined,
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
    toast.success(scheduled ? scheduledDone() : t(`toasts.${type === 'transfer' ? 'expense' : type}Added`), {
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
    // Not when a try is still without an answer: that one is only sent again.
    if (!sent.current) {
      const problems: Field[] = [
        ...(value > 0 ? [] : ['amount' as const]),
        ...(charge && ('missing' in charge || charge.charged === 0) ? ['charge' as const] : []),
        ...(splits && !splitEditorState(splits, value, currency).canSave ? ['splits' as const] : []),
        ...(!account || (transfer && (!to || to.id === account.id)) ? ['accounts' as const] : []),
        ...(asksReceived && !(receivedValue > 0) ? ['received' as const] : []),
      ];
      setWrong(problems);
      if (problems.some((p) => p !== 'accounts')) setRevealed(true);
      if (problems.length > 0) return;
    }
    setSaving(true);
    // This drawing's function, so it sends this drawing's values however often.
    sent.current ??= transfer ? saveTransfer : saveTransaction;
    await sent.current();
  });

  const fix = (...fields: Field[]) => setWrong((w) => w.filter((f) => !fields.includes(f)));
  /** What arrived the last time says nothing about another amount or account: a copy's
   *  figure goes back to following the rate. One that was typed stays. */
  const forgetReceived = () => setReceived((r) => (r === start.received ? undefined : r));
  const changeAmount = (text: string) => { setAmount(cleanAmount(text)); forgetReceived(); fix('amount', 'charge', 'splits'); };
  const changeAccount = (id: string) => { setAccount(id); forgetReceived(); fix('accounts', 'charge'); };
  const toggleTag = (id: string) => {
    if (newTags.some((tag) => tag.id === id)) setNewTags((list) => list.filter((tag) => tag.id !== id));
    else setPickedTags((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  };
  const unit = (code: string) => <span className="text-muted-foreground text-[15px]">{code}</span>;

  const amountRow = hidden ? <HiddenAmount label={transfer ? t('fields.sent') : t('fields.amount')} onShow={() => setRevealed(true)} /> : (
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
      note={account && <ChargeNote charge={charge} account={account} date={day} incoming={income || refund} refused={wrong.includes('charge')} />}
      trailing={transfer ? unit(currency) : (
        <CurrencyPicker inline label={t('fields.currency')} value={currency} onChange={(code) => { setCurrency(code); fix('charge', 'splits'); }} />
      )}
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
        title={scheduled ? t('postTitle', { name: scheduled.name }) : refund ? tTxn('kinds.refund') : t('title')}
        // What a scheduled item or a refund is, is settled.
        center={!scheduled && type !== 'refund' && (
          <PillGroup
            aria-label={t('typeAria')}
            items={TYPES.map((id) => ({ id, label: t(`types.${id}`) }))}
            value={type}
            onChange={(next) => { setType(next); setWrong([]); setError(null); }}
            // The parts of a split are in categories of its type, as in the transaction view.
            disabled={saving || locked || splits !== null}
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
        {wrong.includes('splits') && <FormAlert>{tTxn('errors.splits')}</FormAlert>}
        {scheduled && <p className="text-muted-foreground px-4 text-[13px] leading-snug">{t('postHint', { date: words.day(scheduled.date) })}</p>}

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
                    // It may have been typed in another currency than the account's.
                    setCurrency(accountById(r.accountId)?.currency === r.currency ? undefined : r.currency);
                    setSplits(undefined);
                    fix('charge', 'accounts');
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
                label={t('fields.from')} icon={ArrowU} ledgerId={activeId} allLedgers={!scheduled} value={account?.id ?? ''}
                onChange={changeAccount}
              />
              <AccountRow
                label={t('fields.to')} icon={ArrowD} ledgerId={activeId} allLedgers={!scheduled} value={to?.id ?? ''}
                onChange={(id) => { setTo(id); forgetReceived(); fix('accounts'); }}
                note={wrong.includes('accounts') ? <RowNote tone="error">{t(to && account ? 'errors.sameAccount' : 'errors.accounts')}</RowNote> : undefined}
              />
              {amountRow}
              {asksReceived && (hidden ? <HiddenAmount label={t('fields.received')} onShow={() => setRevealed(true)} /> : (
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
              ))}
              {dateRow}
            </FormCard>
          ) : (
            <FormCard>
              <AccountRow
                ledgerId={activeId} value={account?.id ?? ''}
                onChange={changeAccount}
                note={wrong.includes('accounts') ? <RowNote tone="error">{t('errors.account')}</RowNote> : undefined}
              />
              {amountRow}
              {dateRow}
              {splits
                ? <FormRow icon={Grid} tone="category" label={tTxn('fields.category')}>{tTxn('split.summary', { count: splits.length })}</FormRow>
                : <CategoryRow ledgerId={activeId} income={income} value={category} onChange={setCategory} allowNone />}
              {suggestion && suggestedName && !splits && (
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
              {refund && (
                <RefundOfRow
                  refund={entryId}
                  ledgerId={activeId}
                  amount={convertAmountAtDate(value, currency, base, day, rates) ?? value}
                  value={refundOf}
                  unlinked={refundOf === null}
                  onChange={(purchase) => { setRefundOf(purchase.id); setCategory(purchase.category); }}
                />
              )}
              <TagRow
                ledgerId={activeId}
                value={[...tagIds, ...newTags.map((tag) => tag.id)]}
                added={newTags}
                onToggle={toggleTag}
                onCreate={(tag) => setNewTags((list) => [...list, tag])}
              />
            </FormCard>
          )}
          {splits && !hidden && (
            <SplitEditor
              rows={splits}
              amount={value}
              currency={currency}
              ledgerId={activeId}
              income={income}
              onChange={(rows) => {
                setSplits(rows);
                fix('splits');
                // Without the split it goes where most of it went.
                if (rows.length === 0 && category === null) setCategory(biggestPart(splits));
              }}
            />
          )}
          {!transfer && !splits && !hidden && (
            <FormCard>
              <FormActionRow icon={Split} disabled={!(value > 0)} onClick={() => setSplits(firstSplit(value, currency, category))}>
                {tTxn('actions.split')}
              </FormActionRow>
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
          <ReceiptsRow files={files} onFiles={setFiles} />
          {!saved && <FormTextRow icon={Note} label={t('fields.note')} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('fields.notePlaceholder')} />}
        </FormCard>
      </div>
    </>
  );
}
