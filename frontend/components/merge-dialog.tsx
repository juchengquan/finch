'use client';

// A small, reusable merge dialog for the Categories, Tags and Merchants pages.
// The native apps merge from a detail/list screen: pick what to combine, pick
// the survivor, confirm. This is the same flow in one dialog, with the source
// list as checkboxes so several rows can be folded into one target at once.
//
// The parent mounts it only while open (so state resets per open) and owns the
// eligibility rules via `targetOptions` / `isSourceDisabled` — e.g. categories
// must share a kind and can't merge into their own descendant.

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { OptionSelect } from '@/components/ui/option-select';
import { CheckList, type CheckListItem } from '@/components/ui/check-list';
import { Button } from '@/components/ui/button';
import { ownSave } from '@/lib/store/hydrate';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export type MergeItem = CheckListItem;

interface MergeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: MergeItem[];
  initialSourceIds: string[];
  /** Allow ticking more than the initial source. */
  multi?: boolean;
  title: string;
  description?: string;
  sourceLabel: string;
  targetLabel: string;
  noTargetsHint: string;
  confirmLabel: string;
  /** Eligible survivors for the current source set (already filtered). */
  targetOptions: (sourceIds: string[]) => MergeItem[];
  /** Optional extra rule disabling a source row (categories: mixed kinds). */
  isSourceDisabled?: (id: string, selectedIds: string[]) => boolean;
  /** Runs the merge; resolves when the server has answered. The dialog stays open
   *  until the caller closes it (`onOpenChange(false)`), so a refusal keeps the choice. */
  onConfirm: (sourceIds: string[], targetId: string) => void | Promise<void>;
}

export function MergeDialog({
  open,
  onOpenChange,
  items,
  initialSourceIds,
  multi = false,
  title,
  description,
  sourceLabel,
  targetLabel,
  noTargetsHint,
  confirmLabel,
  targetOptions,
  isSourceDisabled,
  onConfirm,
}: MergeDialogProps) {
  const tCommon = useTranslations('common');
  const [sources, setSources] = useState<Set<string>>(() => new Set(initialSourceIds));
  const [targetId, setTargetId] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const submit = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await ownSave(() => onConfirm(sourceIds, effectiveTarget));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const sourceIds = [...sources];
  const options = targetOptions(sourceIds);
  // A target that stopped being eligible (source set changed) is ignored
  // rather than silently merged into.
  const effectiveTarget = options.some((o) => o.id === targetId) ? targetId : '';

  const toggle = (id: string) => {
    setSources((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} busy={busy}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="text-sm font-medium">{sourceLabel}</div>
            <CheckList
              label={sourceLabel}
              items={items}
              checked={sources}
              onToggle={toggle}
              isDisabled={(id) => !multi || (isSourceDisabled?.(id, sourceIds) ?? false)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="text-sm font-medium">{targetLabel}</div>
            {sourceIds.length === 0 || options.length === 0 ? (
              <div className="text-muted-foreground rounded-lg border border-dashed px-3 py-2 text-sm">
                {sourceIds.length === 0 ? tCommon('mergePickFirst') : noTargetsHint}
              </div>
            ) : (
              <OptionSelect className="w-full" value={effectiveTarget} onChange={setTargetId} options={options} placeholder={targetLabel} />
            )}
          </div>
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>{tCommon('cancel')}</Button>
          </DialogClose>
          <Button
            disabled={!sourceIds.length || !effectiveTarget || busy}
            onClick={() => void submit()}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
