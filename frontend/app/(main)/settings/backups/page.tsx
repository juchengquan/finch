'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { OptionSelect } from '@/components/ui/option-select';
import { Clock, Cloud, Copy, Sync } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { RowActions } from '@/components/row-actions';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { failureToast } from '@/components/failure-toast';
import { useBackup } from '@/components/sqlite-backup-provider';
import type { BackupEntry } from '@/shared/types/backups';
import { formatBytes, useReasonOf, useReplaceLedger } from '@/components/use-replace-ledger';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { FormAlert } from '@/components/form-sheet';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Skeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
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
/** How often a page that stays open reads the list again. */
const READ_AGAIN_MS = 60 * 60 * 1000;

export default function BackupsPage() {
  const { backups, backupFailedAt, outsideCopy, backupNow, restore, deleteBackup, downloadBackup, refreshBackups } = useBackup();
  const { busy: replacing, replace, prompt } = useReplaceLedger();
  const reasonOf = useReasonOf();
  const t = useTranslations('settings.backups');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const tCommon = useTranslations('common');
  // Kept in the ledger file, so it travels with it: without a ledger there is none to show.
  const hydrated = useHydrated();
  const { frequencyMs, retention } = useFinanceStore((s) => s.backupConfig);
  const setBackupFrequency = useFinanceStore((s) => s.setBackupFrequency);
  const setBackupRetention = useFinanceStore((s) => s.setBackupRetention);
  const [saving, setSaving] = useState(false);
  const [target, setTarget] = useState<BackupEntry | null>(null);
  const busy = saving || replacing;
  // finch may have backed up by itself since the app started, and the daily copy been made
  // since the page was opened.
  useEffect(() => {
    void refreshBackups();
    const look = () => { if (document.visibilityState === 'visible') void refreshBackups(); };
    document.addEventListener('visibilitychange', look);
    const again = setInterval(look, READ_AGAIN_MS);
    return () => {
      document.removeEventListener('visibilitychange', look);
      clearInterval(again);
    };
  }, [refreshBackups]);

  const dayAndTime = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const copiedAt = outsideCopy?.lastGoodAt;
  const copyTrouble = outsideCopy?.failedAt
    ? t('outside.failed', { date: dayAndTime(outsideCopy.failedAt) })
    : copiedAt && outsideCopy?.old
      ? t('outside.old', { date: dayAndTime(copiedAt) })
      : null;

  const when = (b: BackupEntry) => new Date(b.createdAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'medium' });

  const onBackupNow = async () => {
    setSaving(true);
    try {
      const { path } = await backupNow();
      toast.success(t('now.success'), { description: path.split(/[\\/]/).pop() });
    } catch (err) {
      failureToast(err, reasonOf(err, t('now.failure'), 'write'));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async (b: BackupEntry) => {
    try {
      await deleteBackup(b.name);
      toast.success(t('delete.success'), { description: when(b) });
    } catch (err) {
      failureToast(err, reasonOf(err, t('delete.failure'), 'write'));
    }
  };
  const onDownload = async (b: BackupEntry) => {
    try {
      await downloadBackup(b.name);
    } catch (err) {
      failureToast(err, reasonOf(err, t('download.failure'), 'read'));
    }
  };

  return (
    <MobilePage header={<ScreenHeader title={tNav('backups')} back backHref="/settings" trailing={<></>} />}>
      <PageBody>
        <SettingsSection hint={t('retention.hint')}>
          <SettingsRow icon={Sync} label={t('now.label')}>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void onBackupNow()}>
              {saving ? t('now.busy') : t('now.button')}
            </Button>
          </SettingsRow>
          <SettingsRow icon={Clock} label={t('frequency.row')}>
            <OptionSelect
              aria-label={t('frequency.row')}
              size="sm"
              className="w-36 text-[13px] sm:w-44"
              value={hydrated ? String(frequencyMs) : ''}
              disabled={!hydrated}
              onChange={(v) => setBackupFrequency(Number(v))}
              options={FREQUENCIES.map((f) => ({ id: String(f.ms), label: t(`frequency.${f.key}`) }))}
              shown={hydrated ? t(`frequency.${FREQUENCIES.find((f) => f.ms === frequencyMs)?.key ?? 'off'}`) : '…'}
            />
          </SettingsRow>
          <SettingsRow icon={Copy} label={t('retention.row')}>
            <OptionSelect
              aria-label={t('retention.row')}
              size="sm"
              className="w-28 text-[13px]"
              value={hydrated ? String(retention) : ''}
              disabled={!hydrated}
              onChange={(v) => setBackupRetention(Number(v))}
              options={RETENTIONS.map((n) => ({ id: String(n), label: t('retention.files', { count: n }) }))}
              shown={hydrated ? t('retention.files', { count: retention }) : '…'}
            />
          </SettingsRow>
          {outsideCopy && (
            <SettingsRow icon={Cloud} label={t('outside.row')}>
              <span className="text-muted-foreground text-right text-[13px]">{copiedAt ? dayAndTime(copiedAt) : t('outside.none')}</span>
            </SettingsRow>
          )}
        </SettingsSection>

        {copyTrouble && <div className="mb-6"><FormAlert tone="warning">{copyTrouble}</FormAlert></div>}
        {backupFailedAt && (
          <div className="mb-6">
            <FormAlert>{t('failed', { date: dayAndTime(backupFailedAt) })}</FormAlert>
          </div>
        )}

        <SettingsSection title={t('restore.section')} hint={t('restore.hint')}>
          {!backups && (
            <div className="space-y-3 px-4 py-4" role="status" aria-busy>
              <span className="sr-only">{tCommon('loading')}</span>
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-5" />)}
            </div>
          )}
          {backups?.length === 0 && <p className="text-muted-foreground px-4 py-4 text-center text-sm">{t('restore.none')}</p>}
          {backups?.map((b) => (
            <SettingsRow
              key={b.name}
              label={when(b)}
              hint={[formatBytes(b.size), b.beforeUpdate ? t('restore.beforeUpdate') : b.kept && t('restore.kept')].filter(Boolean).join(' · ')}
            >
              <Button variant="outline" size="sm" disabled={busy} aria-label={t('restore.aria', { date: when(b) })} onClick={() => setTarget(b)}>
                {t('restore.button')}
              </Button>
              <RowActions
                triggerLabel={t('actionsAria', { date: when(b) })}
                className="text-muted-foreground -mr-2 size-9 shrink-0 rounded-full"
                onDownload={() => void onDownload(b)}
                onDelete={() => void onDelete(b)}
                confirmTitle={t('delete.title')}
                confirmDescription={t(b.beforeUpdate ? 'delete.beforeUpdateDescription' : b.kept ? 'delete.keptDescription' : 'delete.description', { date: when(b) })}
              />
            </SettingsRow>
          ))}
        </SettingsSection>
      </PageBody>

      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={t('restore.dialogTitle')}
        description={target && t('restore.dialogDescription', { name: target.name, date: when(target), size: formatBytes(target.size) })}
        confirmLabel={replacing ? t('restore.busy') : t('restore.confirm')}
        busy={busy}
        onConfirm={() => target && void replace({
          send: (opts) => restore(target.name, opts),
          success: t('restore.success'),
          failure: t('restore.failure'),
          onSettled: () => setTarget(null),
        })}
      />
      {prompt}
    </MobilePage>
  );
}
