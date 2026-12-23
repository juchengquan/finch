'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { ToggleChip } from '@/components/ui/toggle-chip';
import { Check, ChevD, Search, X } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { useMerchantPicker, type MerchantResolution } from '@/components/merchant-picker-dialog';
import { TransactionRow, type RowSelection } from '@/components/transaction-row';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { useLookups } from '@/components/use-lookups';
import { useUndoToast } from '@/components/use-undo-toast';
import { actionIds, type ActivityRow } from '@/lib/activity';
import { matchCounterparty, type CatalogEntry, type Match } from '@/lib/matcher/counterparty';
import { kindOf } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';
import type { SyncResult } from '@/lib/store/hydrate';
import { noRepeat } from '@/lib/no-repeat';
import { cn } from '@/lib/utils';

/** For this long after a press took a row away, the row that moved into its place does
 *  not take the second half of a double press. */
const HOLD_MS = 700;

/** What the user chose for a row on the Pending page, instead of what was suggested. */
export interface MerchantChoice {
  /** From the suggestions or from the whole list. */
  picked?: MerchantResolution | null;
  /** A name for a new one. */
  typed?: string;
}

const chosen = ({ picked, typed }: MerchantChoice = {}): MerchantResolution | null =>
  picked ?? (typed?.trim() ? { kind: 'new', name: typed.trim() } : null);

export interface PendingActions {
  /** Confirm the whole of a row, under a merchant if it has one, and mark that merchant
   *  verified when the button said so. */
  confirm: (row: ActivityRow, merchant?: MerchantResolution, verify?: boolean) => void;
  /** Confirm these rows, all that is due: those the user chose a merchant for under it,
   *  then `rest` for the others as they are. */
  confirmAll: (rows: ActivityRow[], choices: Record<string, MerchantChoice>, rest: () => Promise<SyncResult>) => Promise<boolean>;
  /** Ask, then void the whole of it. */
  discard: (row: ActivityRow) => void;
  /** What a row is called in a button's name and in a message. */
  nameOf: (row: ActivityRow) => string;
  /** The store's rows less those of a transaction that takes several writes, until the
   *  last one is answered: half of it must not be shown, or confirmed again. */
  shown: (transactions: Tx[]) => Tx[];
  /** Such a transaction is on its way. */
  busy: boolean;
  /** The question `discard` asks. Draw it anywhere on the page. */
  prompt: ReactNode;
}

/**
 * Where the focus goes once the row of the focused button is gone: to the same button of
 * the row that takes its place, in the same section, so that the next Enter does the
 * same thing or nothing. With no row left there, to the page (`data-pending-home`).
 */
function placeOfFocus(): (() => HTMLElement | null) | null {
  const button = document.activeElement?.closest<HTMLButtonElement>('[data-pending-action]');
  const section = button?.closest('[data-pending-section]');
  const home = button?.closest<HTMLElement>('[data-pending-home]') ?? null;
  if (!button || !section) return null;
  const same = () => [...section.querySelectorAll<HTMLButtonElement>(`[data-pending-action="${button.dataset.pendingAction}"]`)].filter((b) => !b.disabled);
  const at = same().indexOf(button);
  return () => {
    const left = section.isConnected ? same() : [];
    return left[Math.min(at, left.length - 1)] ?? home;
  };
}

/** Confirming and voiding pending rows, once per page: Activity, Pending and an account's
 *  page share it. */
export function usePendingActions(): PendingActions {
  const t = useTranslations('pendingRow');
  const { acctById, catById } = useLookups();
  const otherLedger = useOtherLedger();
  const confirmPending = useFinanceStore((s) => s.confirmPending);
  const confirmPendingWithMatch = useFinanceStore((s) => s.confirmPendingWithMatch);
  const cancelPending = useFinanceStore((s) => s.cancelPending);
  const deleteTransactions = useFinanceStore((s) => s.deleteTransactions);
  const undoToast = useUndoToast();
  const verifyCounterparty = useFinanceStore((s) => s.verifyCounterparty);

  const heldUntil = useRef(0);
  const hold = () => { heldUntil.current = performance.now() + HOLD_MS; };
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

  const [writing, setWriting] = useState<ReadonlySet<string>>(new Set());
  const shown = useCallback((all: Tx[]) => (writing.size ? all.filter((tx) => !writing.has(tx.id)) : all), [writing]);
  /** Keep the rows off the page while they are written, one entry after another. */
  const outOfSight = async (rows: ActivityRow[], write: () => Promise<boolean>) => {
    const ids = rows.flatMap((row) => row.legs.map((leg) => leg.id));
    setWriting((now) => new Set([...now, ...ids]));
    const done = await write();
    if (!done) await stateRead();
    setWriting((now) => new Set([...now].filter((id) => !ids.includes(id))));
    return done;
  };
  // A single entry is one write, which the store shows at once and takes back itself.
  const writeRow = (row: ActivityRow, write: () => Promise<boolean>) => (actionIds(row).length > 1 ? outOfSight([row], write) : write());

  const nameOf = (row: ActivityRow) => {
    if (row.legs.length > 1 && kindOf(row.tx) === 'transfer') return row.legs.map((l) => acctById(l.account).name).join(' → ');
    return row.tx.merchant.trim() || catById(row.tx.category).name;
  };

  const confirm = async (row: ActivityRow, merchant?: MerchantResolution, verify?: boolean) => {
    hold();
    const next = placeOfFocus();
    // After the row has gone, unless the focus went elsewhere meanwhile.
    if (next) setTimeout(() => { if (document.activeElement === document.body || !document.activeElement?.isConnected) next()?.focus({ preventScroll: true }); });
    const ids = actionIds(row);
    const done = await writeRow(row, async () => (merchant
      ? confirmAs(ids, merchant, confirmPendingWithMatch)
      : (await Promise.all(ids.map(confirmPending))).every((r) => r.ok)));
    // A refusal is told by the store, which also brings the row back.
    if (!done) return;
    if (verify && merchant?.kind === 'existing') verifyCounterparty(merchant.id);
    toast.success(merchant && merchant.name !== row.tx.merchant
      ? t(merchant.kind === 'new' ? 'toasts.savedAs' : 'toasts.linkedTo', { name: merchant.name })
      : t('toasts.confirmed', { name: nameOf(row) }));
  };

  const confirmAll: PendingActions['confirmAll'] = (rows, choices, rest) => {
    hold();
    return outOfSight(rows, async () => {
      for (const row of rows) {
        const merchant = chosen(choices[row.key]);
        if (merchant && !(await confirmAs(actionIds(row), merchant, confirmPendingWithMatch))) return false;
      }
      return (await rest()).ok;
    });
  };

  const [question, setQuestion] = useState<{ row: ActivityRow; next: ReturnType<typeof placeOfFocus> } | null>(null);
  const [asking, setAsking] = useState(false);
  const voided = useRef(false);
  const discard = (row: ActivityRow) => {
    // The second half of a double press must not answer the question it opened.
    hold();
    voided.current = false;
    setQuestion({ row, next: placeOfFocus() });
    setAsking(true);
  };
  const voidRow = async (row: ActivityRow) => {
    hold();
    voided.current = true;
    setAsking(false);
    const ids = actionIds(row);
    let undo: string | undefined;
    const done = await writeRow(row, async () => {
      // Several entries in one write, so that one Undo brings all of them back.
      const result = await (ids.length > 1 ? deleteTransactions(ids) : cancelPending(ids[0]));
      if (result.ok) undo = result.undo;
      return result.ok;
    });
    if (done) undoToast({ message: t('toasts.voided', { name: nameOf(row) }), count: 1, undo, say: toast });
  };
  const other = question && otherLedger(question.row.tx);
  const prompt = (
    <ConfirmDialog
      open={asking}
      onOpenChange={setAsking}
      title={question && t('voidDialog.title', { name: nameOf(question.row) })}
      description={question && [t('voidDialog.description'), other && t('voidDialog.otherLedger', { ledger: other })].filter(Boolean).join(' ')}
      confirmLabel={t('void')}
      destructive
      finalFocus={() => (voided.current && question?.next?.()) || true}
      onConfirm={() => { if (question && !voided.current) void voidRow(question.row); }}
    />
  );

  return { confirm, confirmAll, discard, nameOf, shown, busy: writing.size > 0, prompt };
}

/** The ledger as the server has it: after a refusal the store reads it again. */
const stateRead = () => new Promise<void>((resolve) => {
  const stop = useFinanceStore.subscribe(() => { stop(); resolve(); });
  // Offline there is nothing to wait for.
  setTimeout(() => { stop(); resolve(); }, 5000);
});

/** Confirm each entry of one purchase under one merchant, one after the other: a new one
 *  is created by the first and there for the next. */
async function confirmAs(
  ids: string[],
  merchant: MerchantResolution,
  confirm: (id: string, merchant: MerchantResolution) => Promise<SyncResult>,
): Promise<boolean> {
  const name = merchant.name.trim().toLowerCase();
  for (const id of ids) {
    const known = merchant.kind === 'new' && useFinanceStore.getState().counterparties.find((c) => c.name.trim().toLowerCase() === name);
    if (!(await confirm(id, known ? { kind: 'existing', id: known.id, name: known.name } : merchant)).ok) return false;
  }
  return true;
}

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
        data-pending-action="confirm"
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
        data-pending-action="void"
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

/** For half of a transfer between ledgers: the ledger of the other half, which confirming
 *  or voiding this one changes too (#1044). Null when there is none, or it is confirmed
 *  already. */
function useOtherLedger(): (tx: Tx) => string | null {
  const transactions = useFinanceStore((s) => s.transactions);
  const { ledgers } = useLedger();
  return (tx) => {
    if (!tx.interledgerLinkId) return null;
    const other = transactions.find((o) => o.interledgerLinkId === tx.interledgerLinkId && o.entryId !== tx.entryId && o.pending);
    return ledgers.find((l) => l.id === other?.ledgerId)?.name ?? null;
  };
}

/** The same in words, for the row. */
export function useOtherLedgerNote(): (tx: Tx) => string | null {
  const t = useTranslations('pendingRow');
  const otherLedger = useOtherLedger();
  return (tx) => {
    const ledger = otherLedger(tx);
    return ledger && t('otherLedger', { ledger });
  };
}

/** A line under a row, in line with its text. */
function Under({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground px-4 pb-2.5 pl-[52px] text-[13px]">{children}</div>;
}

/** A pending row in Activity: confirm or void it as it is. */
export function PendingFeedRow({ row, actions, selection }: { row: ActivityRow; actions: PendingActions; selection?: RowSelection }) {
  const note = useOtherLedgerNote()(row.tx);
  return (
    <div>
      <TransactionRow
        tx={row.tx}
        legs={row.legs}
        showAccount="wide"
        lines={3}
        selection={selection}
        trailing={selection ? undefined : <PendingButtons row={row} actions={actions} />}
      />
      {note && !selection && <Under>{note}</Under>}
    </div>
  );
}

/** A row of the Pending page. Under a purchase, an income or a refund is the merchant it
 *  will be filed under; a transfer has none, and is confirmed as it is. */
export function PendingRow({ row, actions, choice, onChoice }: {
  row: ActivityRow;
  actions: PendingActions;
  /** Kept by the page: "Confirm due" follows it too. */
  choice?: MerchantChoice;
  onChoice: (choice: MerchantChoice) => void;
}) {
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
  const { picked = null, typed } = choice ?? {};
  const pick = (merchant: MerchantResolution | null) => onChoice({ typed, picked: merchant });
  const newName = typed ?? (match?.kind === 'none' ? match.suggestedName : '');
  const merchant = match && pendingConfirmResolution(match, picked, newName);
  const does = match && merchant ? confirmLabelKey(match, merchant) : 'default';

  return (
    <div>
      <TransactionRow
        tx={tx}
        legs={row.legs}
        showAccount="always"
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
            onType={(name) => onChoice({ typed: name })}
            onPick={pick}
            onOther={() => openMerchantPicker(picked?.name ?? tx.merchant, (res) => { if (res) pick(res); })}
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
  const unverified = <Badge variant="outline-warning" className="bg-card">{t('unverified')}</Badge>;
  const candidates = match.kind === 'ambiguous' ? match.candidates : [];

  if (!picked && match.kind === 'none') {
    const guesses = match.guesses ?? [];
    const line = (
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
    if (guesses.length === 0) return line;
    return (
      <div className="flex flex-col gap-1.5">
        {line}
        <div role="group" aria-label={t('didYouMean')} className="flex flex-wrap items-center gap-1.5">
          <span aria-hidden>{t('didYouMean')}</span>
          {guesses.map((c) => (
            <ToggleChip key={c.id} size="sm" pressed={false} onPressedChange={() => onPick({ kind: 'existing', id: c.id, name: c.name })}>
              <span className="truncate">{c.name}</span>
              {!c.verified && unverified}
            </ToggleChip>
          ))}
        </div>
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
            <ToggleChip key={c.id} size="sm" pressed={on} onPressedChange={() => onPick({ kind: 'existing', id: c.id, name: c.name })}>
              <span className="truncate">{c.name}</span>
              {!c.verified && unverified}
            </ToggleChip>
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
