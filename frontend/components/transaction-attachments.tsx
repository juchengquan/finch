'use client';

// Receipt-photo UI for the transaction detail sheet. RECEIPT_PHOTOS_PLAN §6.
//
// Two surfaces, exported together because they share the "currently open
// attachment" state:
//
//   - <AttachmentsRow>  — the row in the detail sheet (empty state with an
//     "Attach receipt" button, or a thumbnail strip + add button when
//     attachments exist). File picker uses capture="environment" so mobile
//     taps open the camera directly.
//   - <AttachmentViewer> — full-screen Dialog rendering the file. Images get
//     pinch-zoom via CSS touch-action; PDFs use <embed>. Keyboard ← → cycles
//     through the transaction's attachments; Delete prompts via toast confirm.
//   - <PendingAttachments> — the same picker before the transaction exists
//     (the add sheet): files are held in memory, listed with a remove button,
//     and uploaded by the save flow once the entry has been created.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Chev, ChevL, Doc, Download, Paperclip, Sync, Trash, X } from '@/components/icons';
import { useFinanceStore } from '@/lib/store';
import { attachmentUrl } from '@/lib/api-client';
import { attachmentsForTx } from '@/lib/select';
import { RECEIPT_ACCEPT, partitionReceipts, type ReceiptRejection } from '@/lib/attachments/pending';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

// The upload route's allowlist; the server still re-validates via magic bytes.
const ACCEPT = RECEIPT_ACCEPT;

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export interface PendingAttachmentsProps {
  /** Chosen files, not yet uploaded (the transaction doesn't exist yet). */
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
}

/** The receipt picker for the add sheet: files are chosen and held in memory
 *  (shown with a remove button) and the save flow uploads them once the entry
 *  has been created. Mirrors AttachmentsRow's look, without a transaction id. */
export function PendingAttachments({ files, onChange, disabled }: PendingAttachmentsProps) {
  const t = useTranslations('attachments');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [rejected, setRejected] = useState<ReceiptRejection[]>([]);

  const onPick = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const picked = Array.from(e.target.files ?? []);
      // Reset so picking the same file twice in a row still fires onChange.
      e.target.value = '';
      if (!picked.length) return;
      // Cheap checks here so a bad pick says so BEFORE the entry is created;
      // the server (magic bytes, per-entry cap) stays the authority.
      const { accepted, rejected: refused } = partitionReceipts(picked);
      setRejected(refused);
      if (accepted.length) onChange([...files, ...accepted]);
    },
    [files, onChange],
  );

  return (
    <div className="border-border border-b px-5 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-[11px] tracking-[0.4px] uppercase">{t('receipts')}</span>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled}
          className={cn(
            'focus-ring inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium outline-none',
            'bg-secondary text-foreground hover:bg-muted disabled:opacity-50',
          )}
        >
          <Paperclip size={12} />
          {t('attach')}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          capture="environment"
          multiple
          aria-label={t('attachReceiptAria')}
          className="hidden"
          onChange={onPick}
        />
      </div>
      {files.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {files.map((file, i) => (
            <li
              key={`${file.name}-${file.size}-${i}`}
              className="bg-secondary/60 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px]"
            >
              <Paperclip size={11} className="text-muted-foreground shrink-0" />
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <span className="text-muted-foreground shrink-0 tabular-nums">{fmtBytes(file.size)}</span>
              <button
                type="button"
                onClick={() => onChange(files.filter((_, j) => j !== i))}
                disabled={disabled}
                aria-label={t('removePendingAria', { name: file.name })}
                className="focus-ring text-muted-foreground hover:text-destructive rounded-full p-0.5 outline-none disabled:opacity-40"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {rejected.length > 0 && (
        <ul className="text-destructive mt-1.5 flex flex-col gap-0.5 text-[11px]">
          {rejected.map((r, i) => (
            <li key={`${r.file.name}-${i}`}>{t(`rejected.${r.reason}`, { name: r.file.name })}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface AttachmentsRowProps {
  /** Posting id of the row the sheet is showing. */
  transactionId: string;
  /** Entry the row belongs to. The projection keys an attachment by the
   *  entry's first account-posting id, so another leg of the same purchase
   *  (or a row whose posting isn't projected) only matches by entry id. */
  entryId?: string;
}

export function AttachmentsRow({ transactionId, entryId }: AttachmentsRowProps) {
  const attachments = useFinanceStore((s) => s.attachments);
  const uploadAttachment = useFinanceStore((s) => s.uploadAttachment);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const t = useTranslations('attachments');

  const items = useMemo(
    () => attachmentsForTx(attachments, { id: transactionId, entryId }),
    [attachments, transactionId, entryId],
  );

  const onPick = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      // Reset so picking the same file twice in a row still fires onChange.
      e.target.value = '';
      if (!file) return;
      setUploading(true);
      try {
        await uploadAttachment(transactionId, file);
        toast.success(t('attachedToast'));
      } catch (err) {
        const message = err instanceof Error ? err.message : t('uploadError');
        toast.error(message);
      } finally {
        setUploading(false);
      }
    },
    [transactionId, uploadAttachment, t],
  );

  return (
    <div className="border-border flex items-center justify-between border-t-[0.5px] py-3 text-[13px]">
      <span className="text-muted-foreground">{t('receipts')}</span>
      <div className="flex items-center gap-2">
        {items.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {items.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setOpenId(a.id)}
                aria-label={t('openAria', { name: a.originalFilename || t('openFallback') })}
                className={cn(
                  'border-border focus-ring relative size-12 shrink-0 overflow-hidden rounded-[10px] border outline-none',
                  a.kind === 'pdf' && 'bg-muted text-muted-foreground flex items-center justify-center',
                )}
              >
                {a.kind === 'image' ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={attachmentUrl(a.id)}
                    alt={a.originalFilename || t('fileFallback')}
                    className="size-full object-cover"
                  />
                ) : (
                  <Doc size={20} />
                )}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
          aria-label={t('attachReceiptAria')}
          className={cn(
            'focus-ring inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium outline-none',
            uploading ? 'bg-secondary text-muted-foreground' : 'bg-secondary text-foreground hover:bg-muted',
          )}
        >
          {uploading ? <Sync size={12} className="animate-spin" /> : <Paperclip size={12} />}
          {items.length === 0 ? (uploading ? t('uploading') : t('attach')) : '+'}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          capture="environment"
          className="hidden"
          onChange={onPick}
        />
      </div>
      {openId && (
        <AttachmentViewer
          transactionId={transactionId}
          entryId={entryId}
          openId={openId}
          onClose={() => setOpenId(null)}
          onSwitch={setOpenId}
        />
      )}
    </div>
  );
}

interface AttachmentViewerProps {
  transactionId: string;
  entryId?: string;
  openId: string;
  onClose: () => void;
  onSwitch: (id: string) => void;
}

function AttachmentViewer({ transactionId, entryId, openId, onClose, onSwitch }: AttachmentViewerProps) {
  const attachments = useFinanceStore((s) => s.attachments);
  const removeAttachment = useFinanceStore((s) => s.removeAttachment);
  const t = useTranslations('attachments');
  const tv = useTranslations('attachments.viewer');

  const items = useMemo(
    () => attachmentsForTx(attachments, { id: transactionId, entryId }),
    [attachments, transactionId, entryId],
  );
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

  const onDelete = () => {
    toast(tv('deletePrompt'), {
      action: {
        label: tv('deleteAction'),
        onClick: () => {
          removeAttachment(cur.id);
          toast.success(tv('deletedToast'));
          onClose();
        },
      },
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[95vh] max-w-[95vw] overflow-hidden p-0 sm:max-w-3xl">
        <DialogTitle className="sr-only">
          {cur.originalFilename || tv('titleFallback', { id: cur.id })}
        </DialogTitle>
        <div className="flex flex-col">
          <div className="border-border bg-card flex items-center justify-between gap-2 border-b px-4 py-2.5 text-[12px]">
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
            <button
              type="button"
              onClick={onDelete}
              className="focus-ring text-destructive hover:bg-destructive/10 inline-flex items-center gap-1 rounded-full px-2 py-1"
              aria-label={tv('deleteAria')}
            >
              <Trash size={14} />
            </button>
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
