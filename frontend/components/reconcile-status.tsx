'use client';

import { useTranslations } from 'next-intl';
import { Check, Seal } from '@/components/icons';
import { cn } from '@/lib/utils';
import { useMoney } from '@/components/use-money';
import { useToday } from '@/components/use-today';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { reconcileAge } from '@/lib/reconcile';

/** The mark beside an account's name or balance: green once it has been reconciled,
 *  amber when that was too long ago, nothing when it never was. */
export function ReconcileSeal({ account }: { account: AccountRow }) {
  const t = useTranslations('reconcileStatus');
  const today = useToday();
  const age = today ? reconcileAge(account.lastReconciledAt, today) : null;
  if (!age) return null;
  const label = age.stale ? t('overdue') : t('reconciled');
  return (
    <span className={cn('inline-flex shrink-0', age.stale ? 'text-warning' : 'text-success')} title={label}>
      <Seal size={15} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Status line for the reconcile-to-statement checkpoint. Three states:
 *  - **Never reconciled** — muted "Never reconciled" hint.
 *  - **Recently reconciled** — success-tinted "✓ Reconciled to $X · 5 days ago".
 *  - **Stale** (see `reconcileAge`) — warning-tinted same line with "47 days ago".
 *
 *  The "edited since" amber state from the plan is not yet wired — it needs a
 *  transaction-level updated_at proxy we don't surface in the projected store
 *  yet; tracked as a follow-up. */
export function ReconcileStatus({ account }: { account: AccountRow }) {
  const t = useTranslations('reconcileStatus');
  const { native } = useMoney();
  const today = useToday();
  if (!account.lastReconciledAt) {
    return (
      <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[13px]">
        <Check size={11} />
        {t('never')}
      </span>
    );
  }
  const age = today ? reconcileAge(account.lastReconciledAt, today) : null;
  if (!age) return null;
  const { days, stale } = age;
  const balance = account.lastReconciledBalance ?? 0;
  const ago = days === 0 ? t('today') : days === 1 ? t('yesterday') : t('daysAgo', { count: days });
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-[13px]',
        stale ? 'text-warning' : 'text-success',
      )}
      title={t('title', { date: account.lastReconciledAt })}
    >
      <Check size={11} />
      {t('reconciledTo', { balance: native(balance, account.currency), when: ago })}
    </span>
  );
}
