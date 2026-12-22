'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Clock, Doc, Info, List, ShieldCheck, Sync, Wrench } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { useBackup } from '@/components/sqlite-backup-provider';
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
import { useFinanceStore } from '@/lib/store';

/** Problems listed by name; the rest are counted. */
const SHOWN_PROBLEMS = 5;

export default function AboutPage() {
  const { metadata, serverPath, audit, refreshMetadata } = useBackup();
  const reset = useFinanceStore((s) => s.reset);
  const t = useTranslations('settings.about');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  // Not the file's row counts: those include what finch keeps for itself (opening
  // balances, hidden categories).
  const txns = useFinanceStore((s) => s.ledgers.reduce((n, l) => n + l.txns, 0));
  const accounts = useFinanceStore((s) => s.accounts.length);
  const categories = useFinanceStore((s) => s.categories.length);
  const [resetOpen, setResetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Read when the app started; the counts have moved on since.
  useEffect(() => void refreshMetadata(), [refreshMetadata]);

  const confirmReset = async () => {
    setBusy(true);
    try {
      // On failure syncMutation fires SYNC_FAILED_EVENT; StoreHydration shows the
      // error and loads the server's state again, so only toast on success.
      if ((await reset()).ok) toast.success(t('reset.success'));
      setResetOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const value = (text: string | undefined) => <span className="text-muted-foreground shrink-0 text-[15px]">{text ?? '…'}</span>;
  const problems = audit?.problemCount ?? 0;

  return (
    <MobilePage header={<ScreenHeader title={tNav('about')} back backHref="/settings" trailing={<></>} />}>
      <PageBody>
        <SettingsSection>
          <SettingsRow icon={Info} label={t('version')}>{value(metadata?.appVersion)}</SettingsRow>
        </SettingsSection>

        <SettingsSection title={t('database')}>
          <SettingsRow icon={Doc} label={t('file')} hint={<span className="break-all">{serverPath ?? '…'}</span>} />
          <SettingsRow icon={Wrench} label={t('schema')} hint={metadata?.schemaVersion ?? '…'} />
          <SettingsRow
            icon={Clock}
            label={t('updated')}
            hint={metadata ? new Date(metadata.updatedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '…'}
          />
          {/* Not while finch can't open the ledger: the store holds sample data then. */}
          {metadata && (
            <SettingsRow icon={List} label={t('rows')} hint={t('rowsSummary', { txns, accounts, categories })} />
          )}
          <SettingsRow
            icon={ShieldCheck}
            label={t('audit.label')}
            hint={audit && problems > 0 && (
              <details>
                <summary className="text-warning cursor-pointer">{t('audit.problems', { count: problems })}</summary>
                <ul className="mt-2 ml-4 list-disc">
                  {audit.problems.slice(0, SHOWN_PROBLEMS).map((p, i) => (
                    <li key={i} className="break-words">
                      {p.code === 'brought-back-table'
                        ? t('audit.broughtBackTable')
                        : <span className="font-mono">{p.code}</span>}
                      {p.entryId ? ` · entry ${p.entryId}` : ''}
                      {p.detail ? ` · ${p.detail}` : ''}
                    </li>
                  ))}
                  {problems > SHOWN_PROBLEMS && <li>{t('audit.more', { count: problems - SHOWN_PROBLEMS })}</li>}
                </ul>
              </details>
            )}
          >
            {!audit ? value(t('audit.loading')) : problems === 0 && <span className="text-success shrink-0 text-[15px]">{t('audit.clean')}</span>}
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title={t('reset.section')} hint={t('reset.hint')}>
          <SettingsRow icon={Sync} label={t('reset.row')}>
            <Button variant="outline" size="sm" onClick={() => setResetOpen(true)} className="text-destructive hover:text-destructive">
              {t('reset.button')}
            </Button>
          </SettingsRow>
        </SettingsSection>
      </PageBody>

      <Dialog open={resetOpen} onOpenChange={(o) => !busy && setResetOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('reset.dialog.title')}</DialogTitle>
            <DialogDescription>{t('reset.dialog.description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={() => void confirmReset()} disabled={busy}>
              {t('reset.dialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}
