'use client';

import { useTranslations } from 'next-intl';
import { Bell } from '@/components/icons';
import { useMoney } from '@/components/use-money';

/** Marks a transaction whose magnitude is unusually far from the merchant's
 *  historical mean. Surfaced inline next to the merchant name so users notice
 *  "wait, $89 at Bali Beach is 4× my usual tab" — catches both fraud and
 *  honest mistakes. Threshold + min-sample-count live in the anomalyScore
 *  selector; this is purely cosmetic. */
/** `mean` is in `currency` (the merchant's own), or the ledger base when absent. */
export function AnomalyBadge({ zScore, mean, currency }: { zScore: number; mean: number; currency?: string }) {
  const t = useTranslations('badges');
  const { native, fmt } = useMoney();
  const x = Math.round((zScore + Number.EPSILON) * 10) / 10;
  return (
    <span
      className="bg-warning/10 text-warning inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-[11px] leading-[18px]"
      title={t('unusualTitle', { multiplier: x.toFixed(1), mean: currency ? native(mean, currency) : fmt(mean) })}
    >
      <Bell size={9} />
      {t('unusual')}
    </span>
  );
}
