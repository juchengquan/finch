'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { MonthCalendar, WholeMonthButton } from '@/components/month-calendar';
import { useScheduled } from '@/components/scheduled-provider';
import { ScheduledRow } from '@/components/scheduled-row';
import { ListCard } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { useMoney } from '@/components/use-money';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { monthCash, monthOccurrences } from '@/lib/scheduled';
import { useFinanceStore } from '@/lib/store';

/** A month with the money scheduled on each day, then the dates themselves: the whole
 *  month's by day, or the picked day's. */
export function ScheduledCalendar() {
  const t = useTranslations('scheduled.calendar');
  const words = useScheduledWords();
  const { base } = useMoney();
  const { today, items, context, month, setMonth, day: picked, setDay } = useScheduled();
  const accounts = useFinanceStore((s) => s.accounts);
  const rates = useFinanceStore((s) => s.exchangeRates);

  const occurrences = useMemo(() => monthOccurrences(items.map((i) => i.template), month, context), [items, month, context]);
  const cash = useMemo(() => monthCash(occurrences, base, { accounts, rates }), [occurrences, base, accounts, rates]);

  const about = (date: string) => {
    const all = occurrences.filter((o) => o.date === date);
    const skipped = all.filter((o) => o.state === 'skipped').length;
    return { count: t('dayItems', { count: all.length - skipped }), more: skipped > 0 && t('daySkipped', { count: skipped }) };
  };

  const shown = picked ? [picked] : [...new Set(occurrences.map((o) => o.date))];
  return (
    <div data-slot="scheduled-calendar" className="flex flex-col gap-5">
      <MonthCalendar
        place={{ month, setMonth, day: picked, setDay }}
        today={today}
        days={cash.days}
        moneyIn={cash.moneyIn}
        moneyOut={cash.moneyOut}
        labels={{ in: t('in'), out: t('out') }}
        about={about}
        note={cash.unrated.length > 0 && (
          <p className="text-warning px-1.5 pb-3 text-[13px]">{t('unrated', { names: cash.unrated.map((u) => `${u.name} (${u.currency})`).join(', ') })}</p>
        )}
      />

      {shown.length === 0 && <EmptyState size="sm" title={t('nothingInMonth')} />}
      {shown.map((date) => {
        const rows = occurrences.filter((o) => o.date === date);
        return (
          <section key={date} data-slot="scheduled-day">
            <SectionHeader title={words.dayInMonth(date)} action={picked && <WholeMonthButton onPress={() => setDay(null)} />} />
            {rows.length === 0 ? <EmptyState size="sm" title={t('nothingOnDay')} /> : (
              <ListCard>
                {rows.map((o) => <ScheduledRow key={o.template.id} item={items.find((i) => i.template.id === o.template.id)!} occurrence={o} />)}
              </ListCard>
            )}
          </section>
        );
      })}
    </div>
  );
}
