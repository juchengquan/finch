'use client';

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Chev, ChevD, Download, Swap } from '@/components/icons';
import { OptionSelect } from '@/components/ui/option-select';
import { ColorSwatches } from '@/components/ui/color-swatches';
import { ListPage } from '@/components/list-page';
import { ListCard, ListLinkRow } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { PillGroup } from '@/components/ui/pill-group';
import { ToggleChip } from '@/components/ui/toggle-chip';
import { PageSkeleton } from '@/components/ui/skeleton';
import { CategoryGlyph } from '@/components/category-glyph';
import { CategoryIconPicker } from '@/components/category-icon-picker';
import { TransactionCount } from '@/components/transaction-count';
import { useHydrated } from '@/components/use-hydrated';
import { openedRowId, useReturnToRow } from '@/components/use-return-to-row';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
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
import { useLedger } from '@/components/ledger-provider';
import { RowActions } from '@/components/row-actions';
import { MergeDialog } from '@/components/merge-dialog';
import { CopyFromLedgerDialog } from '@/components/copy-from-ledger-dialog';
import { filedCounts } from '@/lib/filed';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';
import { effectiveCategory } from '@/lib/category-style';
import { CATEGORY_PALETTE } from '@/lib/colors';
import { categoryPath, MAX_CATEGORY_DEPTH } from '@/shared/categories';
import type { CategoryPatch, CategoryRow } from '@/shared/types/categories';
import { cn } from '@/lib/utils';
import { categoryDropMoves, type DropPosition, type ReorderRow } from '@/lib/category-reorder';

const TYPES = ['expense', 'income'] as const;
type Kind = (typeof TYPES)[number];
/** Which side of the spending/income switch a category is on. */
const kindOfCategory = (c: { type: string }): Kind => (c.type === 'income' ? 'income' : 'expense');

type CatDraft = {
  id: string | null; // null = create
  name: string;
  type: string;
  /** null = none of its own: the parent's is shown, or the default one at the top level. */
  icon: string | null;
  color: string | null;
  /** null = top-level; otherwise the id of the parent category. */
  parentId: string | null;
};

const EMPTY_DRAFT: CatDraft = {
  id: null,
  name: '',
  type: 'expense',
  icon: null,
  color: null,
  parentId: null,
};

const draftOf = (c: CategoryRow): CatDraft => ({
  id: c.id, name: c.name, type: c.type, icon: c.icon || null, color: c.color || null, parentId: c.parentId,
});

/** One row of the category forest and everything nested under it. */
type ForestNode = { node: CategoryRow; children: ForestNode[] };

/** Row indent by level: level 5 still leaves a phone-width name column. */
const indentFor = (depth: number) => (depth - 1) * 20;

/** The parent of a category that is on the other side of the switch from it. The page
 *  then lists the category at the top level, and can't show where it is. */
function unseenParent(c: CategoryRow | undefined, byId: Map<string, CategoryRow>): CategoryRow | undefined {
  const parent = c?.parentId == null ? undefined : byId.get(c.parentId);
  return parent && kindOfCategory(parent) !== kindOfCategory(c!) ? parent : undefined;
}

/** The categories a category is inside of. */
function ancestorsOf(id: string, categories: readonly CategoryRow[]): string[] {
  const out: string[] = [];
  for (let c = categories.find((x) => x.id === id); c?.parentId && !out.includes(c.parentId);) {
    out.push(c.parentId);
    c = categories.find((x) => x.id === c!.parentId);
  }
  return out;
}

export default function CategoriesPage() {
  const t = useTranslations('categories');
  // The list starts at the category last opened, which it can only find once loaded.
  if (!useHydrated()) return <ListPage title={t('title')}><PageSkeleton rows={6} /></ListPage>;
  return <Categories />;
}

function Categories() {
  const { active, activeId, ledgers } = useLedger();
  useReturnToRow('/categories');
  const t = useTranslations('categories');
  const tCommon = useTranslations('common');
  const tCopy = useTranslations('copy');
  const categories = useFinanceStore((s) => s.categories);
  const createCategory = useFinanceStore((s) => s.createCategory);
  const updateCategory = useFinanceStore((s) => s.updateCategory);
  const deleteCategory = useFinanceStore((s) => s.deleteCategory);
  const mergeCategory = useFinanceStore((s) => s.mergeCategory);
  const mergeCategories = useFinanceStore((s) => s.mergeCategories);
  const setCategoryOrder = useFinanceStore((s) => s.setCategoryOrder);
  const copyCategories = useFinanceStore((s) => s.copyCategories);

  // sort_order is the display order (the server lists it that way). Sorting here
  // too keeps the drag math correct if a slice arrives out of order.
  const list = useMemo(
    () =>
      categories
        .filter((c) => c.ledgerId === activeId)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)),
    [categories, activeId],
  );
  const byId = useMemo(() => new Map(list.map((c) => [c.id, c])), [list]);
  const transactions = useFinanceStore((s) => s.transactions);
  const counts = useMemo(() => filedCounts('category', transactions, activeId), [transactions, activeId]);
  // Category forests, one per kind, arbitrarily deep (up to MAX_CATEGORY_DEPTH).
  // Orphan rows (parent missing, or of the other kind) are promoted to top-level so
  // every category is in one.
  const forests = useMemo(() => Object.fromEntries(TYPES.map((kind) => {
    const childrenOf = new Map<string, CategoryRow[]>();
    const ofKind = list.filter((c) => kindOfCategory(c) === kind);
    const isChild = (c: CategoryRow) => c.parentId != null && byId.has(c.parentId) && !unseenParent(c, byId);
    for (const c of ofKind) {
      if (c.parentId && isChild(c)) {
        const arr = childrenOf.get(c.parentId);
        if (arr) arr.push(c);
        else childrenOf.set(c.parentId, [c]);
      }
    }
    const build = (c: CategoryRow, ancestors: Set<string>): ForestNode => {
      // Cycle safety: the schema forbids loops, but never recurse forever.
      if (ancestors.has(c.id)) return { node: c, children: [] };
      const next = new Set(ancestors).add(c.id);
      return { node: c, children: (childrenOf.get(c.id) ?? []).map((k) => build(k, next)) };
    };
    return [kind, ofKind.filter((c) => !isChild(c)).map((c) => build(c, new Set()))];
  })) as Record<Kind, ForestNode[]>, [list, byId]);
  // Depth of a category id in the current ledger (top-level = 1).
  const depthOfId = (id: string): number => {
    let cur: string | null = id;
    let d = 0;
    for (let hop = 0; cur != null && hop < 10; hop++) {
      const n = byId.get(cur);
      if (!n) break;
      d++;
      cur = n.parentId;
    }
    return d;
  };
  // Subtree depth of a node (leaf = 1, one more per level of descendants).
  const subtreeDepthOfId = (id: string): number => {
    let frontier = [id];
    let d = 1;
    for (let hop = 0; hop < 10; hop++) {
      const next = list.filter((c) => c.parentId != null && frontier.includes(c.parentId)).map((c) => c.id);
      if (!next.length) break;
      d++;
      frontier = next;
    }
    return d;
  };
  // True when candidate sits anywhere in root's subtree (including root itself).
  const isInSubtreeOf = (candidateId: string, rootId: string): boolean => {
    let cur: string | null = candidateId;
    for (let hop = 0; cur != null && hop < 10; hop++) {
      if (cur === rootId) return true;
      cur = byId.get(cur)?.parentId ?? null;
    }
    return false;
  };

  // Drag reorder: one drop becomes one setCategoryOrder batch (the drop math
  // lives in lib/category-reorder.ts, a port of the native CategoryReorder).
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; position: DropPosition } | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const reorderRows: ReorderRow[] = useMemo(
    () => list.map((c) => ({ id: c.id, parentId: c.parentId, sortOrder: c.sortOrder ?? 0 })),
    [list],
  );
  const dropPositionAt = (e: React.DragEvent<HTMLElement>): DropPosition => {
    const rect = e.currentTarget.getBoundingClientRect();
    const y = rect.height ? (e.clientY - rect.top) / rect.height : 0.5;
    return y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'into';
  };
  // Pre-check what the server would refuse, so an impossible drop is a quiet
  // no-op (with a reason) instead of a failed batch: the moved row can't land
  // inside itself, and the moved subtree must still fit under the destination.
  const canDrop = (sourceId: string, position: DropPosition, targetId: string): boolean => {
    if (sourceId === targetId) return false;
    const target = byId.get(targetId);
    const destParent = position === 'into' ? targetId : (target?.parentId ?? null);
    if (destParent != null && isInSubtreeOf(destParent, sourceId)) return false;
    const destDepth = destParent == null ? 0 : depthOfId(destParent);
    return destDepth + subtreeDepthOfId(sourceId) <= MAX_CATEGORY_DEPTH;
  };
  // The row that makes a drop do something the page doesn't show, if there is one:
  // beside a row with an unseen parent is inside that parent, and moving such a row
  // takes it out of there.
  const unseenIn = (sourceId: string, position: DropPosition, targetId: string): CategoryRow | undefined =>
    [sourceId, ...(position === 'into' ? [] : [targetId])].map((id) => byId.get(id)).find((c) => unseenParent(c, byId));
  const dragProps = (id: string) => ({
    draggable: !q,
    onDragStart: (e: React.DragEvent<HTMLElement>) => {
      setDragging(id);
      // The row is a link: without this its address would travel along.
      e.dataTransfer.clearData();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
    },
    onDragEnd: () => {
      setDragging(null);
      setDropAt(null);
    },
    onDragOver: (e: React.DragEvent<HTMLElement>) => {
      if (!dragging || dragging === id) return;
      e.preventDefault();
      const position = dropPositionAt(e);
      setDropAt((prev) => (prev?.id === id && prev.position === position ? prev : { id, position }));
    },
    onDragLeave: (e: React.DragEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node)) return;
      setDropAt((prev) => (prev?.id === id ? null : prev));
    },
    onDrop: (e: React.DragEvent<HTMLElement>) => {
      e.preventDefault();
      if (dragging) {
        const position = dropPositionAt(e);
        const unseen = dragging === id ? undefined : unseenIn(dragging, position, id);
        if (unseen) {
          const parent = unseenParent(unseen, byId)!;
          toast.error(t('dragUnseenParent', { name: unseen.name, parent: parent.name, kind: t(`kinds.${kindOfCategory(parent)}`) }));
        } else if (canDrop(dragging, position, id)) {
          const moves = categoryDropMoves(dragging, position, id, reorderRows);
          if (moves.length) setCategoryOrder(moves);
        } else if (dragging !== id) {
          toast.error(t('dragInvalid'));
        }
      }
      setDragging(null);
      setDropAt(null);
    },
  });
  const dropClass = (id: string) =>
    dropAt?.id !== id
      ? ''
      : dropAt.position === 'before'
        ? 'border-t-2 border-foreground'
        : dropAt.position === 'after'
          ? 'border-b-2 border-foreground'
          : 'bg-secondary/60 ring-2 ring-foreground/40 ring-inset';
  // Copy dialog items: every ledger's categories (the dialog filters by source),
  // with the full path as the hint.
  const allById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const copyItems = useMemo(
    () =>
      categories.map((c) => ({
        id: c.id,
        ledgerId: c.ledgerId,
        label: c.name,
        hint: categoryPath(c, allById),
      })),
    [categories, allById],
  );

  // Merge flow: a row's ⋯ opens it with that one source; the toolbar opens it
  // empty and multi, so several duplicates can be folded into one survivor.
  const [merging, setMerging] = useState<{ sourceIds: string[]; multi: boolean } | null>(null);
  const mergeItems = list.map((c) => ({ id: c.id, label: c.name, hint: categoryPath(c, byId) }));

  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  // Filter the forest. A query keeps a node whose own name matches (with its
  // subtree), or narrows it down to just the matching descendants otherwise.
  const filteredForests = useMemo(() => {
    if (!q) return forests;
    const filter = (n: ForestNode): ForestNode | null => {
      if (n.node.name.toLowerCase().includes(q)) return n;
      const children = n.children
        .map(filter)
        .filter((c): c is ForestNode => c != null);
      return children.length ? { node: n.node, children } : null;
    };
    const matching = (forest: ForestNode[]) => forest.map(filter).filter((n): n is ForestNode => n != null);
    return { expense: matching(forests.expense), income: matching(forests.income) };
  }, [forests, q]);

  // Coming back from a category's page: its side of the switch, with everything it is
  // inside of unfolded.
  const [openedId] = useState(() => openedRowId('/categories'));
  const [kind, setKind] = useState<Kind>(() => {
    const opened = categories.find((c) => c.id === openedId);
    return opened ? kindOfCategory(opened) : 'expense';
  });
  // Main categories are collapsed by default; their ids are added when the
  // chevron is clicked, revealing the subcategory rows beneath.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(openedId ? ancestorsOf(openedId, categories) : []));
  const toggleExpanded = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const [draft, setDraft] = useState<CatDraft>(EMPTY_DRAFT);
  // The edited category as it was when the dialog opened: only what differs is saved.
  const [opened, setOpened] = useState<CatDraft>(EMPTY_DRAFT);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const openCreateTop = () => {
    setDraft({ ...EMPTY_DRAFT, type: kind });
    setDialogOpen(true);
  };
  // New child at any level — pre-fills the parent + inherits its type so the
  // user only has to type a name. Icon and colour stay the parent's.
  const openCreateUnder = (parent: CategoryRow) => {
    setDraft({ ...EMPTY_DRAFT, parentId: parent.id, type: parent.type });
    setDialogOpen(true);
  };

  const openEdit = (c: CategoryRow) => {
    setDraft(draftOf(c));
    setOpened(draftOf(c));
    setDialogOpen(true);
  };

  const submit = async () => {
    if (savingRef.current) return;
    const n = draft.name.trim();
    if (!n) return void toast.error(t('dialog.nameRequired'));
    // Saved is said and the dialog closed only on the server's answer; a refusal keeps
    // the dialog and what was typed (the store or the update notice says why).
    savingRef.current = true;
    setSaving(true);
    try {
      if (draft.id) {
        const patch: CategoryPatch = {};
        if (n !== opened.name) patch.name = n;
        if (draft.type !== opened.type) patch.type = draft.type;
        if (draft.icon !== opened.icon) patch.icon = draft.icon;
        if (draft.color !== opened.color) patch.color = draft.color;
        if (draft.parentId !== opened.parentId) patch.parentId = draft.parentId;
        if (Object.keys(patch).length > 0) {
          const res = await ownSave(() => updateCategory(draft.id!, patch));
          if (!res.ok) return;
          toast.success(t('dialog.updatedToast'), { description: n });
        }
      } else {
        const { synced } = ownSave(() => createCategory({
          name: n,
          type: draft.type,
          icon: draft.icon ?? undefined,
          color: draft.color ?? undefined,
          parentId: draft.parentId,
          ledgerId: activeId,
        }));
        const res = await synced;
        if (!res.ok) return;
        toast.success(t('dialog.createdToast'), { description: n });
        // Where it is now, inside a parent or not.
        if (draft.parentId) setExpanded((prev) => new Set([...prev, draft.parentId!, ...ancestorsOf(draft.parentId!, categories)]));
      }
      setKind(kindOfCategory(draft));
      setDialogOpen(false);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // The picker accepts any category whose depth + the editing subtree's depth
  // stays within MAX_CATEGORY_DEPTH, AND that doesn't sit inside the editing
  // subtree (cycle defence). For a new category (no id) the subtree depth is 1.
  const editingSubtreeDepth = draft.id ? subtreeDepthOfId(draft.id) : 1;
  const reparentChoices = list
    .filter((p) => {
      if (draft.id && (p.id === draft.id || isInSubtreeOf(p.id, draft.id))) return false;
      const pd = depthOfId(p.id);
      return pd + editingSubtreeDepth <= MAX_CATEGORY_DEPTH;
    })
    .map((c) => ({ id: c.id, label: categoryPath(c, byId) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const isCreate = draft.id == null;
  // What it looks like without an icon or a colour of its own.
  const inherited = effectiveCategory<Pick<CategoryRow, 'id' | 'parentId' | 'icon' | 'color'>>(
    { id: draft.id ?? '', parentId: draft.parentId, icon: null, color: null }, byId,
  );
  const noneLabel = draft.parentId ? t('dialog.sameAsParent') : t('dialog.noOwn');

  const dialog = (
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen} busy={saving}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isCreate ? t('dialog.newTitle') : t('dialog.editTitle')}</DialogTitle>
          <DialogDescription>
            {isCreate
              ? draft.parentId
                ? t('dialog.newUnderDescription', { parent: list.find((c) => c.id === draft.parentId)?.name ?? '—', ledger: active.name })
                : t('dialog.newTopDescription', { ledger: active.name })
              : t('dialog.editDescription')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="category-name">{t('dialog.name')}</Label>
            <Input
              id="category-name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder={t('dialog.namePlaceholder')}
              autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); void submit(); } }}
            />
          </Field>
          {/* Parent picker. The reparentChoices list excludes any candidate
              that would push the editing subtree past MAX_CATEGORY_DEPTH, plus
              the editing subtree itself (cycle defence). Labels render as the
              full `Parent › Child › Leaf` path so they stay unambiguous. */}
          <Field className="flex flex-col gap-1.5">
            <Label>{t('dialog.parent')}</Label>
            <OptionSelect
              className="w-full"
              value={draft.parentId ?? '__top__'}
              onChange={(v) => setDraft({ ...draft, parentId: v === '__top__' ? null : v })}
              options={[{ id: '__top__', label: t('dialog.topLevel') }, ...reparentChoices]}
            />
          </Field>
          <Field className="flex flex-col gap-1.5">
            <Label>{t('dialog.type')}</Label>
            <OptionSelect
              className="w-full"
              value={draft.type}
              onChange={(type) => setDraft({ ...draft, type })}
              options={TYPES.map((id) => ({ id, label: t(`types.${id}`) }))}
            />
          </Field>
          <div className="flex flex-col gap-1.5">
            <label data-slot="label" className={labelClassName}>{t('dialog.icon')}</label>
            <CategoryIconPicker
              value={draft.icon}
              onChange={(icon) => setDraft({ ...draft, icon })}
              color={draft.color ?? inherited.color}
              inherited={inherited}
              noneLabel={noneLabel}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label data-slot="label" className={labelClassName}>{t('dialog.color')}</label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <ColorSwatches palette={CATEGORY_PALETTE} value={draft.color ?? ''} onChange={(color) => setDraft({ ...draft, color })} />
              <ToggleChip size="sm" pressed={draft.color === null} onPressedChange={() => setDraft({ ...draft, color: null })}>
                <span aria-hidden className="border-background size-3 shrink-0 rounded-full border" style={{ background: inherited.color }} />
                {noneLabel}
              </ToggleChip>
            </div>
          </div>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={saving}>{tCommon('cancel')}</Button>
          </DialogClose>
          <Button onClick={() => void submit()} disabled={saving}>{isCreate ? tCommon('create') : tCommon('save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  // One row per category, styled and indented by its level, with its expanded
  // descendants rendered under it. Levels past 2 share the compact leaf style;
  // only the indent keeps growing, so levels 4 and 5 stay readable.
  const renderNode = (n: ForestNode, depth: number): ReactNode[] => {
    const c = n.node;
    const hasChildren = n.children.length > 0;
    // While searching, a node with any matching descendant is forced open so
    // the matches are visible even when the node's own name matched too (an
    // expanded-state toggle could otherwise hide a matching grandchild).
    const hasMatchingDescendant = (node: ForestNode): boolean =>
      node.children.some((ch) => ch.node.name.toLowerCase().includes(q) || hasMatchingDescendant(ch));
    const forcedOpen = !!q && hasMatchingDescendant(n);
    const open = expanded.has(c.id) || forcedOpen;
    const canHaveMore = depth < MAX_CATEGORY_DEPTH;
    const style = effectiveCategory(c, byId);
    const isTop = depth === 1;
    const isSecond = depth === 2;
    const isDeep = depth >= 4;
    const deleteToast = isTop
      ? t('delete.categoryToast')
      : isSecond
        ? t('delete.subcategoryToast')
        : isDeep
          ? t('delete.nestedToast')
          : t('delete.subSubcategoryToast');
    const deleteDescription = hasChildren
      ? isTop
        ? t('delete.promotedSub', { name: c.name, count: n.children.length })
        : isDeep
          ? t('delete.promotedNested', { name: c.name, count: n.children.length })
          : t('delete.promotedSubSub', { name: c.name, count: n.children.length })
      : c.name;
    const confirmDescription = hasChildren
      ? isTop
        ? t('delete.parentWithChildrenDescription', { count: n.children.length })
        : isDeep
          ? t('delete.nestedWithChildrenDescription', { count: n.children.length })
          : t('delete.childWithGrandDescription', { count: n.children.length })
      : isTop
        ? t('delete.parentEmptyDescription')
        : isSecond
          ? t('delete.childEmptyDescription')
          : isDeep
            ? t('delete.nestedDescription')
            : t('delete.grandDescription');
    const row = (
      <div
        key={c.id}
        className={cn('flex', !q && 'cursor-grab', dropClass(c.id))}
        {...dragProps(c.id)}
      >
        <ListLinkRow
          href={`/categories/${c.id}`}
          className="min-w-0 flex-1"
          leading={
            <span style={{ marginLeft: indentFor(depth) }}>
              <CategoryGlyph icon={style.icon} color={style.color} />
            </span>
          }
          title={c.name}
          figure={<TransactionCount count={counts.get(c.id) ?? 0} />}
          trailing={
            <>
              {hasChildren ? (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => toggleExpanded(c.id)}
                  className="text-muted-foreground rounded-full"
                  aria-label={open ? t('collapse', { name: c.name }) : t('expand', { name: c.name })}
                  aria-expanded={open}
                >
                  {open ? <ChevD size={16} /> : <Chev size={16} />}
                </Button>
              ) : <span aria-hidden className="w-9" />}
              <RowActions
                triggerLabel={t('actionsAria', { name: c.name })}
                className="text-muted-foreground -mr-2 size-9 rounded-full"
                onEdit={() => openEdit(c)}
                onAdd={canHaveMore ? () => openCreateUnder(c) : undefined}
                addLabel={t('newSub')}
                onMerge={() => setMerging({ sourceIds: [c.id], multi: false })}
                mergeLabel={t('merge.action')}
                onDelete={() => void deleteCategory(c.id).then((res) => {
                  if (res.ok) toast.success(deleteToast, { description: deleteDescription });
                })}
                confirmTitle={t('delete.confirmTitle', { name: c.name })}
                confirmDescription={confirmDescription}
              />
            </>
          }
        />
      </div>
    );
    if (!hasChildren || !open) return [row];
    return [row, ...n.children.flatMap((child) => renderNode(child, depth + 1))];
  };

  // A search looks on both sides of the switch, which steps aside meanwhile.
  const shown = (q ? TYPES : [kind]).filter((k) => filteredForests[k].length > 0);

  return (
    <ListPage
      title={t('title')}
      search={{ value: query, onChange: setQuery, label: t('searchAria'), placeholder: t('searchPlaceholder') }}
      add={{ label: t('newAria'), onPress: openCreateTop }}
      menu={
        <>
          <DropdownMenuItem onClick={() => setMerging({ sourceIds: [], multi: true })}><Swap size={14} />{t('merge.menu')}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => setCopyOpen(true)}><Download size={14} />{tCopy('actionCategories')}</DropdownMenuItem>
        </>
      }
    >
      {!q && (
        <PillGroup
          aria-label={t('kindAria')}
          items={TYPES.map((k) => ({ id: k, label: t(`kinds.${k}`) }))}
          value={kind}
          onChange={setKind}
          stretch
          className="mb-4 flex p-1 md:w-80"
          itemClassName="h-8 px-4 text-[13px] font-medium"
        />
      )}

      {shown.length === 0 ? (
        q ? (
          <div className="text-muted-foreground py-8 text-center text-sm">{t('noMatches')}</div>
        ) : (
          <EmptyState icon="tag" title={t(`empty.${kind}`)} description={t('empty.description')} />
        )
      ) : (
        <div className="flex flex-col gap-5">
          {shown.map((k) => (
            <section key={k}>
              {q && <SectionHeader title={t(`kinds.${k}`)} />}
              <ListCard>{filteredForests[k].flatMap((root) => renderNode(root, 1))}</ListCard>
            </section>
          ))}
        </div>
      )}

      {list.length > 1 && !q && (
        <p className="text-muted-foreground mt-2 hidden px-4 text-[13px] md:block">{t('dragHint')}</p>
      )}

      {dialog}

      {copyOpen && (
        <CopyFromLedgerDialog
          open
          onOpenChange={(o) => !o && setCopyOpen(false)}
          kind="category"
          activeLedgerId={activeId}
          activeLedgerName={active.name}
          ledgers={ledgers.map((l) => ({ id: l.id, name: l.name }))}
          items={copyItems}
          onConfirm={(fromLedgerId, ids) =>
            copyCategories({ fromLedgerId, toLedgerId: activeId, ids })
          }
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
          isSourceDisabled={(id, selectedIds) => {
            const kind = selectedIds.length ? byId.get(selectedIds[0])?.type : undefined;
            return kind != null && byId.get(id)?.type !== kind;
          }}
          targetOptions={(sourceIds) => {
            const rows = sourceIds.map((id) => byId.get(id)).filter((c): c is CategoryRow => !!c);
            const kind = rows[0]?.type;
            if (!kind || rows.some((c) => c.type !== kind)) return [];
            const excluded = new Set(sourceIds);
            // A category can't be merged into its own descendant.
            for (const c of list) if (sourceIds.some((s) => isInSubtreeOf(c.id, s))) excluded.add(c.id);
            return list
              .filter((c) => !excluded.has(c.id) && c.type === kind)
              .map((c) => ({ id: c.id, label: c.name, hint: categoryPath(c, byId) }));
          }}
          onConfirm={async (sourceIds, targetId) => {
            const res = await (sourceIds.length === 1 ? mergeCategory(sourceIds[0], targetId) : mergeCategories(sourceIds, targetId));
            if (!res.ok) return;
            toast.success(t('merge.success'));
            setMerging(null);
          }}
        />
      )}
    </ListPage>
  );
}
