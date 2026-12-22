'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FormSheet } from '@/components/form-sheet';
import { useLedger } from '@/components/ledger-provider';
import { RuleBuilderDialog, type RulePrefill } from '@/components/rule-builder-dialog';
import { TransactionView } from '@/components/transaction-view';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useFollowLedger } from '@/components/use-follow-ledger';
import { useLeaveGuard, type Leaving } from '@/components/use-leave-guard';
import { useLookups } from '@/components/use-lookups';
import { usePagePresses } from '@/components/use-page-presses';
import { useTransaction } from '@/components/use-transaction';
import { useFinanceStore } from '@/lib/store';

interface TransactionDialogValue {
  /** Open a transaction, by its row's id or its entry's. With another one open, that
   *  one makes way for it, after asking when it has unsaved changes. */
  openTransaction: (id: string) => void;
  /** Go somewhere else: does `then` at once, or after closing what is open, the panel
   *  or a transaction that is the page itself. Asks when there are unsaved changes. */
  leaveTransaction: (then: () => void) => void;
  /** A transaction page says how it is left; null when it goes. */
  registerPage: (leave: ((leaving: Leaving) => void) | null) => void;
  /** Offer a rule that always files this merchant under this category. */
  offerRule: (merchant: string, categoryId: string) => void;
}

const TransactionDialogContext = createContext<TransactionDialogValue | null>(null);
const OpenEntryContext = createContext<string | null>(null);

/** The entry the panel is showing, or null: its rows are marked. */
export const useOpenEntry = () => useContext(OpenEntryContext);

/** Opens the one transaction view, from any row that shows a transaction. */
export function useTransactionDialog(): TransactionDialogValue {
  const ctx = useContext(TransactionDialogContext);
  if (!ctx) throw new Error('useTransactionDialog must be used within TransactionDialogProvider');
  return ctx;
}

/**
 * Where a transaction opens: a panel at the right edge from tablet width up, the
 * whole screen on a phone. The panel lies over the page and the page stays usable,
 * so another row can be opened straight away.
 */
export function TransactionDialogProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('txn');
  // `view` outlives `open`, so the panel still has its content while it slides out.
  // Another `turn` starts the view afresh, with nothing typed.
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<{ id: string; turn: number } | null>(null);

  const close = useCallback(() => setOpen(false), []);
  const { leave, prompt, work, onWork } = useLeaveGuard({ open, onLeave: close });

  const uses = useRef(0);
  const show = useCallback((id: string) => {
    uses.current += 1;
    setView((v) => ({ id, turn: (v?.turn ?? 0) + 1 }));
    setOpen(true);
  }, []);
  const isOpen = useRef(open);
  useEffect(() => { isOpen.current = open; }, [open]);
  const openTransaction = useCallback((id: string) => {
    if (isOpen.current) leave({ instead: () => show(id) });
    else show(id);
  }, [leave, show]);
  const pageLeave = useRef<((leaving: Leaving) => void) | null>(null);
  const registerPage = useCallback<TransactionDialogValue['registerPage']>((leavePage) => { pageLeave.current = leavePage; }, []);
  const leaveTransaction = useCallback((then: () => void) => {
    // The panel can be open over such a page, so both may have something to lose.
    const leavePage = () => (pageLeave.current ? pageLeave.current({ then }) : then());
    if (isOpen.current) leave({ then: leavePage });
    else leavePage();
  }, [leave]);

  usePagePresses({
    active: open,
    dirty: work.dirty || work.busy,
    leave,
    reset: useCallback(() => setView((v) => v && { ...v, turn: v.turn + 1 }), []),
    closeUnlessReused: useCallback(() => {
      const before = uses.current;
      setTimeout(() => { if (uses.current === before) close(); });
    }, [close]),
  });

  // The page or the ledger changed under it (a menu item, a pick in another tab):
  // with nothing typed there is no reason to stay. Unsaved changes stay open.
  const { activeId } = useLedger();
  const under = `${usePathname()} ${activeId}`;
  const [seen, setSeen] = useState(under);
  if (seen !== under) {
    setSeen(under);
    if (!work.dirty && !work.busy) setOpen(false);
  }

  const { offerRule, ruleBuilder } = useRuleOffer();
  const value = useMemo(
    () => ({ openTransaction, leaveTransaction, registerPage, offerRule }),
    [openTransaction, leaveTransaction, registerPage, offerRule],
  );
  const openEntry = useTransaction(view?.id ?? '')?.entryId ?? null;

  return (
    <TransactionDialogContext.Provider value={value}>
      <OpenEntryContext.Provider value={open ? openEntry : null}>{children}</OpenEntryContext.Provider>
      <FormSheet open={open} onLeave={leave} title={t('title')} variant="panel">
        {view && (
          <TransactionView
            key={view.turn}
            id={view.id}
            leave={leave}
            onDone={close}
            onWork={onWork}
            openTransaction={openTransaction}
            onCategorised={offerRule}
          />
        )}
        {prompt}
      </FormSheet>
      {ruleBuilder}
    </TransactionDialogContext.Provider>
  );
}

/** After a category was changed by hand: a toast that offers to always do that, for a
 *  merchant that has no such rule yet. */
function useRuleOffer() {
  const t = useTranslations('txn.ruleOffer');
  const { activeId } = useLedger();
  const { catById } = useLookups();
  const rules = useFinanceStore((s) => s.rules);
  const [prefill, setPrefill] = useState<RulePrefill | null>(null);

  const offerRule = useCallback((merchant: string, categoryId: string) => {
    const already = rules.some((r) =>
      r.ledgerId === activeId
      && JSON.stringify(r.condition).toLowerCase().includes(merchant.toLowerCase())
      && r.actions.some((a) => a.type === 'set_category' && a.categoryId === categoryId));
    if (already) return;
    const category = catById(categoryId).name;
    toast(t('prompt', { merchant, category }), {
      duration: 12_000,
      action: {
        label: t('create'),
        onClick: () => setPrefill({
          name: `${merchant} → ${category}`,
          leaves: [{ field: 'merchant', op: 'contains', value: merchant }],
          actions: [{ type: 'set_category', categoryId }],
        }),
      },
    });
  }, [rules, activeId, catById, t]);

  return {
    offerRule,
    ruleBuilder: <RuleBuilderDialog rule={null} open={prefill !== null} onClose={() => setPrefill(null)} prefill={prefill ?? undefined} />,
  };
}

/** The same view as a page of its own, for a link to one transaction. */
export function TransactionPage({ id, backHref }: { id: string; backHref: string }) {
  const router = useRouter();
  const { openTransaction, registerPage, offerRule } = useTransactionDialog();
  const found = useTransaction(id);
  const [turn, setTurn] = useState(0);
  const reset = useCallback(() => setTurn((n) => n + 1), []);
  const { leave, finish, prompt, work, onWork } = useLeaveGuard({
    open: true, page: true, onLeave: () => router.push(backHref), onGiveUp: reset,
  });
  useEffect(() => {
    registerPage(leave);
    return () => registerPage(null);
  }, [registerPage, leave]);
  const held = work.dirty || work.busy;
  // Picking another ledger closes the page, but not over unsaved changes.
  const ready = useFollowLedger(
    found && !held ? { id: found.entryId, ledgerId: found.tx.ledgerId ?? 'personal' } : undefined, backHref,
  );
  usePagePresses({ active: held, dirty: true, leave, reset, closeUnlessReused: useCallback(() => {}, []) });
  if (found && !ready && !held) return <PageSkeleton rows={5} />;
  return (
    <div data-slot="transaction-page" className="mx-auto w-full max-w-xl">
      <TransactionView key={turn} id={id} leave={leave} onDone={finish} onWork={onWork} openTransaction={openTransaction} onCategorised={offerRule} />
      {prompt}
    </div>
  );
}
