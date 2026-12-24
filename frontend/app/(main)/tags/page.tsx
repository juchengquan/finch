'use client';

import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ColorSwatches } from '@/components/ui/color-swatches';
import { Download, Swap } from '@/components/icons';
import { ListPage } from '@/components/list-page';
import { TransactionCount } from '@/components/transaction-count';
import { useHydrated } from '@/components/use-hydrated';
import { useReturnToRow } from '@/components/use-return-to-row';
import { EmptyState } from '@/components/empty-state';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ListCard, ListLinkRow } from '@/components/ui/list-card';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label, labelClassName } from '@/components/ui/label';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RowActions } from '@/components/row-actions';
import { MergeDialog } from '@/components/merge-dialog';
import { CopyFromLedgerDialog } from '@/components/copy-from-ledger-dialog';
import { useLedger } from '@/components/ledger-provider';
import { filedCounts } from '@/lib/filed';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';
import { TAG_PALETTE, DEFAULT_TAG_HEX } from '@/lib/colors';

export default function TagsPage() {
  const t = useTranslations('tags');
  if (!useHydrated()) return <ListPage title={t('title')}><PageSkeleton rows={6} /></ListPage>;
  return <TagsList />;
}

function TagsList() {
  const { active, activeId, ledgers } = useLedger();
  const tags = useFinanceStore((s) => s.tags);
  const createTag = useFinanceStore((s) => s.createTag);
  const updateTag = useFinanceStore((s) => s.updateTag);
  const deleteTag = useFinanceStore((s) => s.deleteTag);
  const mergeTag = useFinanceStore((s) => s.mergeTag);
  const mergeTags = useFinanceStore((s) => s.mergeTags);
  const copyTags = useFinanceStore((s) => s.copyTags);
  const t = useTranslations('tags');
  const tCommon = useTranslations('common');
  const tCopy = useTranslations('copy');

  const transactions = useFinanceStore((s) => s.transactions);
  useReturnToRow('/tags');

  const list = tags.filter((tg) => tg.ledgerId === activeId);
  const counts = useMemo(() => filedCounts('tag', transactions, activeId), [transactions, activeId]);

  const [query, setQuery] = useState('');
  const q = query.toLowerCase();
  const filteredList = q ? list.filter((tg) => tg.name.toLowerCase().includes(q)) : list;

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState(DEFAULT_TAG_HEX);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const submitCreate = async () => {
    if (creatingRef.current) return;
    const n = name.trim();
    if (!n) return void toast.error(t('createDialog.createErrorEmpty'));
    creatingRef.current = true;
    setCreating(true);
    try {
      // Saved is said, cleared and closed only on the server's answer; a refusal keeps
      // the dialog and what was typed (the store or the update notice says why).
      const { synced } = ownSave(() => createTag({ name: n, color, ledgerId: activeId }));
      const res = await synced;
      if (!res.ok) return;
      toast.success(t('createDialog.createdToast'), { description: n });
      setName('');
      setColor(DEFAULT_TAG_HEX);
      setCreateOpen(false);
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const [editing, setEditing] = useState<{ id: string; name: string; color: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const savingEditRef = useRef(false);
  const submitEdit = async () => {
    if (!editing || savingEditRef.current) return;
    const n = editing.name.trim();
    if (!n) return void toast.error(t('createDialog.createErrorEmpty'));
    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const res = await ownSave(() => updateTag(editing.id, { name: n, color: editing.color }));
      if (!res.ok) return;
      toast.success(t('editDialog.updatedToast'), { description: n });
      setEditing(null);
    } finally {
      savingEditRef.current = false;
      setSavingEdit(false);
    }
  };

  // Merge flow: a row's ⋯ opens a pairwise merge; the toolbar opens a
  // multi-source one (several duplicate tags into one survivor).
  const [merging, setMerging] = useState<{ sourceIds: string[]; multi: boolean } | null>(null);
  const mergeItems = list.map((tg) => ({ id: tg.id, label: tg.name }));

  const [copyOpen, setCopyOpen] = useState(false);
  const copyItems = tags.map((tg) => ({ id: tg.id, ledgerId: tg.ledgerId, label: tg.name }));

  return (
    <ListPage
      title={t('title')}
      search={{ value: query, onChange: setQuery, label: t('searchAria'), placeholder: t('searchPlaceholder') }}
      add={{ label: t('newAria'), onPress: () => setCreateOpen(true) }}
      menu={
        <>
          <DropdownMenuItem onClick={() => setMerging({ sourceIds: [], multi: true })}><Swap size={14} />{t('merge.menu')}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => setCopyOpen(true)}><Download size={14} />{tCopy('actionTags')}</DropdownMenuItem>
        </>
      }
    >
      {list.length === 0 ? (
        <EmptyState icon="tag" title={t('emptyHint')} />
      ) : filteredList.length === 0 ? (
        <div className="text-muted-foreground py-8 text-center text-sm">{t('noMatches')}</div>
      ) : (
        <ListCard>
          {filteredList.map((tg) => (
            <ListLinkRow
              key={tg.id}
              href={`/tags/${tg.id}`}
              leading={
                <span aria-hidden className="flex w-6 shrink-0 justify-center">
                  <span className="size-3 rounded-full" style={{ background: tg.color ?? DEFAULT_TAG_HEX }} />
                </span>
              }
              title={tg.name}
              figure={<TransactionCount count={counts.get(tg.id) ?? 0} />}
              trailing={
                <RowActions
                  triggerLabel={t('actionsAria', { name: tg.name })}
                  className="text-muted-foreground -mr-2 size-9 rounded-full"
                  onEdit={() => setEditing({ id: tg.id, name: tg.name, color: tg.color ?? DEFAULT_TAG_HEX })}
                  onMerge={() => setMerging({ sourceIds: [tg.id], multi: false })}
                  mergeLabel={t('merge.action')}
                  onDelete={() => void deleteTag(tg.id).then((res) => { if (res.ok) toast.success(t('deleteConfirm.deletedToast'), { description: tg.name }); })}
                  confirmTitle={t('deleteConfirm.title', { name: tg.name })}
                  confirmDescription={t('deleteConfirm.description')}
                />
              }
            />
          ))}
        </ListCard>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen} busy={creating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('createDialog.title')}</DialogTitle>
            <DialogDescription>{t('createDialog.description', { ledger: active.name })}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="new-tag-name">{t('createDialog.name')}</Label>
              <Input id="new-tag-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('createDialog.namePlaceholder')} autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); void submitCreate(); } }} />
            </Field>
            <div className="flex flex-col gap-1.5">
              <label data-slot="label" className={labelClassName}>{t('createDialog.color')}</label>
              <ColorSwatches palette={TAG_PALETTE} value={color} onChange={setColor} />
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={creating}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={() => void submitCreate()} disabled={creating}>{tCommon('create')}</Button>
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
                <Label htmlFor="tag-name">{t('createDialog.name')}</Label>
                <Input id="tag-name" value={editing.name} onChange={(e) => setEditing((p) => (p ? { ...p, name: e.target.value } : p))} autoFocus />
              </Field>
              <div className="flex flex-col gap-1.5">
                <label data-slot="label" className={labelClassName}>{t('createDialog.color')}</label>
                <ColorSwatches palette={TAG_PALETTE} value={editing.color} onChange={(v) => setEditing((p) => (p ? { ...p, color: v } : p))} />
              </div>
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

      {copyOpen && (
        <CopyFromLedgerDialog
          open
          onOpenChange={(o) => !o && setCopyOpen(false)}
          kind="tag"
          activeLedgerId={activeId}
          activeLedgerName={active.name}
          ledgers={ledgers.map((l) => ({ id: l.id, name: l.name }))}
          items={copyItems}
          onConfirm={(fromLedgerId, ids) => copyTags({ fromLedgerId, toLedgerId: activeId, ids })}
        />
      )}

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
            const res = await (sourceIds.length === 1 ? mergeTag(sourceIds[0], targetId) : mergeTags(sourceIds, targetId));
            if (!res.ok) return;
            toast.success(t('merge.success'));
            setMerging(null);
          }}
        />
      )}
    </ListPage>
  );
}
