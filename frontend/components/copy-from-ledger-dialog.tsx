'use client';

// A small, reusable "copy from another ledger" dialog for Categories and Tags.
// Pick the source ledger, optionally tick a subset (nothing ticked = copy all),
// confirm. The server dedups against the target and returns how many rows it
// actually inserted, which the confirmation reports. Mount it only while open
// (like MergeDialog) so its state resets per open.

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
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

export interface CopyItem extends CheckListItem {
  ledgerId: string;
}

interface CopyFromLedgerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: 'category' | 'tag';
  activeLedgerId: string;
  activeLedgerName: string;
  ledgers: { id: string; name: string }[];
  items: CopyItem[];
  /** Runs the copy; resolves with the sync result (count = rows inserted). */
  onConfirm: (
    fromLedgerId: string,
    ids?: string[],
  ) => Promise<{ ok: boolean; count?: number }>;
}

export function CopyFromLedgerDialog({
  open,
  onOpenChange,
  kind,
  activeLedgerId,
  activeLedgerName,
  ledgers,
  items,
  onConfirm,
}: CopyFromLedgerDialogProps) {
  const t = useTranslations('copy');
  const tCommon = useTranslations('common');
  const sources = ledgers.filter((l) => l.id !== activeLedgerId);
  const [from, setFrom] = useState(sources[0]?.id ?? '');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  // A source that disappeared (or the initial empty pick) falls back to the first.
  const effectiveFrom = sources.some((s) => s.id === from) ? from : (sources[0]?.id ?? '');
  const sourceItems = items.filter((i) => i.ledgerId === effectiveFrom);
  const title = kind === 'category' ? t('titleCategories') : t('titleTags');
  const description =
    kind === 'category'
      ? t('descriptionCategories', { ledger: activeLedgerName })
      : t('descriptionTags', { ledger: activeLedgerName });

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    if (!effectiveFrom) return;
    setBusy(true);
    try {
      const result = await ownSave(() => onConfirm(effectiveFrom, selected.size ? [...selected] : undefined));
      // A failure is already announced by the store's sync-failure path.
      if (!result.ok) return;
      toast.success(
        t(kind === 'category' ? 'addedCategory' : 'addedTag', { count: result.count ?? 0 }),
      );
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} busy={busy}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="text-sm font-medium">{t('from')}</div>
            {sources.length === 0 ? (
              <div className="text-muted-foreground rounded-lg border border-dashed px-3 py-2 text-sm">
                {t('noSource')}
              </div>
            ) : (
              <OptionSelect
                className="w-full"
                value={effectiveFrom}
                onChange={(v) => {
                  setFrom(v);
                  setSelected(new Set());
                }}
                options={sources.map((l) => ({ id: l.id, label: l.name }))}
              />
            )}
          </div>

          {sources.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <div className="text-sm font-medium">{t('items')}</div>
                <div className="text-muted-foreground text-[11px]">{t('allHint')}</div>
              </div>
              <CheckList label={t('items')} items={sourceItems} checked={selected} onToggle={toggle} emptyText={t('noItems')} />
            </div>
          )}
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>{tCommon('cancel')}</Button>
          </DialogClose>
          <Button disabled={!effectiveFrom || busy} onClick={submit}>
            {t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
