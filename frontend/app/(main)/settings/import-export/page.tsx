'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { useAppLocale } from '@/components/i18n-provider';
import { Doc, Download, Receipt, Upload } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { useBackup } from '@/components/sqlite-backup-provider';
import { formatBytes, useReasonOf, useReplaceLedger } from '@/components/use-replace-ledger';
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
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { ScreenHeader } from '@/components/ui/screen-header';
import { localToday } from '@/lib/local-today';

export default function ImportExportPage() {
  const { download, downloadCsv, importFile } = useBackup();
  const { busy, replace, prompt } = useReplaceLedger();
  const reasonOf = useReasonOf();
  const t = useTranslations('settings.importExport');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  const save = async (get: () => Promise<void>) => {
    try {
      await get();
    } catch (err) {
      toast.error(reasonOf(err, t('exportFailed')));
    }
  };

  return (
    <MobilePage header={<ScreenHeader title={tNav('importExport')} back backHref="/settings" trailing={<></>} />}>
      <PageBody>
        <SettingsSection title={t('exportSection')}>
          <SettingsRow icon={Download} label={t('db.label')} hint={t('db.hint')}>
            <Button variant="outline" size="sm" onClick={() => void save(download)}>{t('db.button')}</Button>
          </SettingsRow>
          <SettingsRow icon={Receipt} label={t('csv.label')} hint={t('csv.hint')}>
            <Button variant="outline" size="sm" onClick={() => void save(downloadCsv)}>{t('csv.button')}</Button>
          </SettingsRow>
          <SettingsRow icon={Doc} label={t('pdf.label')}>
            <Button variant="outline" size="sm" onClick={() => setPdfOpen(true)}>{t('pdf.button')}</Button>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title={t('importSection')} hint={t('import.hint')}>
          <SettingsRow icon={Upload} label={t('import.label')}>
            <input
              ref={input}
              type="file"
              accept=".finch"
              aria-label={t('import.label')}
              className="hidden"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                e.target.value = ''; // the same file can be picked again
              }}
            />
            <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>{t('import.button')}</Button>
          </SettingsRow>
        </SettingsSection>
      </PageBody>

      <Dialog open={!!file} onOpenChange={(o) => !o && !busy && setFile(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('import.dialogTitle')}</DialogTitle>
            <DialogDescription>{t('import.dialogDescription', { name: file?.name ?? '' })}</DialogDescription>
          </DialogHeader>
          <div className="text-muted-foreground bg-secondary/40 rounded-lg p-3 text-[13px]">
            {t('import.fileSize', { size: file ? formatBytes(file.size) : '' })}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button
              disabled={busy}
              onClick={() => file && void replace({
                send: (opts) => importFile(file, opts),
                success: t('import.success'),
                failure: t('import.failure'),
                onSettled: () => setFile(null),
              })}
            >
              {busy ? t('import.busy') : t('import.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {prompt}
      <PdfReportDialog open={pdfOpen} onOpenChange={setPdfOpen} />
    </MobilePage>
  );
}

/** The report's dates; this month to begin with. It is about the active ledger. */
function PdfReportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { downloadPdf } = useBackup();
  const { active } = useLedger();
  const { locale } = useAppLocale();
  const reasonOf = useReasonOf();
  const t = useTranslations('settings.importExport.pdf');
  const tCommon = useTranslations('common');
  const [from, setFrom] = useState(() => `${localToday().slice(0, 7)}-01`);
  const [to, setTo] = useState(localToday);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (from > to) return void toast.error(t('invalidRange'));
    setBusy(true);
    try {
      await downloadPdf({ ledgerId: active.id, from, to, locale });
      onOpenChange(false);
    } catch (err) {
      toast.error(reasonOf(err, t('failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('dialogTitle')}</DialogTitle>
          <DialogDescription>{t('dialogDescription', { ledger: active.name })}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <Field className="grid gap-1.5">
            <Label htmlFor="pdf-from">{t('from')}</Label>
            <Input id="pdf-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field className="grid gap-1.5">
            <Label htmlFor="pdf-to">{t('to')}</Label>
            <Input id="pdf-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>{tCommon('cancel')}</Button>
          </DialogClose>
          <Button onClick={() => void submit()} disabled={busy}>{busy ? t('busy') : t('confirm')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
