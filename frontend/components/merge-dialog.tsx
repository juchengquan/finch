'use client';

// A small, reusable merge dialog for the Categories, Tags and Merchants pages.
// The native apps merge from a detail/list screen: pick what to combine, pick
// the survivor, confirm. This is the same flow in one dialog, with the source
// list as checkboxes so several rows can be folded into one target at once.
//
// The parent mounts it only while open (so state resets per open) and owns the
// eligibility rules via `targetOptions` / `isSourceDisabled` — e.g. categories
// must share a kind and can't merge into their own descendant.

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export interface MergeItem {
  id: string;
  label: string;
  /** Secondary line under the label (e.g. a category path). */
  hint?: string;
}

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
  onConfirm: (sourceIds: string[], targetId: string) => void;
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="text-sm font-medium">{sourceLabel}</div>
            <div className="border-border max-h-52 overflow-y-auto rounded-lg border">
              {items.map((item) => {
                const checked = sources.has(item.id);
                const disabled = !multi
                  || (isSourceDisabled?.(item.id, sourceIds) ?? false);
                return (
                  <label
                    key={item.id}
                    className={`flex items-center gap-2.5 px-3 py-2 text-sm ${
                      disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-secondary/50 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="accent-foreground size-3.5"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggle(item.id)}
                    />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.hint && (
                      <span className="text-muted-foreground truncate font-mono text-[10px]">{item.hint}</span>
                    )}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="text-sm font-medium">{targetLabel}</div>
            {options.length === 0 ? (
              <div className="text-muted-foreground rounded-lg border border-dashed px-3 py-2 text-sm">
                {noTargetsHint}
              </div>
            ) : (
              <Select
                value={effectiveTarget}
                onValueChange={setTargetId}
                items={Object.fromEntries(options.map((o) => [o.id, o.label]))}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={targetLabel} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{tCommon('cancel')}</Button>
          </DialogClose>
          <Button
            disabled={!sourceIds.length || !effectiveTarget}
            onClick={() => onConfirm(sourceIds, effectiveTarget)}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
