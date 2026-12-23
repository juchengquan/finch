'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Dots, Download, Edit, Plus, Swap, Trash } from '@/components/icons';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';

interface RowActionsProps {
  onEdit?: () => void;
  onDelete?: () => void;
  /** Optional entry that adds something under this row, after Edit. */
  onAdd?: () => void;
  /** Optional entry that saves a file, before Delete. */
  onDownload?: () => void;
  /** Optional merge entry, shown between Edit and Delete. */
  onMerge?: () => void;
  editLabel?: string;
  deleteLabel?: string;
  addLabel?: string;
  mergeLabel?: string;
  downloadLabel?: string;
  confirmTitle: string;
  confirmDescription?: string;
  confirmLabel?: string;
  /** Accessible label for the trigger button. */
  triggerLabel?: string;
  align?: 'start' | 'end';
  className?: string;
}

/**
 * A trailing "⋯" menu with optional items (Edit, Download, Delete…). Delete opens a built-in
 * confirm dialog so callers only supply the action and copy. `stopPropagation`
 * on the trigger keeps it safe inside clickable rows.
 */
export function RowActions({
  onEdit,
  onDelete,
  onAdd,
  onMerge,
  onDownload,
  editLabel,
  deleteLabel,
  addLabel,
  mergeLabel,
  downloadLabel,
  confirmTitle,
  confirmDescription,
  confirmLabel,
  triggerLabel,
  align = 'end',
  className,
}: RowActionsProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const tCommon = useTranslations('common');
  const resolvedEdit = editLabel ?? tCommon('edit');
  const resolvedDelete = deleteLabel ?? tCommon('delete');
  const resolvedAdd = addLabel ?? tCommon('add');
  const resolvedMerge = mergeLabel ?? tCommon('merge');
  const resolvedConfirm = confirmLabel ?? tCommon('delete');
  const resolvedTrigger = triggerLabel ?? tCommon('moreActions');
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={className ?? 'text-muted-foreground size-8 shrink-0 rounded-full'}
            aria-label={resolvedTrigger}
            onClick={(e) => { e.stopPropagation(); e.preventDefault(); }}
          >
            <Dots size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align}>
          {onEdit && (
            <DropdownMenuItem onClick={() => onEdit()}>
              <Edit size={14} />{resolvedEdit}
            </DropdownMenuItem>
          )}
          {onAdd && (
            <DropdownMenuItem onClick={() => onAdd()}>
              <Plus size={14} />{resolvedAdd}
            </DropdownMenuItem>
          )}
          {onMerge && (
            <DropdownMenuItem onClick={() => onMerge()}>
              <Swap size={14} />{resolvedMerge}
            </DropdownMenuItem>
          )}
          {onDownload && (
            <DropdownMenuItem onClick={() => onDownload()}>
              <Download size={14} />{downloadLabel ?? tCommon('download')}
            </DropdownMenuItem>
          )}
          {onDelete && (
            <DropdownMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
              <Trash size={14} />{resolvedDelete}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={confirmTitle}
        description={confirmDescription}
        confirmLabel={resolvedConfirm}
        destructive
        onConfirm={() => { onDelete?.(); setConfirmOpen(false); }}
      />
    </>
  );
}
