'use client';

import { useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Clock, Coins, Sync } from '@/components/icons';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { failureToast } from '@/components/failure-toast';
import { useErrorText } from '@/components/use-error-text';
import { loadRateStatus, refreshRatesNow, setAutoRates, useRateUpdates } from '@/components/use-rate-updates';
import { useTrackedCurrencies } from '@/components/use-tracked-currencies';
import type { RefreshResult } from '@/shared/types/rates';
import { useFinanceStore } from '@/lib/store';
import { mutationsSettled } from '@/lib/store/hydrate';

/** Automatic exchange rates: the switch, when they were last fetched, and fetching them
 *  now. */
export function RateControls() {
  const t = useTranslations('exchangeRates.auto');
  const locale = useLocale();
  const errorText = useErrorText();
  const { status, running, result } = useRateUpdates();
  const rates = useFinanceStore((s) => s.exchangeRates);
  const { tracked } = useTrackedCurrencies();
  useEffect(() => useRateUpdates.setState({ result: null }), []); // what it said last time is old
  // Again when a rate was typed or deleted, which can settle what is held back.
  useEffect(() => {
    mutationsSettled().then(loadRateStatus).catch(() => {}); // then the controls can't be used
  }, [rates]);

  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const allowed = status?.allowed === true;
  const heldLine = (codes: string[]) =>
    t(codes.length > 5 ? 'heldMany' : 'held', { count: codes.length, codes: codes.slice(0, 5).join(', ') });
  const said = running > 0 ? [] : describe(result);
  const held = (status?.held ?? []).filter((code) => tracked.includes(code));
  // Until "Refresh now" says something: what is still held back, and the last failure.
  const lines = said.length > 0 || running > 0 ? said : [
    ...(held.length > 0 ? [heldLine(held)] : []),
    ...(status?.lastFailed ? [t('unreachableAt', { when: when(status.lastFailed) })] : []),
  ];

  function describe(r: RefreshResult | null): string[] {
    if (r?.kind === 'failed') return [t('unreachable')];
    if (r?.kind === 'skipped') return [t('noneOn')];
    if (r?.kind !== 'done') return [];
    const { written, kept, held, missing } = r;
    return [
      written > 0 ? t('updated', { count: written }) : t('nothingNew'),
      ...(kept > 0 ? [t('kept', { count: kept })] : []),
      ...(held.length > 0 ? [heldLine(held)] : []),
      ...(missing.length > 0 ? [t(missing.length > 5 ? 'missingMany' : 'missing', { count: missing.length, codes: missing.slice(0, 5).join(', ') })] : []),
    ];
  }

  return (
    <SettingsSection hint={t('hint')}>
      <SettingsRow icon={Coins} label={t('label')} hint={status && !allowed ? t('notAllowed') : undefined}>
        {status && (
          <Switch
            checked={allowed && status.auto}
            disabled={!allowed}
            aria-label={t('label')}
            onCheckedChange={(on) => void setAutoRates(on).catch((err) => failureToast(err, errorText(err)))}
          />
        )}
      </SettingsRow>
      {status?.lastUpdated && (
        <SettingsRow icon={Clock} label={t('lastUpdated')}>
          <span className="text-muted-foreground shrink-0 text-[13px] tabular-nums sm:text-[15px]">{when(status.lastUpdated)}</span>
        </SettingsRow>
      )}
      <SettingsRow
        icon={Sync}
        label={t('refresh')}
        hint={<span role="status">{lines.map((line) => <span key={line} className="block">{line}</span>)}</span>}
      >
        <Button
          variant="outline"
          size="sm"
          disabled={!allowed || running > 0}
          onClick={() => void refreshRatesNow().catch((err) => failureToast(err, errorText(err, { again: true })))}
        >
          {running > 0 ? t('refreshing') : t('refreshButton')}
        </Button>
      </SettingsRow>
    </SettingsSection>
  );
}
