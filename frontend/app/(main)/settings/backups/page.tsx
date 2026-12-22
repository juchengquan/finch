'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Clock, Copy, Sync } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { useBackup, type BackupEntry } from '@/components/sqlite-backup-provider';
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
import { ScreenHeader } from '@/components/ui/screen-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useFinanceStore } from '@/lib/store';

// How often finch backs up by itself, as BackupConfigSlice.frequencyMs has it: at most
// once in that many ms, 0 = on every change, -1 = never.
const FREQUENCIES = [
  { key: 'everyChange', ms: 0 },
  { key: 'hourly', ms: 60 * 60 * 1000 },
  { key: 'daily', ms: 24 * 60 * 60 * 1000 },
  { key: 'weekly', ms: 7 * 24 * 60 * 60 * 1000 },
  { key: 'off', ms: -1 },
] as const;
const RETENTIONS = [5, 10, 14, 30, 50, 100];

export default function BackupsPage() {
  const { backups, backupNow, restore, refreshBackups } = useBackup();
  const { busy: replacing, replace, prompt } = useReplaceLedger();
  const reasonOf = useReasonOf();
  const t = useTranslations('settings.backups');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  // Kept in the ledger file, so it travels with it.
  const { frequencyMs, retention } = useFinanceStore((s) => s.backupConfig);
  const setBackupFrequency = useFinanceStore((s) => s.setBackupFrequency);
  const setBackupRetention = useFinanceStore((s) => s.setBackupRetention);
  const [saving, setSaving] = useState(false);
  const [target, setTarget] = useState<BackupEntry | null>(null);
  const busy = saving || replacing;
  // finch may have backed up by itself since the app started.
  useEffect(() => void refreshBackups(), [refreshBackups]);

  const when = (b: BackupEntry) => new Date(b.createdAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'medium' });

  const onBackupNow = async () => {
    setSaving(true);
    try {
      const { path } = await backupNow();
      toast.success(t('now.success'), { description: path.split(/[\\/]/).pop() });
    } catch (err) {
      toast.error(reasonOf(err, t('now.failure')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <MobilePage header={<ScreenHeader title={tNav('backups')} back backHref="/settings" trailing={<></>} />}>
      <PageBody>
        <SettingsSection>
          <SettingsRow icon={Sync} label={t('now.label')}>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void onBackupNow()}>
              {saving ? t('now.busy') : t('now.button')}
            </Button>
          </SettingsRow>
          <SettingsRow icon={Clock} label={t('frequency.row')}>
            <Select value={String(frequencyMs)} onValueChange={(v) => setBackupFrequency(Number(v))}>
              <SelectTrigger aria-label={t('frequency.row')} size="sm" className="w-36 text-[13px] sm:w-44">
                <SelectValue>{t(`frequency.${FREQUENCIES.find((f) => f.ms === frequencyMs)?.key ?? 'off'}`)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {FREQUENCIES.map((f) => <SelectItem key={f.ms} value={String(f.ms)}>{t(`frequency.${f.key}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </SettingsRow>
          <SettingsRow icon={Copy} label={t('retention.row')}>
            <Select value={String(retention)} onValueChange={(v) => setBackupRetention(Number(v))}>
              <SelectTrigger aria-label={t('retention.row')} size="sm" className="w-28 text-[13px]">
                <SelectValue>{t('retention.files', { count: retention })}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {RETENTIONS.map((n) => <SelectItem key={n} value={String(n)}>{t('retention.files', { count: n })}</SelectItem>)}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title={t('restore.section')} hint={t('restore.hint')}>
          {backups.length === 0 && <p className="text-muted-foreground px-4 py-4 text-center text-sm">{t('restore.none')}</p>}
          {backups.map((b) => (
            <SettingsRow
              key={b.name}
              label={when(b)}
              hint={[formatBytes(b.size), b.kept && t('restore.kept')].filter(Boolean).join(' · ')}
            >
              <Button variant="outline" size="sm" disabled={busy} aria-label={t('restore.aria', { date: when(b) })} onClick={() => setTarget(b)}>
                {t('restore.button')}
              </Button>
            </SettingsRow>
          ))}
        </SettingsSection>
      </PageBody>

      <Dialog open={!!target} onOpenChange={(o) => !o && !busy && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('restore.dialogTitle')}</DialogTitle>
            <DialogDescription>
              {target && t('restore.dialogDescription', { name: target.name, date: when(target), size: formatBytes(target.size) })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button
              disabled={busy}
              onClick={() => target && void replace({
                send: (opts) => restore(target.name, opts),
                success: t('restore.success'),
                failure: t('restore.failure'),
                onSettled: () => setTarget(null),
              })}
            >
              {replacing ? t('restore.busy') : t('restore.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {prompt}
    </MobilePage>
  );
}
