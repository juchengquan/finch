'use client';

// Receipts in a form: the ones a transaction has, the ones about to be added, and
// the ones about to go. Nothing is uploaded or deleted here; the form's ✓ does it.
//
//   - <ReceiptsRow>: the form's row, with thumbnails and an Attach button. The file
//     picker uses capture="environment", so on a phone it opens the camera.
//   - <AttachmentViewer>: a dialog with the file. Images pinch-zoom (CSS
//     touch-action); PDFs use <embed>. ← → go through the receipts.

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { FormRow, RowNote } from '@/components/ui/form-row';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Camera, Chev, ChevL, Doc, Download, Folder, Paperclip, Photo, Trash, X } from '@/components/icons';
import { attachmentUrl } from '@/lib/api-client';
import { RECEIPT_ACCEPT, partitionReceipts, type ReceiptRejection } from '@/lib/attachments/pending';
import type { Attachment } from '@/lib/db/domain/attachments/types';

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const NO_RECEIPTS: readonly Attachment[] = [];

/** The receipts of a transaction. `files` are picked and not uploaded yet;
 *  `removed` are the ones the save will delete. */
export function ReceiptsRow({ receipts = NO_RECEIPTS, removed = [], files, onFiles, onRemoved, disabled }: {
  receipts?: readonly Attachment[];
  removed?: readonly string[];
  files: readonly File[];
  onFiles: (files: File[]) => void;
  onRemoved?: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('attachments');
  const inputRef = useRef<HTMLInputElement>(null);
  const [rejected, setRejected] = useState<ReceiptRejection[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const kept = receipts.filter((a) => !removed.includes(a.id));
  const gone = receipts.length - kept.length;

  // The picker's kind is set on the element just before it opens: a phone can open
  // the camera, the photo library or the file browser, and a state change would
  // only reach the DOM after the click.
  const openPicker = (mode: 'library' | 'camera' | 'files') => {
    const el = inputRef.current;
    if (!el) return;
    if (mode === 'camera') { el.setAttribute('capture', 'environment'); el.setAttribute('accept', 'image/*'); }
    else if (mode === 'library') { el.removeAttribute('capture'); el.setAttribute('accept', 'image/*'); }
    else { el.removeAttribute('capture'); el.setAttribute('accept', RECEIPT_ACCEPT); }
    el.click();
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    // Reset so picking the same file twice in a row still fires onChange.
    e.target.value = '';
    if (!picked.length) return;
    // Cheap checks here so a bad pick says so before anything is saved; the server
    // (magic bytes, per-entry cap) stays the authority.
    const { accepted, rejected: refused } = partitionReceipts(picked);
    setRejected(refused);
    if (accepted.length) onFiles([...files, ...accepted]);
  };

  return (
    <FormRow
      icon={Camera}
      tone="receipt"
      label={t('receipts')}
      trailing={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="secondary" size="sm" className="rounded-full" aria-label={t('attachReceiptAria')} disabled={disabled}>
              <Paperclip />
              {t('attach')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => openPicker('library')}><Photo />{t('pick.library')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => openPicker('camera')}><Camera />{t('pick.camera')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => openPicker('files')}><Folder />{t('pick.files')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
      note={
        <>
          {gone > 0 && (
            <RowNote>
              {t('willBeRemoved', { count: gone })}{' '}
              <button type="button" className="text-primary focus-ring font-medium outline-none hover:underline" onClick={() => onRemoved?.([])}>{t('undoRemove')}</button>
            </RowNote>
          )}
          {rejected.map((r, i) => (
            <RowNote key={`${r.file.name}-${i}`} tone="error">{t(`rejected.${r.reason}`, { name: r.file.name })}</RowNote>
          ))}
        </>
      }
    >
      <input
        ref={inputRef}
        type="file"
        accept={RECEIPT_ACCEPT}
        multiple
        aria-label={t('attachReceiptAria')}
        className="hidden"
        onChange={onPick}
      />
      {kept.length + files.length === 0 && <span className="text-muted-foreground">{t('none')}</span>}
      {kept.length > 0 && (
        <div className="flex flex-wrap gap-2 py-1">
          {kept.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setOpenId(a.id)}
              aria-label={t('openAria', { name: a.originalFilename || t('openFallback') })}
              className="border-border bg-muted text-muted-foreground focus-visible:ring-ring/60 flex size-12 cursor-pointer items-center justify-center overflow-hidden rounded-lg border outline-none focus-visible:ring-2"
            >
              {a.kind === 'image' ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={attachmentUrl(a.id)} alt="" className="size-full object-cover" />
              ) : (
                <Doc size={20} />
              )}
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className="flex flex-col gap-1.5 py-1">
          {files.map((file, i) => (
            <li key={`${file.name}-${file.size}-${i}`} className="bg-secondary flex items-center gap-2 rounded-lg py-1 pr-1 pl-2.5 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <span className="text-muted-foreground shrink-0 tabular-nums">{fmtBytes(file.size)}</span>
              <button
                type="button"
                onClick={() => onFiles(files.filter((_, j) => j !== i))}
                disabled={disabled}
                aria-label={t('removePendingAria', { name: file.name })}
                className="text-muted-foreground hover:text-destructive focus-visible:ring-ring/60 flex size-7 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 disabled:opacity-40"
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {openId && (
        <AttachmentViewer
          items={kept}
          openId={openId}
          onClose={() => setOpenId(null)}
          onSwitch={setOpenId}
          onDelete={onRemoved && ((id) => { onRemoved([...removed, id]); setOpenId(null); })}
        />
      )}
    </FormRow>
  );
}

interface AttachmentViewerProps {
  items: readonly Attachment[];
  openId: string;
  onClose: () => void;
  onSwitch: (id: string) => void;
  /** Mark it for deletion; the form's save deletes it. */
  onDelete?: (id: string) => void;
}

function AttachmentViewer({ items, openId, onClose, onSwitch, onDelete }: AttachmentViewerProps) {
  const t = useTranslations('attachments');
  const tv = useTranslations('attachments.viewer');
  const idx = items.findIndex((a) => a.id === openId);
  const cur = idx >= 0 ? items[idx] : null;

  // Keyboard nav between the transaction's attachments.
  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' && idx < items.length - 1) onSwitch(items[idx + 1].id);
      else if (e.key === 'ArrowLeft' && idx > 0) onSwitch(items[idx - 1].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cur, idx, items, onSwitch]);

  // If the open attachment was deleted from another surface, close.
  useEffect(() => {
    if (!cur) onClose();
  }, [cur, onClose]);

  if (!cur) return null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[95vh] max-w-[95vw] overflow-hidden p-0 sm:max-w-3xl">
        <DialogTitle className="sr-only">
          {cur.originalFilename || tv('titleFallback', { id: cur.id })}
        </DialogTitle>
        <div className="flex flex-col">
          <div className="border-border bg-card flex items-center justify-between gap-2 border-b py-2.5 pr-12 pl-4 text-[12px]">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{cur.originalFilename || tv('attachmentFallback', { id: cur.id.slice(0, 8) })}</div>
              <div className="text-muted-foreground">
                {cur.kind === 'pdf' ? tv('pdf') : tv('image')} · {fmtBytes(cur.byteSize)}
                {items.length > 1 && tv('nOfTotal', { n: idx + 1, total: items.length })}
              </div>
            </div>
            <a
              href={attachmentUrl(cur.id)}
              download={cur.originalFilename || undefined}
              className="focus-ring inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted"
              aria-label={tv('downloadAria')}
            >
              <Download size={14} />
            </a>
            {onDelete && (
              <button
                type="button"
                onClick={() => onDelete(cur.id)}
                className="focus-ring text-destructive hover:bg-destructive/10 inline-flex items-center gap-1 rounded-full px-2 py-1"
                aria-label={tv('deleteAria')}
              >
                <Trash size={14} />
              </button>
            )}
          </div>
          <div className="bg-muted/40 flex items-center justify-center" style={{ minHeight: '60vh', touchAction: 'pinch-zoom' }}>
            {cur.kind === 'image' ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={attachmentUrl(cur.id)}
                alt={cur.originalFilename || t('fileFallback')}
                className="max-h-[80vh] max-w-full object-contain"
              />
            ) : (
              <embed
                src={attachmentUrl(cur.id)}
                type="application/pdf"
                className="h-[80vh] w-full"
              />
            )}
          </div>
          {items.length > 1 && (
            <div className="border-border bg-card flex items-center justify-between border-t px-4 py-2 text-[12px]">
              <button
                type="button"
                onClick={() => idx > 0 && onSwitch(items[idx - 1].id)}
                disabled={idx === 0}
                className="focus-ring inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted disabled:opacity-30"
                aria-label={tv('prevAria')}
              >
                <ChevL size={14} />
                {tv('prev')}
              </button>
              <button
                type="button"
                onClick={() => idx < items.length - 1 && onSwitch(items[idx + 1].id)}
                disabled={idx === items.length - 1}
                className="focus-ring inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted disabled:opacity-30"
                aria-label={tv('nextAria')}
              >
                {tv('next')}
                <Chev size={14} />
              </button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
