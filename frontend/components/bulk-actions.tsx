'use client';

import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CategoryPicker } from '@/components/form-pickers';
import { Check, Grid, Trash, X, type LucideIcon } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { useUndoToast } from '@/components/use-undo-toast';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { actionIds, recategorizableIds, shownInPart, type ActivityRow } from '@/lib/activity';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';
import type { Tx } from '@/shared/types/transactions';
import type { SyncResult } from '@/lib/store/hydrate';
import { cn } from '@/lib/utils';

const entryOf = (tx: Tx) => tx.entryId ?? tx.id;
const entriesOf = (rows: readonly ActivityRow[]) => [...new Set(rows.flatMap((row) => row.legs.map(entryOf)))];

/** The other halves, in other ledgers, of the transfers between ledgers among these rows. */
function otherHalves(rows: readonly ActivityRow[]): Tx[] {
  const links = new Set(rows.flatMap((row) => row.legs.flatMap((l) => l.interledgerLinkId ?? [])));
  if (links.size === 0) return [];
  const own = new Set(entriesOf(rows));
  return useFinanceStore.getState().transactions.filter((t) => t.interledgerLinkId != null && links.has(t.interledgerLinkId) && !own.has(entryOf(t)));
}

/** How many of these rows are one card of a purchase whose other cards stay. */
function loneCards(rows: readonly ActivityRow[]): number {
  const own = new Set(entriesOf(rows));
  const staying = new Set(useFinanceStore.getState().transactions.filter((t) => t.groupId != null && !own.has(entryOf(t))).map((t) => t.groupId));
  return rows.filter((row) => row.tx.groupId != null && staying.has(row.tx.groupId)).length;
}

/** What the server says it changed when that isn't all that was named (another tab got
 *  there first), else the rows, which is what the user counted. */
const changed = (rows: readonly ActivityRow[], named: readonly string[], count: number | undefined) =>
  (count === undefined || count === named.length ? rows.length : count);

export interface BulkActions {
  /** Confirm the pending ones among the rows, as they are. */
  confirm: (rows: ActivityRow[]) => void;
  recategorize: (rows: ActivityRow[], categoryId: string) => void;
  /** Ask, then delete the whole of each. */
  remove: (rows: ActivityRow[]) => void;
  /** On its way: nothing else can be started. */
  busy: boolean;
  /** The question `remove` asks. Draw it on the page, which outlives the bar. */
  prompt: ReactNode;
}

/** What can be done with the picked rows of the Transactions page. Each is one write,
 *  all or nothing: after a refusal, which the store tells, nothing has changed and the
 *  rows are still picked. `onDone` is called when it went through. */
export function useBulkActions(onDone: () => void): BulkActions {
  const t = useTranslations('activity.selectMode');
  const tCommon = useTranslations('common');
  const { activeId, ledgers } = useLedger();
  const categories = useFinanceStore((s) => s.categories);
  const bulkRecategorize = useFinanceStore((s) => s.bulkRecategorize);
  const confirmEntries = useFinanceStore((s) => s.confirmEntries);
  const deleteTransactions = useFinanceStore((s) => s.deleteTransactions);
  const undoToast = useUndoToast();

  const [busy, setBusy] = useState(false);
  const run = async (write: () => Promise<SyncResult>, say: (count: number | undefined, undo: string | undefined) => void) => {
    if (busy) return;
    setBusy(true);
    const result = await write();
    setBusy(false);
    if (!result.ok) return;
    say(result.count, result.undo);
    onDone();
  };
  const ledgerNames = (halves: Tx[]) => [...new Set(halves.map((half) => ledgers.find((l) => l.id === half.ledgerId)?.name ?? ''))].filter(Boolean).join(', ');

  const confirm = (rows: ActivityRow[]) => {
    const pending = rows.filter((row) => row.pending);
    const named = entriesOf(pending);
    const elsewhere = ledgerNames(otherHalves(pending).filter((half) => half.pending));
    void run(() => confirmEntries(activeId, named), (count) => {
      toast.success(t('confirmedToast', { count: changed(pending, named, count) }), {
        description: elsewhere ? t('confirmedElsewhere', { ledgers: elsewhere }) : undefined,
      });
    });
  };

  const recategorize = (rows: ActivityRow[], categoryId: string) => {
    const can = rows.filter((row) => recategorizableIds(row).length > 0);
    const kept = rows.length - can.length;
    const why = kept > 0 ? t('keptCategory', { count: kept }) : undefined;
    if (can.length === 0) return void toast.info(t('noneRecategorized'), { description: why });
    const named = can.flatMap(recategorizableIds);
    const category = categories.find((c) => c.id === categoryId)?.name ?? '';
    void run(() => bulkRecategorize(named, categoryId), (count) => {
      toast.success(t('appliedToast', { category, count: changed(can, named, count) }), { description: why });
    });
  };

  // The question is about the rows that were picked when it was asked, and so is the
  // answer, whatever arrives from another tab meanwhile.
  const [question, setQuestion] = useState<{ rows: ActivityRow[]; notes: string[] } | null>(null);
  const [asking, setAsking] = useState(false);
  const deleted = useRef(false);
  const remove = (rows: ActivityRow[]) => {
    const halves = otherHalves(rows);
    const inPart = rows.filter(shownInPart).length;
    const cards = loneCards(rows);
    deleted.current = false;
    setQuestion({
      rows,
      notes: [
        t('deleteDialog.description', { count: rows.length }),
        ...(halves.length > 0 ? [t('deleteDialog.betweenLedgers', { count: halves.length, ledgers: ledgerNames(halves) })] : []),
        ...(inPart > 0 ? [t('deleteDialog.inPart', { count: inPart })] : []),
        ...(cards > 0 ? [t('deleteDialog.oneCard', { count: cards })] : []),
      ],
    });
    setAsking(true);
  };
  const doRemove = () => {
    if (!question) return;
    const named = question.rows.flatMap(actionIds);
    void run(() => ownSave(() => deleteTransactions(named)), (count, undo) => {
      deleted.current = true;
      setAsking(false);
      const gone = changed(question.rows, named, count);
      undoToast({ message: t('deletedToast', { count: gone }), count: gone, undo });
    });
  };
  const prompt = (
    <ConfirmDialog
      open={asking}
      onOpenChange={setAsking}
      title={question && t('deleteDialog.title', { count: question.rows.length })}
      description={question?.notes.join(' ')}
      confirmLabel={tCommon('delete')}
      destructive
      busy={busy}
      // The button that asked is gone with the bar.
      finalFocus={() => (deleted.current && document.querySelector<HTMLElement>('[data-pending-home]')) || true}
      onConfirm={doRemove}
    />
  );
  return { confirm, recategorize, remove, busy, prompt };
}

/** While rows are being picked: how many, all of them, what to do with them, and done.
 *  On a phone the actions are icons, so that it fits 320px. */
export function PickingBar({ picked, total, actions, onPickAll, onDone }: {
  picked: ActivityRow[];
  total: number;
  actions: BulkActions;
  onPickAll: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('activity.selectMode');
  const tCommon = useTranslations('common');
  const { activeId } = useLedger();
  const [filing, setFiling] = useState(false);
  const pending = picked.filter((row) => row.pending).length;
  const none = picked.length === 0 || actions.busy;
  return (
    <div
      role="region"
      aria-label={t('regionAria')}
      // Takes the floating +'s place on a phone (see AddTransactionButton).
      data-covers-fab
      className="bg-card border-border fixed inset-x-4 bottom-[calc(var(--finch-mobile-tab-bar-height)+0.75rem)] z-30 flex flex-wrap items-center justify-end gap-1 rounded-2xl border p-2 pl-3 shadow-lg md:right-6 md:bottom-6 md:left-auto md:pl-4"
    >
      <div className="mr-auto flex shrink-0 flex-col items-start md:flex-row md:items-center md:gap-3 md:pr-2">
        <span className="text-[13px] font-medium whitespace-nowrap tabular-nums" role="status">{t('selectedCount', { count: picked.length })}</span>
        {picked.length < total && (
          <button type="button" onClick={onPickAll} className="focus-ring text-primary cursor-pointer rounded-sm text-[13px] whitespace-nowrap hover:underline">
            {t('selectAll', { total })}
          </button>
        )}
      </div>
      {/* First, so the others don't move when it comes and goes. */}
      {pending > 0 && <Action icon={Check} label={t('confirm', { count: pending })} disabled={none} onClick={() => actions.confirm(picked)} className="text-primary" />}
      <Action icon={Grid} label={t('recategorizePlaceholder')} disabled={none} onClick={() => setFiling(true)} />
      <Action icon={Trash} label={tCommon('delete')} disabled={none} onClick={() => actions.remove(picked)} className="text-destructive" />
      <Button variant="ghost" size="icon" className="rounded-full" disabled={actions.busy} onClick={onDone} aria-label={t('exitAria')} title={t('exit')}><X size={16} /></Button>
      <CategoryPicker
        open={filing}
        onOpenChange={setFiling}
        ledgerId={activeId}
        income={picked.length > 0 && picked.every((row) => row.tx.amount > 0)}
        value={null}
        onChange={(id) => { if (id) actions.recategorize(picked, id); }}
      />
    </div>
  );
}

/** An icon, with its name beside it where there is room. */
function Action({ icon: Icon, label, className, ...props }: { icon: LucideIcon; label: string; className?: string; disabled: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} title={label} className={cn('gap-1.5 rounded-full lg:w-auto lg:px-3', className)} {...props}>
      <Icon size={16} />
      <span className="max-lg:hidden">{label}</span>
    </Button>
  );
}
