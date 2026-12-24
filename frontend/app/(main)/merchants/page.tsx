'use client';

import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, Swap } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { ListPage } from '@/components/list-page';
import { TransactionCount } from '@/components/transaction-count';
import { useReturnToRow } from '@/components/use-return-to-row';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ListCard, ListLinkRow } from '@/components/ui/list-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RowActions } from '@/components/row-actions';
import { MerchantGlyph } from '@/components/merchant-glyph';
import { MergeDialog } from '@/components/merge-dialog';
import { filedCounts } from '@/lib/filed';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';
import { counterpartyTxCounts } from '@/shared/select';
import { useHydrated } from '@/components/use-hydrated';
import { PageSkeleton } from '@/components/ui/skeleton';


interface MerchantData {
  id: string;
  name: string;
  verified: boolean;
  /** Confirmed purchases in the active ledger: what the row opens. */
  txCount: number;
  /** And in the others, which share the merchant. */
  elsewhere: number;
}

function MerchantRow({ c, onEdit, onMerge, onDelete }: { c: MerchantData; onEdit: () => void; onMerge: () => void; onDelete: () => void }) {
  const verifyCounterparty = useFinanceStore((s) => s.verifyCounterparty);
  const t = useTranslations('merchants');

  return (
    <ListLinkRow
      href={`/merchants/${c.id}`}
      leading={<MerchantGlyph merchant={c} className="size-8 rounded-lg text-[11px]" />}
      title={c.name}
      subtitle={(!c.verified || c.elsewhere > 0) && (
        // Beside Verify a phone has little room: the line continues below.
        <span className="whitespace-normal">
          {!c.verified && <span className="text-warning">{t('unverifiedChip')}</span>}
          {!c.verified && c.elsewhere > 0 && ' · '}
          {c.elsewhere > 0 && t('elsewhere', { count: c.elsewhere })}
        </span>
      )}
      trailing={
        <>
          {!c.verified && (
            <Button
              size="sm"
              variant="outline"
              aria-label={t('verifyAria', { name: c.name })}
              onClick={() => {
                void verifyCounterparty(c.id).then((res) => {
                  if (res.ok) toast.success(t('verifiedToast', { name: c.name }));
                });
              }}
            >
              <Check size={12} />
              <span className="max-[379px]:hidden">{t('verifyButton')}</span>
            </Button>
          )}
          {/* After Verify, so the numbers line up. */}
          <span className="text-muted-foreground min-w-7 text-right text-[15px] tabular-nums"><TransactionCount count={c.txCount} /></span>
          <RowActions
            triggerLabel={t('actionsAria', { name: c.name })}
            className="text-muted-foreground -mr-2 size-9 rounded-full"
            onEdit={onEdit}
            onMerge={onMerge}
            mergeLabel={t('merge.action')}
            onDelete={onDelete}
            confirmTitle={t('deleteConfirm.title', { name: c.name })}
            confirmDescription={t('deleteConfirm.description')}
          />
        </>
      }
    />
  );
}

export default function MerchantsPage() {
  const t = useTranslations('merchants');
  if (!useHydrated()) return <ListPage title={t('title')}><PageSkeleton rows={6} /></ListPage>;
  return <MerchantsList />;
}

function MerchantsList() {
  const counterparties = useFinanceStore((s) => s.counterparties);
  const allTxns = useFinanceStore((s) => s.transactions);
  const createCounterparty = useFinanceStore((s) => s.createCounterparty);
  const updateCounterparty = useFinanceStore((s) => s.updateCounterparty);
  const deleteCounterparty = useFinanceStore((s) => s.deleteCounterparty);
  const mergeCounterparty = useFinanceStore((s) => s.mergeCounterparty);
  const mergeCounterparties = useFinanceStore((s) => s.mergeCounterparties);
  const [query, setQuery] = useState('');
  const t = useTranslations('merchants');
  const tCommon = useTranslations('common');
  const { activeId } = useLedger();
  useReturnToRow('/merchants');

  // Merchants are shared by every ledger: no per-ledger filter.
  const counts = useMemo(() => filedCounts('merchant', allTxns, activeId, counterparties), [allTxns, activeId, counterparties]);
  const allCounts = useMemo(() => counterpartyTxCounts(allTxns, counterparties), [allTxns, counterparties]);
  const rows: MerchantData[] = counterparties.map((c) => {
    const txCount = counts.get(c.id) ?? 0;
    return { id: c.id, name: c.name, verified: c.verified, txCount, elsewhere: (allCounts.get(c.id) ?? 0) - txCount };
  });

  const q = query.toLowerCase();
  const list = rows.filter((c) => !q || c.name.toLowerCase().includes(q));

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const submitCreate = async () => {
    if (creatingRef.current) return;
    const name = newName.trim();
    if (!name) return void toast.error(t('createDialog.createErrorEmpty'));
    creatingRef.current = true;
    setCreating(true);
    try {
      // Saved is said, cleared and closed only on the server's answer; a refusal keeps
      // the dialog and what was typed (the store or the update notice says why).
      const { synced } = ownSave(() => createCounterparty({ name }));
      const res = await synced;
      if (!res.ok) return;
      toast.success(t('createDialog.createdToast'), { description: name });
      setNewName('');
      setCreateOpen(false);
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const savingEditRef = useRef(false);
  const submitEdit = async () => {
    if (!editing || savingEditRef.current) return;
    const name = editing.name.trim();
    if (!name) return void toast.error(t('createDialog.createErrorEmpty'));
    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const res = await ownSave(() => updateCounterparty(editing.id, { name }));
      if (!res.ok) return;
      toast.success(t('editDialog.updatedToast'), { description: name });
      setEditing(null);
    } finally {
      savingEditRef.current = false;
      setSavingEdit(false);
    }
  };

  // Merge flow: a row's ⋯ opens a pairwise merge; the toolbar opens a
  // multi-source one (several duplicate merchants into one survivor).
  const [merging, setMerging] = useState<{ sourceIds: string[]; multi: boolean } | null>(null);
  const mergeItems = rows.map((c) => ({ id: c.id, label: c.name }));

  return (
    <ListPage
      title={t('title')}
      search={{ value: query, onChange: setQuery, label: t('searchAria'), placeholder: t('searchPlaceholder') }}
      add={{ label: t('newAria'), onPress: () => setCreateOpen(true) }}
      menu={<DropdownMenuItem onClick={() => setMerging({ sourceIds: [], multi: true })}><Swap size={14} />{t('merge.menu')}</DropdownMenuItem>}
    >
      {list.length > 0 ? (
        <ListCard>
          {list.map((c) => (
            <MerchantRow
              key={c.id}
              c={c}
              onEdit={() => setEditing({ id: c.id, name: c.name })}
              onMerge={() => setMerging({ sourceIds: [c.id], multi: false })}
              onDelete={() => void deleteCounterparty(c.id).then((res) => { if (res.ok) toast.success(t('deleteConfirm.deletedToast'), { description: c.name }); })}
            />
          ))}
        </ListCard>
      ) : (
        <div className="text-muted-foreground py-8 text-center text-sm">
          {rows.length === 0 ? t('empty') : t('noMatches')}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen} busy={creating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('createDialog.title')}</DialogTitle>
            <DialogDescription>{t('createDialog.description')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="new-merchant-name">{t('createDialog.name')}</Label>
              <Input id="new-merchant-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('createDialog.namePlaceholder')} autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); void submitCreate(); } }} />
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={creating}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={() => void submitCreate()} disabled={creating}>{t('createDialog.create')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} busy={savingEdit}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('editDialog.title')}</DialogTitle>
            <DialogDescription>{t('editDialog.description')}</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="flex flex-col gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="merchant-name">{t('createDialog.name')}</Label>
                <Input id="merchant-name" value={editing.name} onChange={(e) => setEditing((p) => (p ? { ...p, name: e.target.value } : p))} autoFocus />
              </Field>
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={savingEdit}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={() => void submitEdit()} disabled={savingEdit}>{tCommon('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {merging && (
        <MergeDialog
          open
          onOpenChange={(o) => !o && setMerging(null)}
          items={mergeItems}
          initialSourceIds={merging.sourceIds}
          multi={merging.multi}
          title={t('merge.title')}
          description={t('merge.description')}
          sourceLabel={t('merge.sources')}
          targetLabel={t('merge.target')}
          noTargetsHint={t('merge.noTargets')}
          confirmLabel={t('merge.confirm')}
          targetOptions={(sourceIds) =>
            mergeItems.filter((item) => !sourceIds.includes(item.id))
          }
          onConfirm={async (sourceIds, targetId) => {
            const res = await (sourceIds.length === 1 ? mergeCounterparty(sourceIds[0], targetId) : mergeCounterparties(sourceIds, targetId));
            if (!res.ok) return;
            toast.success(t('merge.success'));
            setMerging(null);
          }}
        />
      )}
    </ListPage>
  );
}
