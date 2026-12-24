'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, Edit, Plus, Sync, Trash, X } from '@/components/icons';
import { ListPage } from '@/components/list-page';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ListCard, ListLinkRow } from '@/components/ui/list-card';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useHydrated } from '@/components/use-hydrated';
import { TransactionRow } from '@/components/transaction-row';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { useLedger } from '@/components/ledger-provider';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';
import { describeAction, describeActions, describeCondition } from '@/lib/rules/describe';
import { useDescribeDict } from '@/lib/rules/use-describe-dict';
import { applyRules } from '@/shared/rules/engine';
import { RuleBuilderDialog } from '@/components/rule-builder-dialog';
import { cn } from '@/lib/utils';
import type { Rule } from '@/shared/types/rules';

function useRelativeDays(): (iso: string | null) => string | null {
  const t = useTranslations('rules.relative');
  return (iso: string | null): string | null => {
    if (!iso) return null;
    const ts = new Date(iso).getTime();
    if (!Number.isFinite(ts)) return null;
    const days = Math.floor((Date.now() - ts) / 86400000);
    if (days < 1) return t('today');
    if (days < 2) return t('yesterday');
    if (days < 30) return t('daysAgo', { count: days });
    const months = Math.round(days / 30);
    return months === 1 ? t('lastMonth') : t('monthsAgo', { count: months });
  };
}

export default function RulesPage() {
  const { activeId, active } = useLedger();
  const t = useTranslations('rules');
  const relativeDays = useRelativeDays();
  const describeDict = useDescribeDict();
  const hydrated = useHydrated();
  const rules = useFinanceStore((s) => s.rules);
  const txns = useFinanceStore((s) => s.transactions);
  const updateRule = useFinanceStore((s) => s.updateRule);
  const deleteRule = useFinanceStore((s) => s.deleteRule);
  const backfillRule = useFinanceStore((s) => s.backfillRule);
  const [openRule, setOpenRule] = useState<Rule | null>(null);
  const [builderRule, setBuilderRule] = useState<Rule | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Rule | null>(null);
  const [confirmBackfill, setConfirmBackfill] = useState<Rule | null>(null);
  const [confirmBusy, setConfirmBusy] = useState<'delete' | 'backfill' | null>(null);
  const confirmBusyRef = useRef<'delete' | 'backfill' | null>(null);

  const openNewBuilder = () => {
    setBuilderRule(null);
    setBuilderOpen(true);
  };
  const openEditBuilder = (r: Rule) => {
    setBuilderRule(r);
    setBuilderOpen(true);
    setOpenRule(null);
  };
  const closeBuilder = () => setBuilderOpen(false);

  // Saved is said and the sheet or question closed only on the server's answer; a
  // refusal keeps it as it was (the store or the update notice says why).
  const onToggle = async (r: Rule) => {
    const res = await updateRule(r.id, { isActive: !r.isActive });
    if (!res.ok) return;
    const name = r.name ?? t('row.unnamed');
    toast.success(r.isActive ? t('toasts.disabled', { name }) : t('toasts.enabled', { name }));
    setOpenRule(null);
  };

  const onDelete = async (r: Rule) => {
    if (confirmBusyRef.current) return;
    confirmBusyRef.current = 'delete';
    setConfirmBusy('delete');
    try {
      const res = await ownSave(() => deleteRule(r.id));
      if (!res.ok) return;
      toast.success(t('toasts.deleted', { name: r.name ?? t('row.unnamed') }));
      setConfirmDelete(null);
      setOpenRule(null);
    } finally {
      confirmBusyRef.current = null;
      setConfirmBusy(null);
    }
  };

  const previewBackfill = (r: Rule) => {
    const candidates = txns.filter((tx) => (tx.ledgerId ?? 'personal') === r.ledgerId && !tx.pending);
    const matched: typeof txns = [];
    for (const tx of candidates) {
      const patch = applyRules(tx, [r]);
      if (patch.appliedRuleIds.includes(r.id)) matched.push(tx);
    }
    return { matched, total: candidates.length };
  };

  const onBackfill = async (r: Rule) => {
    if (confirmBusyRef.current) return;
    confirmBusyRef.current = 'backfill';
    setConfirmBusy('backfill');
    try {
      const res = await ownSave(() => backfillRule(r.id));
      if (!res.ok) return;
      toast.success(r.name ? t('toasts.backfilling', { name: r.name }) : t('toasts.backfillingUnnamed'), {
        description: t('toasts.backfillingDescription'),
      });
      setConfirmBackfill(null);
      setOpenRule(null);
    } finally {
      confirmBusyRef.current = null;
      setConfirmBusy(null);
    }
  };

  const ledgerRules = rules.filter((r) => r.ledgerId === activeId);
  const matchCountByRule = new Map<string, number>();
  for (const tx of txns) {
    const ids = tx.appliedRuleIds;
    if (!ids?.length) continue;
    for (const id of ids) matchCountByRule.set(id, (matchCountByRule.get(id) ?? 0) + 1);
  }

  if (!hydrated) return <ListPage title={t('title')}><PageSkeleton rows={3} /></ListPage>;

  return (
    <ListPage
      title={t('title')}
      add={{ label: t('newRule'), onPress: openNewBuilder }}
      intro={t.rich('intro', {
        ledger: () => <span className="text-foreground font-medium">{active.name}</span>,
      })}
    >
      {ledgerRules.length === 0 ? (
        <EmptyState
          icon="sparkle"
          title={t('empty.title')}
          description={t('empty.description')}
          action={<Button onClick={openNewBuilder}><Plus size={14} />{t('newRule')}</Button>}
        />
      ) : (
        <ListCard>
          {ledgerRules.map((r) => {
            const name = r.name ?? t('row.unnamed');
            const matchCount = matchCountByRule.get(r.id) ?? 0;
            const facts = [matchCount > 0 && t('row.matched', { count: matchCount }), relativeDays(r.lastAppliedAt)].filter(Boolean);
            return (
              <ListLinkRow
                key={r.id}
                onPress={() => setOpenRule(r)}
                trailing={
                  <Switch checked={r.isActive} onCheckedChange={(isActive) => updateRule(r.id, { isActive })} aria-label={t('row.activeAria', { name })} />
                }
              >
                <span className={cn('block truncate text-[15px]', !(r.name && r.isActive) && 'text-muted-foreground')}>{name}</span>
                <span className="text-muted-foreground mt-0.5 line-clamp-2 text-[13px]">{describeCondition(r.condition, describeDict)}</span>
                <span className="text-muted-foreground line-clamp-2 text-[13px]">→ {describeActions(r.actions, describeDict)}</span>
                {facts.length > 0 && <span className="text-muted-foreground block text-[13px]">{facts.join(' · ')}</span>}
              </ListLinkRow>
            );
          })}
        </ListCard>
      )}

      <RuleDetailSheet
        rule={openRule}
        onClose={() => setOpenRule(null)}
        matchCountByRule={matchCountByRule}
        onEdit={openEditBuilder}
        onToggle={onToggle}
        onAskDelete={(r) => setConfirmDelete(r)}
        onAskBackfill={(r) => setConfirmBackfill(r)}
        relativeDays={relativeDays}
        describeDict={describeDict}
      />

      <RuleBuilderDialog rule={builderRule} open={builderOpen} onClose={closeBuilder} />

      <ConfirmDialog
        open={!!confirmBackfill}
        onOpenChange={(o) => !o && setConfirmBackfill(null)}
        title={t('backfillDialog.title')}
        description={t('backfillDialog.description')}
        confirmLabel={<><Check size={14} />{t('backfillDialog.confirm')}</>}
        busy={confirmBusy === 'backfill'}
        onConfirm={() => confirmBackfill && void onBackfill(confirmBackfill)}
      >
        {confirmBackfill && (() => {
          const { matched, total } = previewBackfill(confirmBackfill);
          const samples = matched.slice(0, 5);
          return (
            <div className="text-sm">
              <div className="mb-2">
                {t('backfillDialog.matchSummary', { matched: matched.length, total })}
              </div>
              {samples.length > 0 ? (
                <>
                  <ListCard>
                    {samples.map((tx) => <TransactionRow key={tx.id} tx={tx} readOnly amountIn="typed" />)}
                  </ListCard>
                  {matched.length > samples.length && (
                    <div className="text-muted-foreground mt-2 text-[13px]">
                      {t('backfillDialog.moreCount', { count: matched.length - samples.length })}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-muted-foreground">{t('backfillDialog.noMatches')}</div>
              )}
            </div>
          );
        })()}
      </ConfirmDialog>

      <ConfirmDialog
        open={!!confirmDelete}
        onOpenChange={(o) => !o && setConfirmDelete(null)}
        title={t('deleteDialog.title')}
        description={t('deleteDialog.description')}
        confirmLabel={t('deleteDialog.confirm')}
        destructive
        busy={confirmBusy === 'delete'}
        onConfirm={() => confirmDelete && void onDelete(confirmDelete)}
      />
    </ListPage>
  );
}

function RuleDetailSheet({
  rule,
  onClose,
  matchCountByRule,
  onEdit,
  onToggle,
  onAskDelete,
  onAskBackfill,
  relativeDays,
  describeDict,
}: {
  rule: Rule | null;
  onClose: () => void;
  matchCountByRule: Map<string, number>;
  onEdit: (r: Rule) => void;
  onToggle: (r: Rule) => void;
  onAskDelete: (r: Rule) => void;
  onAskBackfill: (r: Rule) => void;
  relativeDays: (iso: string | null) => string | null;
  describeDict: ReturnType<typeof useDescribeDict>;
}) {
  const t = useTranslations('rules.detail');
  return (
    <Dialog open={!!rule} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <DialogHeader className="border-border shrink-0 border-b px-5 py-4">
          <DialogTitle>
            {rule?.name ?? t('ruleFallback')}
          </DialogTitle>
          <DialogDescription className="sr-only">{t('description')}</DialogDescription>
        </DialogHeader>
        {rule && (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => onEdit(rule)}>
                <Edit size={13} />{t('edit')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onToggle(rule)}>
                {rule.isActive ? <X size={13} /> : <Check size={13} />}
                {rule.isActive ? t('disable') : t('enable')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onAskBackfill(rule)}>
                <Sync size={13} />{t('applyExisting')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onAskDelete(rule)} className="text-destructive">
                <Trash size={13} />{t('delete')}
              </Button>
            </div>
            <DetailRow label={t('status')}>
              <span className={cn('font-medium', rule.isActive ? 'text-success' : 'text-muted-foreground')}>
                {rule.isActive ? t('active') : t('disabledStatus')}
              </span>
            </DetailRow>
            <DetailRow label={t('priority')}>{rule.priority}</DetailRow>
            <DetailRow label={t('rerunsOnEdit')}>{rule.runOnEdit ? t('yes') : t('no')}</DetailRow>
            <DetailRow label={t('appliedTo')}>
              {t('appliedCount', { count: matchCountByRule.get(rule.id) ?? 0 })}
            </DetailRow>
            <div>
              <div className="text-muted-foreground mb-1.5 text-[13px] font-semibold">
                {t('condition')}
              </div>
              <pre className="bg-secondary rounded-md p-3 font-sans text-[13px] whitespace-pre-wrap">
                {describeCondition(rule.condition, describeDict)}
              </pre>
            </div>
            <div>
              <div className="text-muted-foreground mb-1.5 text-[13px] font-semibold">
                {t('actions')}
              </div>
              <ol className="space-y-1 text-[13px]">
                {rule.actions.length === 0 ? (
                  <li className="text-muted-foreground">{t('noActions')}</li>
                ) : (
                  rule.actions.map((a, i) => (
                    <li key={i} className="bg-secondary rounded px-2 py-1 text-[13px]">
                      {i + 1}. {describeAction(a, describeDict)}
                    </li>
                  ))
                )}
              </ol>
            </div>
            <DetailRow label={t('lastBackfilled')}>
              {relativeDays(rule.lastAppliedAt) ?? '—'}
            </DetailRow>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground text-[13px]">{label}</span>
      <span className="text-foreground text-[13px]">{children}</span>
    </div>
  );
}
