'use client';

import { useParams, useRouter } from 'next/navigation';
import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Amount } from '@/components/ui/amount';
import { HeaderButton } from '@/components/ui/header-button';
import { SearchField } from '@/components/ui/search-field';
import { Card, ListCard } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { TransactionsCalendar, useCalendarView, ViewSwitch } from '@/components/transactions-calendar';
import { TransactionRow } from '@/components/transaction-row';
import { Archive, Check, Dots, Edit, Plus, Sliders, Trash, Wallet } from '@/components/icons';
import { DETAIL_WIDTH, DetailHeader } from '@/components/detail-header';
import { EmptyState } from '@/components/empty-state';
import { HideAmount } from '@/components/hidden-amount';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { MonthHeader } from '@/components/month-header';
import { PendingButtons, usePendingActions } from '@/components/pending-row';
import { PillGroup } from '@/components/ui/pill-group';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label, labelClassName } from '@/components/ui/label';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { halfMinorUnit } from '@/shared/currency';
import { cleanBalance, convertAmountAtDate } from '@/lib/transaction-edit';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';
import type { Tx } from '@/shared/types/transactions';
import { AccountFormDialog } from '@/components/account-form';
import { accountUnused } from '@/shared/account-unused';
import { activityRows } from '@/lib/activity';
import { accountAmountOf, pendingKindOf, selectTransactions, monthFeed, runningBalances, suggestCategory, txMatchesQuery, unrealizedFx, holdingsValueForAccount, accountShowsHoldings } from '@/shared/select';
import type { AccountRow } from '@/shared/types/accounts';
import { rowsAt } from '@/lib/month-cash';
import { limitUse, nextMonthDay } from '@/lib/credit-card';
import { reconcileState } from '@/lib/reconcile';
import { AccountHoldings } from '@/components/account-holdings';
import { AccountForecast } from '@/components/account-forecast';
import { ReconcileSeal, ReconcileStatus } from '@/components/reconcile-status';
import { cn } from '@/lib/utils';
import { localDateTime, localToday } from '@/shared/local-today';
import { roundToMinorUnits } from '@/shared/round';
import { useFollowLedger } from '@/components/use-follow-ledger';
import { useHydrated } from '@/components/use-hydrated';
import { useAccountTypeLabel } from '@/components/use-account-type-label';
import { useDayWords } from '@/components/use-day-words';
import { backIsFree } from '@/components/use-hold-back';
import { useItemGone } from '@/components/use-item-gone';
import { useReconcileSession } from '@/components/use-reconcile-session';
import { useSearchNames } from '@/components/use-search-names';
import { useToday } from '@/components/use-today';

/** Transactions shown at first, and added by each "Show more". */
const TXN_PAGE = 50;

export default function AccountDetailPage() {
  const accountId = useParams<{ id: string }>().id;
  const hydrated = useHydrated();
  const account = useFinanceStore((s) => (hydrated ? s.accounts.find((a) => a.id === accountId) : undefined));
  const ledgerReady = useFollowLedger(account, '/accounts');
  const gone = useItemGone(accountId, !!account, '/accounts');

  // Until the first server load the store is empty or the seed: a deep link would
  // paint Not Found, or the seed's figures.
  if (!hydrated || (account && !ledgerReady)) {
    return (
      <MobilePage header={<DetailHeader title={account?.name ?? ''} backHref="/accounts" />}>
        <PageSkeleton rows={4} />
      </MobilePage>
    );
  }
  if (gone) return null;
  if (!account) return <AccountNotFound id={accountId} />;
  // Another account starts clean, from its first page of rows. What was typed while
  // reconciling is kept per account (useReconcileSession).
  return <AccountDetail key={account.id} account={account} />;
}

function AccountNotFound({ id }: { id: string }) {
  const t = useTranslations('accounts.detail');
  const router = useRouter();
  return (
    <MobilePage header={<DetailHeader title={t('notFoundTitle')} backHref="/accounts" />}>
      <PageBody className={cn(DETAIL_WIDTH, 'pt-4')}>
        <Card className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <Wallet size={28} />
          <div className="text-lg font-semibold">{t('notFoundHeader')}</div>
          <p className="text-muted-foreground max-w-xs text-sm">
            {t('notFoundBody', { id })}
          </p>
          <Button variant="outline" onClick={() => router.push('/accounts')}>
            {t('backToAccounts')}
          </Button>
        </Card>
      </PageBody>
    </MobilePage>
  );
}

function AccountDetail({ account }: { account: AccountRow }) {
  const { active } = useLedger();
  const { display, fmtFrom, toBase, hasRate, fmt, base, native } = useMoney();
  const rates = useFinanceStore((s) => s.exchangeRates);
  const router = useRouter();
  const t = useTranslations('accounts.detail');
  const tAccounts = useTranslations('accounts');
  const tCommon = useTranslations('common');
  const tCalendar = useTranslations('transactionsCalendar');
  const { id: accountId, ledgerId, name, type, currency, balance } = account;
  const allTxns = useFinanceStore((s) => s.transactions);
  const holdings = useFinanceStore((s) => s.holdings);
  const archiveAccount = useFinanceStore((s) => s.archiveAccount);
  const unarchiveAccount = useFinanceStore((s) => s.unarchiveAccount);
  const deleteAccount = useFinanceStore((s) => s.deleteAccount);
  const unused = useFinanceStore((s) => accountUnused(s, accountId));
  const words = useDayWords();
  const typeLabel = useAccountTypeLabel();
  const adjustAccountBalance = useFinanceStore((s) => s.adjustAccountBalance);
  const setOpeningBalance = useFinanceStore((s) => s.setOpeningBalance);
  const confirmPending = useFinanceStore((s) => s.confirmPending);
  const pendingActions = usePendingActions();

  // The posted list is confirmed-only; unconfirmed (pending) rows surface in
  // sections of their own and don't affect the balance until confirmed: "To
  // confirm" for what is due, "Upcoming" for what is dated later.
  const txs = selectTransactions(allTxns, { ledgerId, accountId, status: 'confirmed' });
  const today = useToday();
  const pending = selectTransactions(allTxns, { ledgerId, accountId, status: 'pending' });
  // As on iOS a search leaves the rows that match, the months total those, and a row
  // keeps the balance it has in the whole list. No figure of the account follows it.
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query.trim());
  const searchNames = useSearchNames();
  const matching = (rows: typeof txs) => (search ? rows.filter((tx) => txMatchesQuery(tx, search, searchNames)) : rows);
  const found = matching(txs);
  const pendingSections = (['due', 'upcoming'] as const)
    .map((kind) => ({ kind, rows: matching(pending).filter((tx) => pendingKindOf(tx, today) === kind) }))
    .filter(({ rows }) => rows.length > 0);
  /** The whole transaction behind a row, both sides of a transfer, to confirm or void. */
  const wholeOf = (tx: Tx) => activityRows(allTxns.filter((o) => (o.entryId ?? o.id) === (tx.entryId ?? tx.id)), ledgerId)[0];
  // Unrealized FX gain/loss: how far the live ledger-base valuation has drifted
  // from the locked cost basis. Always zero for accounts denominated in the
  // ledger base; only meaningful for foreign-currency accounts.
  const fxDelta = currency !== active.base && hasRate(currency) ? unrealizedFx(account, allTxns, toBase, active.base) : 0;
  // Investment accounts have positions in `holdings` separate from cash; the
  // total account value is cash + Σ holdings_value (in the account's currency).
  // iOS can also record positions on a non-investment account, so the panel and
  // the total follow actual holdings too, not just the account type.
  const showHoldings = accountShowsHoldings(type, holdings, accountId);
  const holdingsTotal = showHoldings ? holdingsValueForAccount(holdings, accountId, currency) : 0;
  // Worked out over the whole list, so paging can't change a row's balance.
  const balances = runningBalances(txs, balance);

  const [limit, setLimit] = useState(TXN_PAGE);
  const [editOpen, setEditOpen] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const archivingRef = useRef(false);
  const [addingMissing, setAddingMissing] = useState(false);
  const addingMissingRef = useRef(false);
  const [adjusting, setAdjusting] = useState(false);
  const adjustingRef = useRef(false);
  const [openingSaving, setOpeningSaving] = useState(false);
  const openingSavingRef = useRef(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState('');
  const [adjustWhen, setAdjustWhen] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [openingOpen, setOpeningOpen] = useState(false);
  const [openingAmount, setOpeningAmount] = useState('');
  const [openingDate, setOpeningDate] = useState('');
  // Reconcile-to-statement session. While one is open the page is in reconcile
  // mode: the paged transaction list is swapped for a full ticking surface (see
  // RECONCILE_PLAN §5.2), and coming back to the account shows it again.
  const { session, start: startSession, update: updateSession, end: exitReconcile } = useReconcileSession(account);
  const reconcileMode = session !== null;
  // Reconciling needs every row to tick, so the calendar waits until it is over.
  const { view, setView, place } = useCalendarView();
  const inCalendar = view === 'calendar' && !reconcileMode;
  const reconcileRef = useRef<HTMLDivElement>(null);
  // It is started from the ⋯ menu, which is there however far down the rows are.
  useEffect(() => {
    if (reconcileMode) reconcileRef.current?.scrollIntoView({ block: 'start' });
  }, [reconcileMode]);
  // In the account's currency, like the rows: the heading adds them up.
  const { sections, remaining } = monthFeed(found, accountAmountOf, reconcileMode ? undefined : limit);
  // Until the user edits them they follow the account: a statement that matches is
  // the common case, and the figure must not be one from an earlier visit.
  const statementBalance = session?.statementBalance ?? String(balance);
  const statementDate = session?.statementDate ?? today ?? localToday();
  // Quick-add-missing-transaction state (RECONCILE_PLAN §10.2): an inline form
  // inside reconcile mode that creates the row and auto-clears it so the
  // difference closes immediately. Income vs expense follows the sign toggle.
  const { addOpen = false, addMerchant = '', addAmount = '', addExpense = true } = session ?? {};
  const setCleared = useFinanceStore((s) => s.setCleared);
  const reconcileAccount = useFinanceStore((s) => s.reconcileAccount);
  const addTransaction = useFinanceStore((s) => s.addTransaction);
  const merchants = useFinanceStore((s) => s.counterparties);

  const openEdit = () => setEditOpen(true);

  const openAdjust = () => {
    setAdjustTarget(String(balance));
    setAdjustWhen(localDateTime());
    setAdjustNote('');
    setAdjustOpen(true);
  };

  const openOpening = () => {
    // The opening entry's amount, not the whole balance (which includes every
    // transaction). Blank when the account has no opening entry.
    setOpeningAmount(account.openingBalance ? String(account.openingBalance) : '');
    setOpeningDate('');
    setOpeningOpen(true);
  };

  const submitOpening = async () => {
    if (openingSavingRef.current) return;
    const amount = Number.parseFloat(openingAmount);
    if (!Number.isFinite(amount)) return void toast.error(t('openingDialog.amountError'));
    openingSavingRef.current = true;
    setOpeningSaving(true);
    try {
      // Without an opening entry there is no date to keep: today, by the user's calendar.
      const res = await ownSave(() => setOpeningBalance(accountId, amount, openingDate || (account.openingBalance ? undefined : localToday())));
      // A refusal keeps the dialog and what was typed (the store or the update notice says why).
      if (!res.ok) return;
      // The handler removes the entry when the amount rounds to zero in the
      // account's currency (JPY 0.4), so the toast must judge it the same way.
      const removed = roundToMinorUnits(amount, currency) === 0;
      toast.success(removed ? t('openingDialog.removedToast') : t('openingDialog.savedToast'), {
        description: removed ? name : `${name} · ${native(amount, currency)}`,
      });
      setOpeningOpen(false);
    } finally {
      openingSavingRef.current = false;
      setOpeningSaving(false);
    }
  };

  // Finalising a reconcile session.
  const targetNumber = Number.parseFloat(statementBalance);
  const recState = Number.isFinite(targetNumber)
    ? reconcileState(account, allTxns, targetNumber)
    : null;
  const [finishing, setFinishing] = useState(false);
  const finishReconcile = async (postAdjustment: boolean) => {
    if (!recState) {
      return void toast.error(t('reconcileCard.statementBalanceError'));
    }
    if (!statementDate) return void toast.error(t('reconcileCard.statementDateError'));
    setFinishing(true);
    // Pressing the button is agreeing to the balance on screen, so from here on it is
    // the user's own: after a refusal it must not follow the account to another.
    updateSession({ statementBalance });
    const result = await reconcileAccount({
      accountId,
      statementBalance: targetNumber,
      statementDate,
      postAdjustment,
      // Zero for Done, which is there only when nothing is left to explain.
      expectedAdjustment: recState.difference,
    });
    setFinishing(false);
    // Refused: the session stays, over the figures the server has now.
    if (!result.ok) return;
    toast.success(
      postAdjustment ? t('reconcileCard.reconciledWithAdjustmentToast') : t('reconcileCard.reconciledToast'),
      { description: `${name} → ${native(targetNumber, currency)}` },
    );
    exitReconcile();
  };

  // Add a missing transaction during reconcile, then auto-clear it so it counts
  // toward the cleared balance immediately (§10.2(1)). The entry is in the
  // account's currency; mirror add-expense-form's optimistic base figure (the
  // server re-derives + locks it on sync). Spending goes under the category this
  // merchant usually has; without one, and for income, there is none.
  const addMissing = async () => {
    if (addingMissingRef.current) return;
    const value = parseFloat(addAmount);
    if (!value || Number.isNaN(value)) return void toast.error(t('reconcileCard.amountError'));
    if (!addMerchant.trim()) return void toast.error(t('reconcileCard.merchantError'));
    addingMissingRef.current = true;
    setAddingMissing(true);
    try {
      const signed = addExpense ? -Math.abs(value) : Math.abs(value);
      // Without a rate the server refuses the add, so this row goes again.
      const baseAmount = convertAmountAtDate(signed, currency, base, statementDate, rates) ?? signed;
      const merchant = addMerchant.trim();
      const merchantId = merchants.find((c) => c.name.trim().toLowerCase() === merchant.toLowerCase())?.id;
      const usual = addExpense ? suggestCategory(allTxns, ledgerId, merchant, merchantId) : null;
      // Booked cleared in the same write: it's on the statement, that's why we're adding it.
      // Said and cleared only on the server's answer; a refusal keeps the fields.
      const { synced } = ownSave(() => addTransaction({
        merchant,
        category: usual?.categoryId ?? null,
        amount: baseAmount,
        currency,
        nativeAmount: signed,
        account: accountId,
        date: statementDate,
        time: new Date().toTimeString().slice(0, 5),
        note: '',
        pending: false,
        ledgerId,
      }, { cleared: true }));
      const res = await synced;
      if (!res.ok) return;
      toast.success(t('reconcileCard.addedClearedToast'), { description: `${merchant} · ${native(Math.abs(value), currency)}` });
      updateSession({ addMerchant: '', addAmount: '', addOpen: false });
    } finally {
      addingMissingRef.current = false;
      setAddingMissing(false);
    }
  };

  // "It posted" shortcut on a pending row: confirm + clear in one tap (§10.2(2)).
  const confirmAndClear = async (txId: string) => {
    const [confirmed, cleared] = await Promise.all([confirmPending(txId), setCleared(txId, true)]);
    if (confirmed.ok && cleared.ok) toast.success(t('pending.confirmAndClearedToast'));
  };
  const submitAdjust = async () => {
    if (adjustingRef.current) return;
    const target = parseFloat(adjustTarget);
    if (!Number.isFinite(target)) return void toast.error(t('adjustDialog.targetError'));
    if (Math.abs(target - balance) < halfMinorUnit(currency)) {
      toast.info(t('adjustDialog.alreadyAtToast'));
      setAdjustOpen(false);
      return;
    }
    adjustingRef.current = true;
    setAdjusting(true);
    try {
      // A cleared field falls back to now.
      const [date, time] = (adjustWhen || localDateTime()).split('T');
      const res = await ownSave(() => adjustAccountBalance(accountId, target, { date, time, note: adjustNote.trim() || undefined }));
      // A refusal keeps the dialog and what was typed (the store or the update notice says why).
      if (!res.ok) return;
      toast.success(t('adjustDialog.adjustedToast'), { description: `${name} → ${native(target, currency)}` });
      setAdjustOpen(false);
    } finally {
      adjustingRef.current = false;
      setAdjusting(false);
    }
  };

  const doArchive = async () => {
    if (archivingRef.current) return;
    archivingRef.current = true;
    setArchiving(true);
    try {
      // An open reconcile session ends with the server's answer, so a failed archive
      // keeps it (endStaleSessions).
      const res = await ownSave(() => archiveAccount(accountId));
      if (!res.ok) return;
      toast.success(t('archiveDialog.archivedToast'), { description: name });
      // Not a page to come Back to.
      void backIsFree().then(() => router.replace('/accounts'));
    } finally {
      archivingRef.current = false;
      setArchiving(false);
      setConfirmArchive(false);
    }
  };

  const doUnarchive = () => {
    void unarchiveAccount(accountId).then((res) => {
      if (res.ok) toast.success(tAccounts('unarchive.toast', { name }));
    });
  };

  const doDelete = async () => {
    setDeleting(true);
    // The page closes with the account (useItemGone). A refusal is told by the store.
    if ((await ownSave(() => deleteAccount(accountId))).ok) toast.success(t('deleteDialog.deletedToast'), { description: name });
    setDeleting(false);
    setConfirmDelete(false);
  };

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HeaderButton aria-label={t('actionsAria', { name })}><Dots size={18} /></HeaderButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onClick={openEdit}><Edit size={14} />{t('edit')}</DropdownMenuItem>
        <DropdownMenuItem onClick={startSession} disabled={reconcileMode}><Check size={14} />{t('reconcile')}</DropdownMenuItem>
        <DropdownMenuItem onClick={openAdjust}><Sliders size={14} />{t('adjustBalance')}</DropdownMenuItem>
        <DropdownMenuItem onClick={openOpening}><Wallet size={14} />{t('openingBalance')}</DropdownMenuItem>
        <DropdownMenuSeparator />
        {account.isActive === false ? (
          <DropdownMenuItem onClick={doUnarchive}><Archive size={14} />{tAccounts('unarchive.button')}</DropdownMenuItem>
        ) : (
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmArchive(true)}><Archive size={14} />{t('archive')}</DropdownMenuItem>
        )}
        {unused && (
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmDelete(true)}><Trash size={14} />{t('delete')}</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // A card's figures only while it is one: iOS keeps them through a change of type.
  const card = type === 'credit_card' ? account : null;
  const creditLimit = card?.creditLimit ?? null;
  const use = creditLimit === null ? null : limitUse(balance, creditLimit, currency);
  const bank = [account.institution, account.accountLast4 && t('last4', { digits: account.accountLast4 })].filter(Boolean).join(' · ');

  // What else the account is and is worth, quietly under the header.
  const facts = [
    `${typeLabel(type)} · ${currency}`,
    bank !== '' && bank,
    creditLimit !== null && use !== null && t(`limit.${use.state}`, { amount: native(use.amount, currency), limit: native(creditLimit, currency) }),
    card?.dueDay != null && today !== null && t('nextPayment', { date: words.day(nextMonthDay(card.dueDay, today)) }),
    card?.statementDay != null && t('statementDay', { day: card.statementDay }),
    currency !== display && hasRate(currency, display) && `≈ ${fmtFrom(balance, currency)}`,
    Math.abs(fxDelta) >= 0.01 && (fxDelta >= 0 ? t('fxGain', { amount: fmt(Math.abs(fxDelta)) }) : t('fxLoss', { amount: fmt(Math.abs(fxDelta)) })),
    holdingsTotal > 0 && t('holdingsLine', { holdings: native(holdingsTotal, currency), total: native(balance + holdingsTotal, currency) }),
    (account.includeInNetWorth ?? 1) === 0 && t('notInNetWorth'),
  ].filter((fact) => fact !== false);

  const pendingRow = (tx: Tx) => (
    <TransactionRow
      key={tx.id}
      tx={tx}
      amountIn="account"
      readOnly={reconcileMode}
      trailing={reconcileMode ? (
        <Button
          size="sm" variant="outline"
          aria-label={t('pending.confirmAndClearAria', { merchant: tx.merchant })}
          onClick={() => confirmAndClear(tx.id)}
        >
          {t('pending.confirmAndClearLabel')}
        </Button>
      ) : (
        <PendingButtons row={wholeOf(tx)} actions={pendingActions} />
      )}
    />
  );
  const postedRow = (tx: Tx) => (
    <TransactionRow
      key={tx.id}
      tx={tx}
      // Both figures in the account's own currency, so each balance is
      // the one above it less that row's amount.
      amountIn="account"
      balance={balances.has(tx.id) ? { value: balances.get(tx.id)!, currency } : undefined}
      selection={reconcileMode
        ? { tone: 'clear', on: Boolean(tx.clearedAt), onToggle: () => setCleared(tx.id, !tx.clearedAt) }
        : undefined}
    />
  );
  const noMatches = <EmptyState icon="search" title={t('noMatches')} />;
  // Posted and pending together, as on iOS.
  const everyRow = inCalendar ? matching(selectTransactions(allTxns, { ledgerId, accountId })) : [];

  return (
    <MobilePage
      header={
        <DetailHeader
          title={name}
          caption={<><Amount value={balance} currency={currency} className="truncate" /><ReconcileSeal account={account} /></>}
          backHref="/accounts"
          actions={menu}
        />
      }
    >
      <PageBody className={cn(DETAIL_WIDTH, 'flex flex-col gap-5 pt-4')}>
        <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 px-4 text-[13px] tabular-nums">
          {facts.map((fact) => <span key={fact}>{fact}</span>)}
          <ReconcileStatus account={account} />
          {account.notes && <p className="w-full break-words whitespace-pre-line">{account.notes}</p>}
        </div>

        {account.isActive === false && (
          <Card className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span className="text-sm">{tAccounts('archived.subtitle', { date: (account.archivedAt ?? '').slice(0, 10) })}</span>
            <Button variant="outline" size="sm" onClick={doUnarchive}>{tAccounts('unarchive.button')}</Button>
          </Card>
        )}

        {reconcileMode && (
          <Card ref={reconcileRef} className="scroll-mt-20 overflow-hidden p-0">
            <div className="border-border flex items-center justify-between border-b px-4 py-3">
              <div className="text-[15px] font-semibold">{t('reconcileCard.title')}</div>
              <button
                type="button"
                onClick={exitReconcile}
                // Too late to take back: Done or Post adjustment is on its way.
                disabled={finishing}
                aria-label={t('reconcileCard.cancelAria')}
                className="text-muted-foreground hover:text-foreground cursor-pointer text-xs disabled:pointer-events-none disabled:opacity-50"
              >
                {t('reconcileCard.cancel')}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 px-4 py-3.5">
              <HideAmount label={t('reconcileCard.statementBalance', { currency })} className="col-span-2">
                <Field className="flex flex-col gap-1.5">
                  <Label htmlFor="recon-balance" className="text-muted-foreground text-xs">
                    {t('reconcileCard.statementBalance', { currency })}
                  </Label>
                  <Input
                    id="recon-balance"
                    inputMode="text"
                    autoComplete="off"
                    value={statementBalance}
                    onChange={(e) => updateSession({ statementBalance: cleanBalance(e.target.value) })}
                    className="h-8 text-right text-[13px]"
                  />
                </Field>
              </HideAmount>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="recon-date" className="text-muted-foreground text-xs">{t('reconcileCard.asOf')}</Label>
                <Input
                  id="recon-date"
                  type="date"
                  value={statementDate}
                  onChange={(e) => updateSession({ statementDate: e.target.value })}
                  className="h-8 text-[13px]"
                />
              </Field>
            </div>
            {recState && (
              <div className="border-border space-y-2 border-t px-4 py-3.5">
                <div className="flex items-baseline justify-between text-[13px] tabular-nums">
                  <span className="text-muted-foreground">{t('reconcileCard.cleared')}</span>
                  <span>{native(recState.clearedBalance, currency)}</span>
                </div>
                <div className="flex items-baseline justify-between text-[13px] tabular-nums">
                  <span className="text-muted-foreground">{t('reconcileCard.target')}</span>
                  <span>{native(recState.statementBalance, currency)}</span>
                </div>
                <div className="flex items-baseline justify-between text-[13px] tabular-nums">
                  <span className="text-muted-foreground">{t('reconcileCard.difference')}</span>
                  <span className={cn(recState.balanced ? 'text-success' : 'text-warning')}>
                    {recState.difference >= 0 ? '+' : '−'}
                    {native(Math.abs(recState.difference), currency)}
                  </span>
                </div>
                <div className="bg-secondary h-1.5 w-full overflow-hidden rounded-full">
                  <span
                    className={cn(
                      'block h-full transition-all',
                      recState.balanced ? 'bg-success' : 'bg-warning',
                    )}
                    style={{
                      width: `${Math.min(
                        100,
                        recState.statementBalance === 0
                          ? 0
                          : Math.abs((recState.clearedBalance / recState.statementBalance) * 100),
                      )}%`,
                    }}
                  />
                </div>
                <div className="text-muted-foreground flex items-center justify-between text-xs">
                  <span>
                    {t('reconcileCard.summary', { cleared: recState.clearedCount, toReview: recState.unclearedCount })}
                  </span>
                </div>
                {!recState.balanced && (
                  <p className="text-muted-foreground text-xs">
                    {recState.difference > 0
                      ? t('reconcileCard.shortBy', { amount: native(Math.abs(recState.difference), currency) })
                      : t('reconcileCard.overBy', { amount: native(Math.abs(recState.difference), currency) })}
                  </p>
                )}

                {/* Quick-add a missing transaction (§10.2(1)) — primary recovery. */}
                {addOpen ? (
                  <div className="border-border bg-secondary/40 space-y-2 rounded-lg border p-2.5">
                    <div className="flex gap-2">
                      <PillGroup
                        aria-label={t('reconcileCard.directionAria')}
                        items={[
                          { id: 'expense', label: t('reconcileCard.expense') },
                          { id: 'income', label: t('reconcileCard.income') },
                        ]}
                        value={addExpense ? 'expense' : 'income'}
                        onChange={(id) => updateSession({ addExpense: id === 'expense' })}
                        className="p-0.5 text-xs"
                        itemClassName="px-2.5 py-1"
                      />
                    </div>
                    <Input
                      aria-label={t('reconcileCard.merchant')}
                      placeholder={t('reconcileCard.merchant')}
                      value={addMerchant}
                      onChange={(e) => updateSession({ addMerchant: e.target.value })}
                      className="h-8 text-[13px]"
                    />
                    <div className="flex gap-2">
                      <Input
                        aria-label={t('reconcileCard.amountAria', { currency })}
                        type="number"
                        inputMode="decimal"
                        placeholder={t('reconcileCard.amountPlaceholder', { currency })}
                        value={addAmount}
                        onChange={(e) => updateSession({ addAmount: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); void addMissing(); } }}
                        className="h-8 text-right text-[13px]"
                      />
                      <Button size="sm" onClick={() => void addMissing()} disabled={addingMissing}>{t('reconcileCard.addButton')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => updateSession({ addOpen: false })}>{t('reconcileCard.addCancel')}</Button>
                    </div>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" className="w-full" onClick={() => updateSession({ addOpen: true })}>
                    <Plus size={13} /> {t('reconcileCard.addMissing')}
                  </Button>
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  {!recState.balanced && (
                    <Button size="sm" variant="ghost" onClick={() => finishReconcile(true)} disabled={finishing}>
                      {t('reconcileCard.postAdjustment', { amount: native(Math.abs(recState.difference), currency) })}
                    </Button>
                  )}
                  <Button size="sm" onClick={() => finishReconcile(false)} disabled={!recState.balanced || finishing}>
                    {t('reconcileCard.doneButton')}
                  </Button>
                </div>
              </div>
            )}
          </Card>
        )}

        {!reconcileMode && <AccountForecast account={account} />}
        {!reconcileMode && showHoldings && (
          <AccountHoldings accountId={accountId} ledgerId={ledgerId} accountCurrency={currency} />
        )}

        {txs.length + pending.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {!reconcileMode && <ViewSwitch value={view} onChange={setView} />}
            <SearchField
              value={query}
              onChange={(next) => { setQuery(next); setLimit(TXN_PAGE); }}
              label={t('searchAria', { name })}
              placeholder={t('searchPlaceholder')}
              className="flex-1"
            />
          </div>
        )}

        {inCalendar && txs.length + pending.length > 0 ? (
          <TransactionsCalendar
            rows={everyRow}
            listed={rowsAt(everyRow, place)}
            amountOf={accountAmountOf}
            currency={currency}
            place={place}
            about={tCalendar(search ? 'about.searched' : 'about.account')}
            empty={noMatches}
          >
            {(tx) => (tx.pending ? pendingRow(tx) : postedRow(tx))}
          </TransactionsCalendar>
        ) : (
          <>
            {/* Pending rows during reconcile: a "it posted" one-tap that confirms +
                clears together (§10.2(2)). Pending rows can't be cleared while
                pending, so this is the bridge. */}
            {pendingSections.map(({ kind, rows }) => (
              <section key={kind} data-pending-section>
                <SectionHeader
                  title={kind === 'upcoming'
                    ? t('pending.headerUpcoming', { count: rows.length })
                    : reconcileMode
                      ? t('pending.headerReconcile', { count: rows.length })
                      : t('pending.headerNormal', { count: rows.length })}
                  figure={reconcileMode ? t('pending.subReconcile') : t('pending.subNormal')}
                />
                <ListCard>
                  {rows.map(pendingRow)}
                </ListCard>
              </section>
            ))}

            {sections.map(({ month, moneyIn, moneyOut, txns }) => (
              <section key={month}>
                <MonthHeader month={month} moneyIn={moneyIn} moneyOut={moneyOut} currency={currency} />
                <ListCard>
                  {txns.map(postedRow)}
                </ListCard>
              </section>
            ))}
            {search !== '' && found.length === 0 && pendingSections.length === 0
              ? noMatches
              : txs.length === 0 && <EmptyState title={t('noTransactions')} />}
            {remaining > 0 && (
              <button
                type="button"
                onClick={() => setLimit(limit + TXN_PAGE)}
                className="bg-secondary text-foreground h-10 w-full shrink-0 cursor-pointer rounded-xl text-sm font-medium"
              >
                {t('showMore', { total: remaining })}
              </button>
            )}
          </>
        )}
      </PageBody>

      {pendingActions.prompt}

      <AccountFormDialog open={editOpen} onOpenChange={setEditOpen} account={account} />

      <ConfirmDialog
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        title={t('archiveDialog.title', { name })}
        description={t('archiveDialog.description')}
        confirmLabel={t('archiveDialog.confirm')}
        destructive
        busy={archiving}
        onConfirm={doArchive}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('deleteDialog.title', { name })}
        description={account.openingBalance
          ? t('deleteDialog.withOpening', { amount: native(account.openingBalance, currency) })
          : t('deleteDialog.description')}
        confirmLabel={tCommon('delete')}
        destructive
        busy={deleting}
        onConfirm={doDelete}
      />

      <Dialog open={adjustOpen} onOpenChange={setAdjustOpen} busy={adjusting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('adjustDialog.title', { name })}</DialogTitle>
            <DialogDescription>
              {t('adjustDialog.description')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label data-slot="label" className={labelClassName}>{t('adjustDialog.currentBalance')}</label>
              <div className="text-muted-foreground text-sm">{native(balance, currency)}</div>
            </div>
            <HideAmount label={t('adjustDialog.targetBalance')}>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="adjust-target">{t('adjustDialog.targetBalance')}</Label>
                <Input
                  id="adjust-target"
                  inputMode="text"
                  autoComplete="off"
                  value={adjustTarget}
                  onChange={(e) => setAdjustTarget(cleanBalance(e.target.value))}
                  autoFocus
                />
              </Field>
            </HideAmount>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="adjust-when">{t('adjustDialog.when')}</Label>
              <Input
                id="adjust-when"
                type="datetime-local"
                value={adjustWhen}
                onChange={(e) => setAdjustWhen(e.target.value)}
              />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="adjust-note">{t('adjustDialog.noteOptional')}</Label>
              <Input
                id="adjust-note"
                value={adjustNote}
                onChange={(e) => setAdjustNote(e.target.value)}
                placeholder={t('adjustDialog.notePlaceholder')}
              />
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={adjusting}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={() => void submitAdjust()} disabled={adjusting}>{t('adjustDialog.submit')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={openingOpen} onOpenChange={setOpeningOpen} busy={openingSaving}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('openingDialog.title', { name })}</DialogTitle>
            <DialogDescription>
              {t('openingDialog.description')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <HideAmount label={t('openingDialog.amount', { currency })}>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="opening-amount">{t('openingDialog.amount', { currency })}</Label>
                <Input
                  id="opening-amount"
                  inputMode="text"
                  autoComplete="off"
                  value={openingAmount}
                  onChange={(e) => setOpeningAmount(cleanBalance(e.target.value))}
                  autoFocus
                />
              </Field>
            </HideAmount>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="opening-date">{t('openingDialog.dateOptional')}</Label>
              <Input
                id="opening-date"
                type="date"
                value={openingDate}
                onChange={(e) => setOpeningDate(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">{t('openingDialog.dateHint')}</p>
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={openingSaving}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={() => void submitOpening()} disabled={openingSaving}>{tCommon('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}
