'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, ChevD, Search, X } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { useMerchantPicker, type MerchantResolution } from '@/components/merchant-picker-dialog';
import { TransactionRow, type RowSelection } from '@/components/transaction-row';
import { Button } from '@/components/ui/button';
import { useLookups } from '@/components/use-lookups';
import { actionIds, type ActivityRow } from '@/lib/activity';
import { matchCounterparty, type CatalogEntry, type Match } from '@/lib/matcher/counterparty';
import { kindOf } from '@/lib/select';
import { useFinanceStore, type Tx } from '@/lib/store';
import type { SyncResult } from '@/lib/store/hydrate';
import { cn } from '@/lib/utils';

/** For this long after a press took a row away, the row that moved into its place does
 *  not take the second half of a double press. */
const HOLD_MS = 700;

const CONFIRM = '[data-pending-confirm]';

export interface PendingActions {
  /** Confirm the whole of a row, under a merchant if it has one, and mark that merchant
   *  verified when the button said so. */
  confirm: (row: ActivityRow, merchant?: MerchantResolution, verify?: boolean) => void;
  /** Void the whole of it. */
  discard: (row: ActivityRow) => void;
  /** What a row is called in a button's name and in a message. */
  nameOf: (row: ActivityRow) => string;
}

/** Confirming and voiding pending rows, once per page: Activity and Pending share it. */
export function usePendingActions(): PendingActions {
  const t = useTranslations('pendingRow');
  const { acctById, catById } = useLookups();
  const confirmPending = useFinanceStore((s) => s.confirmPending);
  const confirmPendingWithMatch = useFinanceStore((s) => s.confirmPendingWithMatch);
  const cancelPending = useFinanceStore((s) => s.cancelPending);
  const verifyCounterparty = useFinanceStore((s) => s.verifyCounterparty);

  const heldUntil = useRef(0);
  useEffect(() => {
    // The browser counts the clicks of a double press (`detail`), and gives a key's 0. A
    // first click on another row is always meant.
    const onClick = (e: MouseEvent) => {
      if (e.detail === 1 || performance.now() >= heldUntil.current) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  /** The row is gone as soon as it is pressed, and the focus with it: the next row's
   *  button gets it, or the last one's. */
  const leaving = useCallback(() => {
    heldUntil.current = performance.now() + HOLD_MS;
    const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(CONFIRM)].filter((b) => !b.disabled && b.getClientRects().length > 0);
    const row = document.activeElement?.closest('tr, [data-pending-row]');
    const at = row ? buttons().findIndex((b) => row.contains(b)) : -1;
    if (at < 0) return;
    setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const left = buttons();
      left[Math.min(at, left.length - 1)]?.focus({ preventScroll: true });
    });
  }, []);

  const nameOf = useCallback((row: ActivityRow) => {
    if (row.legs.length > 1 && kindOf(row.tx) === 'transfer') return row.legs.map((l) => acctById(l.account).name).join(' → ');
    return row.tx.merchant.trim() || catById(row.tx.category).name;
  }, [acctById, catById]);

  const confirm = useCallback(async (row: ActivityRow, merchant?: MerchantResolution, verify?: boolean) => {
    leaving();
    const ids = actionIds(row);
    const done = merchant
      ? await confirmAs(ids, merchant, confirmPendingWithMatch)
      : (await Promise.all(ids.map(confirmPending))).every((r) => r.ok);
    // A refusal is told by the store, which also brings the row back.
    if (!done) return;
    if (verify && merchant?.kind === 'existing') verifyCounterparty(merchant.id);
    toast.success(merchant && merchant.name !== row.tx.merchant
      ? t(merchant.kind === 'new' ? 'toasts.savedAs' : 'toasts.linkedTo', { name: merchant.name })
      : t('toasts.confirmed', { name: nameOf(row) }));
  }, [leaving, confirmPending, confirmPendingWithMatch, verifyCounterparty, nameOf, t]);

  const discard = useCallback(async (row: ActivityRow) => {
    leaving();
    const done = await Promise.all(actionIds(row).map(cancelPending));
    if (done.every((r) => r.ok)) toast(t('toasts.voided', { name: nameOf(row) }));
  }, [leaving, cancelPending, nameOf, t]);

  return useMemo(() => ({ confirm, discard, nameOf }), [confirm, discard, nameOf]);
}

/** Confirm each entry of one purchase under one merchant. A new one is created once, by
 *  the first; the others link to it. */
async function confirmAs(
  [first, ...rest]: string[],
  merchant: MerchantResolution,
  confirm: (id: string, merchant: MerchantResolution) => Promise<SyncResult>,
): Promise<boolean> {
  if (!(await confirm(first, merchant)).ok) return false;
  const created = useFinanceStore.getState().transactions.find((t) => t.id === first)?.counterpartyId;
  const same: MerchantResolution = merchant.kind === 'new' && created ? { kind: 'existing', id: created, name: merchant.name } : merchant;
  return (await Promise.all(rest.map((id) => confirm(id, same)))).every((r) => r.ok);
}

/** Holding Enter down presses a button over and over. */
const noRepeat = (e: KeyboardEvent) => { if (e.repeat) e.preventDefault(); };

/** Confirm and void, after a row. With a `label` the first says it in words from tablet
 *  width up. */
export function PendingButtons({ row, actions, onConfirm = () => actions.confirm(row), label, disabled }: {
  row: ActivityRow;
  actions: PendingActions;
  onConfirm?: () => void;
  label?: string;
  disabled?: boolean;
}) {
  const t = useTranslations('pendingRow');
  const name = actions.nameOf(row);
  return (
    <>
      <Button
        data-pending-confirm
        size="icon"
        variant={label ? 'outline' : 'ghost'}
        // One width, so the amounts beside it stay in line.
        className={cn('rounded-full', label ? 'max-md:border-0 max-md:bg-transparent max-md:shadow-none md:mr-1 md:ml-3 md:w-40' : 'text-primary')}
        aria-label={label ? `${label}: ${name}` : t('confirmAria', { name })}
        title={label ?? t('confirm.default')}
        disabled={disabled}
        onKeyDown={noRepeat}
        onClick={onConfirm}
      >
        <Check size={16} strokeWidth={2} />
        {label && <span className="max-md:hidden">{label}</span>}
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="text-muted-foreground rounded-full"
        aria-label={t('voidAria', { name })}
        title={t('void')}
        onKeyDown={noRepeat}
        onClick={() => actions.discard(row)}
      >
        <X size={16} />
      </Button>
    </>
  );
}

/** For half of a transfer between ledgers: confirming or voiding it does the same to the
 *  other half (#1044). Null when there is none, or it is confirmed already. */
export function useOtherLedgerNote(): (tx: Tx) => string | null {
  const t = useTranslations('pendingRow');
  const transactions = useFinanceStore((s) => s.transactions);
  const { ledgers } = useLedger();
  return useCallback((tx: Tx) => {
    if (!tx.interledgerLinkId) return null;
    const other = transactions.find((o) => o.interledgerLinkId === tx.interledgerLinkId && o.entryId !== tx.entryId && o.pending);
    const ledger = ledgers.find((l) => l.id === other?.ledgerId);
    return ledger ? t('otherLedger', { ledger: ledger.name }) : null;
  }, [transactions, ledgers, t]);
}

/** A line under a row, in line with its text. */
function Under({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground px-4 pb-2.5 pl-[52px] text-[13px]">{children}</div>;
}

/** A pending row in Activity: confirm or void it as it is. */
export function PendingFeedRow({ row, actions, selection }: { row: ActivityRow; actions: PendingActions; selection?: RowSelection }) {
  const note = useOtherLedgerNote()(row.tx);
  return (
    <div data-pending-row>
      <TransactionRow
        tx={row.tx}
        legs={row.legs}
        lines={2}
        selection={selection}
        trailing={selection ? undefined : <PendingButtons row={row} actions={actions} />}
      />
      {note && !selection && <Under>{note}</Under>}
    </div>
  );
}

/** A row of the Pending page. Under a purchase, an income or a refund is the merchant it
 *  will be filed under; a transfer has none, and is confirmed as it is. */
export function PendingRow({ row, actions }: { row: ActivityRow; actions: PendingActions }) {
  const { tx } = row;
  const t = useTranslations('pendingRow');
  const counterparties = useFinanceStore((s) => s.counterparties);
  const { openMerchantPicker } = useMerchantPicker();
  const note = useOtherLedgerNote()(tx);
  const takesMerchant = ['expense', 'income', 'refund'].includes(kindOf(tx));

  const catalog: CatalogEntry[] = useMemo(
    () => counterparties.map((c) => ({ id: c.id, name: c.name, verified: c.verified })),
    [counterparties],
  );
  const match = useMemo(() => (takesMerchant ? matchCounterparty(tx.merchant, catalog) : null), [takesMerchant, tx.merchant, catalog]);
  // What the user picked instead of the match, and what they typed as a new name.
  const [picked, setPicked] = useState<MerchantResolution | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const newName = typed ?? (match?.kind === 'none' ? match.suggestedName : '');
  const merchant = match && pendingConfirmResolution(match, picked, newName);
  const does = match && merchant ? confirmLabelKey(match, merchant) : 'default';

  return (
    <div data-pending-row>
      <TransactionRow
        tx={tx}
        legs={row.legs}
        showAccount={kindOf(tx) === 'transfer' ? undefined : 'always'}
        showForeign
        lines={3}
        trailing={
          <PendingButtons
            row={row}
            actions={actions}
            onConfirm={() => actions.confirm(row, merchant ?? undefined, does === 'verify')}
            disabled={match !== null && merchant === null}
            label={t(`confirm.${does}`)}
          />
        }
      />
      {note && <Under>{note}</Under>}
      {match && (
        <Under>
          <MerchantLine
            match={match}
            merchant={merchant}
            picked={picked}
            newName={newName}
            onType={setTyped}
            onPick={setPicked}
            onOther={() => openMerchantPicker(picked?.name ?? tx.merchant, (res) => { if (res) setPicked(res); })}
          />
        </Under>
      )}
    </div>
  );
}

const CHIP = 'focus-ring inline-flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium';

function MerchantLine({ match, merchant, picked, newName, onType, onPick, onOther }: {
  match: Match;
  /** What the row will be confirmed with. */
  merchant: MerchantResolution | null;
  picked: MerchantResolution | null;
  newName: string;
  onType: (name: string) => void;
  onPick: (merchant: MerchantResolution | null) => void;
  /** Choose from every merchant. */
  onOther: () => void;
}) {
  const t = useTranslations('pendingRow');
  const unverified = <span className="border-warning/40 text-warning shrink-0 rounded border px-1 text-[10px]">{t('unverified')}</span>;
  const candidates = match.kind === 'ambiguous' ? match.candidates : [];

  if (!picked && match.kind === 'none') {
    return (
      <div className="flex items-center gap-1.5">
        <span className="shrink-0">{t('saveAs')}</span>
        <input
          type="text"
          value={newName}
          onChange={(e) => onType(e.target.value)}
          placeholder={t('saveAsPlaceholder')}
          aria-label={t('saveAsAria')}
          // 16px on a phone: iOS Safari zooms the page into anything smaller.
          className="bg-secondary text-foreground placeholder:text-muted-foreground focus-ring h-7 w-full max-w-64 min-w-0 rounded-md border-0 px-2.5 text-base outline-none md:text-xs"
        />
        <button type="button" onClick={onOther} className={cn(CHIP, 'border-border text-muted-foreground hover:text-foreground shrink-0 border-dashed')}>
          <Search size={10} aria-hidden />{t('other')}
        </button>
      </div>
    );
  }
  if (candidates.length > 0 && (!picked || candidates.some((c) => picked.kind === 'existing' && c.id === picked.id))) {
    return (
      <div role="group" aria-label={t('pickMerchant')} className="flex flex-wrap items-center gap-1.5">
        <span aria-hidden>{t('pickMerchant')}</span>
        {candidates.map((c) => {
          const on = merchant?.kind === 'existing' && merchant.id === c.id;
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={on}
              onClick={() => onPick({ kind: 'existing', id: c.id, name: c.name })}
              className={cn(CHIP, on ? 'border-primary bg-primary/10 text-primary' : 'border-border text-foreground hover:border-foreground/30')}
            >
              <span className="truncate">{c.name}</span>
              {!c.verified && unverified}
            </button>
          );
        })}
        <button type="button" onClick={onOther} className={cn(CHIP, 'border-border text-muted-foreground hover:text-foreground border-dashed')}>
          <Search size={10} aria-hidden />{t('other')}
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <span className="shrink-0">{t('merchantLabel')}</span>
      <button
        type="button"
        onClick={onOther}
        aria-label={t('changeMerchant', { name: merchant?.name ?? '' })}
        className={cn(CHIP, 'border-border text-foreground hover:border-foreground/30')}
      >
        <span className="truncate">{merchant?.name}</span>
        {!picked && match.kind === 'unverified' && unverified}
        <ChevD size={12} aria-hidden className="text-muted-foreground shrink-0" />
      </button>
      {picked && (
        <button type="button" onClick={() => onPick(null)} aria-label={t('clearOverride')} className="focus-ring text-muted-foreground hover:text-foreground cursor-pointer rounded-full p-1.5">
          <X size={12} />
        </button>
      )}
    </div>
  );
}

// --- helpers ---

/** The resolution the row will confirm with, or null while it is not ready.
 *  A verified/unverified match resolves to its candidate; an ambiguous match
 *  starts at the top candidate and a clicked chip overrides it; a no-match row
 *  confirms as a new merchant from the typed name. */
export function pendingConfirmResolution(
  match: Match,
  override: MerchantResolution | null,
  newName: string,
): MerchantResolution | null {
  if (override) return override;
  const fallback = defaultResolution(match);
  if (fallback) return fallback;
  if (match.kind === 'none') {
    const name = newName.trim();
    if (name) return { kind: 'new', name };
  }
  return null;
}

function defaultResolution(match: Match): MerchantResolution | null {
  if (match.kind === 'verified' || match.kind === 'unverified') {
    return { kind: 'existing', id: match.candidate.id, name: match.candidate.name };
  }
  if (match.kind === 'ambiguous') {
    // Pre-select the top candidate so Confirm works immediately; the candidate
    // chips stay visible and clicking one switches the resolution to it.
    const top = match.candidates[0];
    if (top) return { kind: 'existing', id: top.id, name: top.name };
  }
  return null;
}

function confirmLabelKey(match: Match, merchant: MerchantResolution): 'verify' | 'create' | 'default' {
  if (merchant.kind === 'new') return 'create';
  return match.kind === 'unverified' && merchant.id === match.candidate.id ? 'verify' : 'default';
}
