'use client';

import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AnomalyBadge } from '@/components/anomaly-badge';
import { CategoryGlyph } from '@/components/category-glyph';
import { Check, Clock, Copy, Split, Swap } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { useOpenEntry, useTransactionDialog } from '@/components/transaction-dialog';
import { Amount } from '@/components/ui/amount';
import { KindStripe, MoneyRow, RowDetails } from '@/components/ui/money-row';
import { RefundBadge } from '@/components/ui/refund-badge';
import { useLookups } from '@/components/use-lookups';
import { useRowLinkLabel } from '@/components/use-row-link';
import { useToday } from '@/components/use-today';
import { amountKindFor, type AmountKind } from '@/lib/amount';
import { memoLast } from '@/lib/memo-last';
import { anomalyScore, kindOf, merchantStats, whenLabel } from '@/lib/select';
import { useFinanceStore, type Tx } from '@/lib/store';
import {
  generatedTexts, rowAmount, rowDateLabel, rowParts, rowTitle, transferPeers, type AmountIn, type RowWords,
} from '@/lib/transaction-row';
import { cn } from '@/lib/utils';

// Built once per store change and shared by every row on the page, so a row needs
// nothing but its transaction.
const peersFor = memoLast(transferPeers);
const statsFor = memoLast(merchantStats);

/** Everything a transaction says about itself, worked out from the store. */
function useTransactionFacts(tx: Tx) {
  const t = useTranslations('transactionRow');
  const locale = useLocale();
  const today = useToday();
  const { catById, acctById } = useLookups();
  const rowLinkLabel = useRowLinkLabel();
  const transactions = useFinanceStore((s) => s.transactions);
  const tags = useFinanceStore((s) => s.tags);
  const accountCurrency = useFinanceStore((s) => s.accounts.find((a) => a.id === tx.account)?.currency);

  const words: RowWords = {
    transfer: t('transfer'),
    adjustment: t('adjustment'),
    uncategorized: t('uncategorized'),
    to: (account) => t('to', { account }),
    from: (account) => t('from', { account }),
  };
  const kind: AmountKind = amountKindFor(kindOf(tx), tx.amount);
  const category = tx.category ? catById(tx.category) : null;
  const peerId = peersFor(transactions).get(tx.id);
  const accounts = { own: acctById(tx.account).name, peer: (peerId && acctById(peerId).name) || null };
  const link = rowLinkLabel(tx);
  const title = rowTitle(tx, { category: category?.name ?? null, peer: accounts.peer, link }, words);
  const anomaly = anomalyScore(tx, statsFor(transactions, tx.ledgerId ?? 'personal'));
  return {
    t,
    kind,
    category,
    title,
    // A link that isn't already the title: "Part of one purchase".
    link: title.from === 'link' ? null : link,
    account: accounts.own,
    /** Whether the row's description is one the engine wrote, not a person. */
    generated: generatedTexts(tx, accounts).includes(tx.merchant.trim()),
    amount: (amountIn: AmountIn) => <Amount {...rowAmount(tx, amountIn, accountCurrency)} />,
    tags: (tx.tags ?? []).flatMap((id) => tags.find((tag) => tag.id === id) ?? []),
    anomaly: anomaly?.isAnomaly ? anomaly : null,
    parts: (showDate: boolean) =>
      rowParts(tx, title, {
        date: showDate ? rowDateLabel(tx.date, today, locale, { today: t('today'), yesterday: t('yesterday') }) : null,
        accounts,
      }),
  };
}

type Facts = ReturnType<typeof useTransactionFacts>;

/** An icon with words for a screen reader and a tooltip. */
function Mark({ icon: Icon, label, className }: { icon: typeof Clock; label: string; className?: string }) {
  return (
    <span className={cn('text-muted-foreground inline-flex shrink-0', className)} title={label}>
      <Icon size={13} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

function StatusMarks({
  tx,
  facts,
  showReview,
  pendingClass,
}: {
  tx: Tx;
  facts: Facts;
  showReview?: boolean;
  /** Where a status column already says pending in words. */
  pendingClass?: string;
}) {
  const { t, link, anomaly } = facts;
  return (
    <>
      {showReview && !tx.pending && !tx.reviewedAt && (
        <span className="inline-flex shrink-0" title={t('needsReview')}>
          <span aria-hidden className="bg-primary size-1.5 rounded-full" />
          <span className="sr-only">{t('needsReview')}</span>
        </span>
      )}
      {tx.pending && <Mark icon={Clock} label={t('pending')} className={cn('text-warning', pendingClass)} />}
      {link && <Mark icon={tx.interledgerLinkId ? Swap : Copy} label={link} />}
      {(tx.splits?.length ?? 0) > 1 && <Mark icon={Split} label={t('split', { count: tx.splits!.length })} />}
      {tx.kind === 'refund' && <RefundBadge />}
      {anomaly && (
        <AnomalyBadge
          zScore={anomaly.zScore}
          mean={anomaly.mean}
          currency={tx.nativeAmount != null ? tx.currency : undefined}
        />
      )}
    </>
  );
}

/** The first tag by name and a count for the rest. The tag's colour is a dot,
 *  not the text: the user picks it, and many picks can't be read on a card. */
function TagChips({ facts, className }: { facts: Facts; className?: string }) {
  const [first, ...rest] = facts.tags;
  if (!first) return null;
  const chip = 'bg-secondary text-secondary-foreground rounded-full px-2 text-[11px] leading-[18px]';
  return (
    <span className={cn('flex min-w-0 shrink-[1000] items-center gap-1', className)}>
      <span className={cn(chip, 'flex min-w-0 items-center gap-1')}>
        <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: first.color ?? 'var(--muted-foreground)' }} />
        <span className="truncate">{first.name}</span>
      </span>
      {rest.length > 0 && (
        <span className={cn(chip, 'shrink-0')} title={rest.map((tag) => tag.name).join(', ')}>
          <span aria-hidden>+{rest.length}</span>
          <span className="sr-only">{rest.map((tag) => tag.name).join(', ')}</span>
        </span>
      )}
    </span>
  );
}

/** The round tick of a row that is being picked or ticked off. */
function Tick({ on, tone }: { on: boolean; tone: 'select' | 'clear' }) {
  return (
    <span aria-hidden className="flex w-6 shrink-0 items-center justify-center">
      <span
        className={cn(
          'flex size-5 items-center justify-center rounded-full border-[1.5px]',
          !on && 'border-muted-foreground/50',
          on && (tone === 'clear' ? 'bg-success border-success text-success-foreground' : 'bg-primary border-primary text-primary-foreground'),
        )}
      >
        {on && <Check size={12} strokeWidth={3} />}
      </span>
    </span>
  );
}

export interface RowSelection {
  /** Whether this row is picked. */
  on: boolean;
  onToggle: () => void;
  /** 'select' picks rows for a bulk action; 'clear' ticks them off a statement. */
  tone?: 'select' | 'clear';
}

export interface TransactionRowProps {
  tx: Tx;
  /** Press the row. Defaults to opening the transaction. */
  onPress?: () => void;
  /** Draw it as plain text (inside a card that has its own controls). */
  readOnly?: boolean;
  /** Turn the row into a tick box: replaces the icon, and what a press does. */
  selection?: RowSelection;
  /** Leave the date out when a heading above already names the day. */
  showDate?: boolean;
  /** Mark rows nobody has reviewed yet (Activity). */
  showReview?: boolean;
  /** Mark a row entered in another currency than the ledger's. */
  showForeign?: boolean;
  /** Name the account after the date: 'wide' only from tablet width up, where
   *  there is room beside merchant, date and time. */
  showAccount?: 'wide' | 'always';
  /** Let the details take a second line where one is too short. On by itself
   *  beside `trailing` controls, which leave a phone little width. */
  lines?: 1 | 2;
  /** Which figure to print. 'display' (the default) is what counts in totals;
   *  'typed' is what was entered, in its own currency; 'account' is what moved
   *  the account, in its currency — the one that adds up with `balance`. */
  amountIn?: AmountIn;
  /** The account's balance after this row, in `currency` (see runningBalances). */
  balance?: { value: number; currency: string };
  /** Replaces the first line, e.g. "Everyday → Savings" for a whole transfer. */
  title?: string;
  /** Controls after the row (confirm, void). */
  trailing?: ReactNode;
  className?: string;
}

/**
 * The one transaction row. Every page that lists transactions uses this inside a
 * ListCard or GroupCard; it needs only the transaction.
 *
 *   <ListCard>{rows.map((tx) => <TransactionRow key={tx.id} tx={tx} />)}</ListCard>
 */
export function TransactionRow({
  tx,
  onPress,
  readOnly,
  selection,
  showDate = true,
  showReview,
  showForeign,
  showAccount,
  amountIn = 'display',
  balance,
  title,
  trailing,
  lines = trailing ? 2 : 1,
  className,
}: TransactionRowProps) {
  const facts = useTransactionFacts(tx);
  const { openTransaction } = useTransactionDialog();
  const current = useOpenEntry() === (tx.entryId ?? tx.id);
  const { active } = useLedger();
  const { t, kind, category } = facts;
  const { merchant, when, note } = facts.parts(showDate);
  return (
    <MoneyRow
      className={className}
      leading={
        selection
          ? <Tick on={selection.on} tone={selection.tone ?? 'select'} />
          : <CategoryGlyph icon={category?.icon} color={category?.color} kind={kind} dimmed={tx.pending} />
      }
      title={
        <span className={cn(!title && facts.title.from === 'none' && 'text-muted-foreground')}>{title ?? facts.title.text}</span>
      }
      badges={
        <>
          <StatusMarks tx={tx} facts={facts} showReview={showReview && !selection} />
          {showForeign && tx.currency && tx.currency !== active.base && (
            <span className="bg-secondary text-secondary-foreground shrink-0 rounded-full px-2 text-[11px] leading-[18px]">{tx.currency}</span>
          )}
          {/* Beside confirm buttons a phone has no room for them. */}
          <TagChips facts={facts} className={cn(trailing && 'max-md:hidden')} />
        </>
      }
      subtitle={(merchant || when || note || showAccount) && (
        <RowDetails
          name={merchant}
          when={when}
          account={showAccount && facts.account}
          accountClass={cn(showAccount === 'wide' && 'max-md:hidden')}
          note={note}
          lines={lines}
        />
      )}
      amount={facts.amount(amountIn)}
      amountNote={
        balance && (
          <>
            <span className="sr-only">{t('balanceAfter')} </span>
            <Amount value={balance.value} currency={balance.currency} kind="inherit" />
          </>
        )
      }
      stripe={kind}
      trailing={trailing}
      onPress={readOnly ? undefined : selection ? selection.onToggle : onPress ?? (() => openTransaction(tx.id))}
      pressed={selection ? selection.on : undefined}
      current={current}
      highlighted={selection?.on}
    />
  );
}

/** Header cell classes per column, matching TransactionTableRow. */
export const TRANSACTION_TABLE_CELL = {
  date: 'py-2.5 pr-2 pl-4 lg:pr-4',
  merchant: 'px-2 py-2.5 lg:px-4',
  category: 'px-2 py-2.5 lg:px-4',
  account: 'px-2 py-2.5 lg:px-4',
  status: 'px-4 py-2.5 max-lg:hidden',
  // Clears the stripe, so the word sits over the figures.
  amount: 'py-2.5 pr-[31px] pl-2 text-right lg:pl-4',
} as const;

/**
 * The same transaction as a row of a wide table, where merchant and category have
 * a column each. Columns: date, merchant, category, account, status, amount;
 * `TRANSACTION_TABLE_CELL` has the header's matching classes. Below 1024px the
 * status column goes and a pending row carries the clock instead.
 */
export function TransactionTableRow({
  tx,
  selection,
  className,
}: {
  tx: Tx;
  selection?: RowSelection;
  className?: string;
}) {
  const facts = useTransactionFacts(tx);
  const { openTransaction } = useTransactionDialog();
  const current = useOpenEntry() === (tx.entryId ?? tx.id);
  const { t, kind, category } = facts;
  const activate = () => (selection ? selection.onToggle() : openTransaction(tx.id));
  // A description the engine wrote ("Transfer to Savings", in English) says less
  // than the row's own title does in the reader's language.
  const name = (!facts.generated && tx.merchant.trim()) || facts.title.text;
  // Where there is no category by nature the column says the type, as long as the
  // merchant column isn't saying it already.
  const typeWord = kind === 'transfer' || kind === 'adjustment' ? t(kind) : t('uncategorized');
  const categoryText = category?.name
    ?? [facts.title.from === 'type' || facts.title.from === 'link' ? facts.title.text : typeWord, typeWord].find((word) => word !== name)
    ?? '—';
  return (
    // A table row can't carry a button role without breaking the table, so the
    // first cell holds a real button: keyboard and screen-reader users operate
    // the row there, a pointer anywhere on the row does the same.
    <tr
      onClick={activate}
      className={cn('border-border hover:bg-muted/50 cursor-pointer border-t transition-colors', selection?.on && 'bg-primary/5', current && 'bg-primary/10 hover:bg-primary/10', className)}
    >
      <td className="text-muted-foreground p-0 text-[13px] tabular-nums lg:whitespace-nowrap">
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); activate(); }}
          aria-pressed={selection ? selection.on : undefined}
          aria-current={current || undefined}
          aria-label={selection ? t('selectAria', { name }) : t('openAria', { name })}
          className="focus-visible:ring-ring/60 w-full cursor-pointer py-3 pr-2 pl-4 text-left lg:pr-4 outline-none focus-visible:ring-2 focus-visible:ring-inset"
        >
          {whenLabel(tx.date, tx.time)}
        </button>
      </td>
      <td className="px-2 py-2 lg:px-4">
        <div className="flex items-center gap-3">
          {selection
            ? <Tick on={selection.on} tone={selection.tone ?? 'select'} />
            : <CategoryGlyph icon={category?.icon} color={category?.color} kind={kind} dimmed={tx.pending} size={18} />}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="min-w-0">{name}</span>
            <StatusMarks tx={tx} facts={facts} pendingClass="lg:hidden" />
            <TagChips facts={facts} />
          </div>
        </div>
      </td>
      <td className="text-muted-foreground px-2 py-2 lg:px-4">{categoryText}</td>
      <td className="text-muted-foreground px-2 py-2 lg:px-4">{facts.account}</td>
      <td className="px-4 py-2 text-[13px] max-lg:hidden">
        {tx.pending ? (
          <span className="text-warning">{t('statusPending')}</span>
        ) : (
          <span className="text-muted-foreground">{t('statusPosted')}</span>
        )}
      </td>
      <td className="py-2 pr-4 pl-2 lg:pl-4">
        <div className="flex items-center justify-end gap-3">
          <span data-slot="row-amount" className="font-medium whitespace-nowrap">{facts.amount('display')}</span>
          <KindStripe kind={kind} className="h-5" />
          <span className="sr-only">{t(`kind.${kind}`)}</span>
        </div>
      </td>
    </tr>
  );
}
