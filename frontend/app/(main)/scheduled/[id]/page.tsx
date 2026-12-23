'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CategoryGlyph } from '@/components/category-glyph';
import { DETAIL_WIDTH, DetailHeader } from '@/components/detail-header';
import { Calendar, Dots } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { useScheduled } from '@/components/scheduled-provider';
import { DateActions, ScheduledAmount, ScheduledMenu, StateWord } from '@/components/scheduled-row';
import { Button } from '@/components/ui/button';
import { HeaderButton } from '@/components/ui/header-button';
import { Card, ListCard, ListRow } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useFollowLedger } from '@/components/use-follow-ledger';
import { useHydrated } from '@/components/use-hydrated';
import { useLookups } from '@/components/use-lookups';
import { useMoney } from '@/components/use-money';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { amountKindFor } from '@/lib/amount';
import { postBlock, scheduledItem, whenDue } from '@/lib/scheduled';
import { startFieldsFromTemplate } from '@/lib/scheduled-start';
import { activeSkips, upcomingOccurrences } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { cn } from '@/lib/utils';

export default function ScheduledDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const hydrated = useHydrated();
  const { today } = useScheduled();
  const template = useFinanceStore((s) => s.scheduled.find((item) => item.id === id));
  const ledgerReady = useFollowLedger(template && { id, ledgerId: template.ledgerId ?? 'personal' }, '/scheduled');

  // An item deleted while it is open, here or on another device, closes. One that was
  // never there is a stale link, and says so.
  const [shownId, setShownId] = useState<string | null>(null);
  if (hydrated && template && shownId !== id) setShownId(id);
  const deleted = !template && shownId === id;
  useEffect(() => {
    if (deleted) router.replace('/scheduled');
  }, [deleted, router]);

  if (deleted) return null;
  if (!hydrated || !today || (template && !ledgerReady)) {
    return (
      <MobilePage header={<DetailHeader title={template?.name ?? ''} backHref="/scheduled" />}>
        <PageSkeleton rows={4} />
      </MobilePage>
    );
  }
  return template ? <ScheduledDetail template={template} today={today} /> : <ScheduledNotFound />;
}

function ScheduledNotFound() {
  const t = useTranslations('scheduled.detail');
  const router = useRouter();
  return (
    <MobilePage header={<DetailHeader title={t('notFoundTitle')} backHref="/scheduled" />}>
      <PageBody className={cn(DETAIL_WIDTH, 'pt-4')}>
        <Card className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <Calendar size={28} aria-hidden />
          <p className="text-muted-foreground text-sm">{t('notFound')}</p>
          <Button variant="outline" onClick={() => router.push('/scheduled')}>{t('back')}</Button>
        </Card>
      </PageBody>
    </MobilePage>
  );
}

/** A titled card of names and values; a value that isn't there leaves its row out. */
function Facts({ title, rows }: { title: string; rows: [label: string, value: ReactNode][] }) {
  return (
    <section>
      <SectionHeader title={title} />
      <ListCard>
        {rows.filter(([, value]) => value).map(([label, value]) => (
          <ListRow key={label} className="min-h-11" title={label} trailing={<span className="text-muted-foreground min-w-0 max-w-[60%] text-right text-[15px] break-words">{value}</span>} />
        ))}
      </ListCard>
    </section>
  );
}

const WHEN_DUE = { auto: 'detail.whenDueAuto', confirm: 'detail.whenDueConfirm', byHand: 'detail.whenDueByHand' } as const;

function ScheduledDetail({ template, today }: { template: ScheduledTemplate; today: string }) {
  const t = useTranslations('scheduled');
  const tForm = useTranslations('scheduled.form');
  const words = useScheduledWords();
  const { native } = useMoney();
  const { catById, acctById } = useLookups();
  const { context, currencyOf } = useScheduled();
  const item = scheduledItem(template, context);
  const skips = context.skips[template.id];
  const upcoming = upcomingOccurrences(template, context.posted, skips, today);
  const skipped = activeSkips(template, context.posted, skips);
  const currency = currencyOf(template);
  const category = template.category ? catById(template.category) : null;
  const start = startFieldsFromTemplate(template);
  const { due } = item;
  const block = postBlock(template);
  const isTransfer = template.type === 'transfer';
  const title = (
    <span className={cn('inline-block truncate first-letter:uppercase', due?.overdue && 'text-destructive')}>{words.next(item)}</span>
  );
  const weekly = template.frequency === 'weekly' || template.frequency === 'biweekly';

  return (
    <MobilePage
      header={
        <DetailHeader
          title={template.name}
          caption={title}
          backHref="/scheduled"
          actions={
            <ScheduledMenu
              item={item}
              trigger={<HeaderButton aria-label={t('itemAria', { name: template.name })}><Dots size={18} /></HeaderButton>}
            />
          }
        />
      }
    >
      <PageBody className={cn(DETAIL_WIDTH, 'flex flex-col gap-5 pt-4')}>
        <Card className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex max-w-full shrink-0 grow items-center gap-3">
            <CategoryGlyph icon={category?.icon} color={category?.color} kind={amountKindFor(template.type, 0)} size={24} />
            <div className="min-w-0">
              <div className="text-[22px] leading-7 font-semibold whitespace-nowrap"><ScheduledAmount template={template} currency={currency} /></div>
              <div className="text-[13px]">{title}</div>
            </div>
          </div>
          {due && <div className="flex flex-wrap gap-2"><DateActions template={template} date={due.date} state="upcoming" /></div>}
          {due && (block || template.amount == null) && (
            <p className="text-muted-foreground w-full text-[13px]">{t(block ? `blocked.${block}` : 'enterAmount')}</p>
          )}
          {item.pending.length > 0 && (
            <p className="text-warning w-full text-[13px]">{t('detail.toConfirm', { dates: item.pending.map(words.day).join(', ') })}</p>
          )}
          {item.refused.length > 0 && (
            <p className="text-warning w-full text-[13px]">{t('refused', { dates: words.days(item.refused) })}</p>
          )}
        </Card>

        <section>
          <SectionHeader title={t('detail.occurrences')} />
          <ListCard>
            {upcoming.length === 0 && <div className="text-muted-foreground p-4 text-center text-sm">{t('detail.noOccurrences')}</div>}
            {upcoming.map(({ date, status }) => {
              const state = status === 'upcoming' && date < today ? 'overdue' : status;
              return (
                <ListRow
                  key={date}
                  className="min-h-11"
                  title={words.day(date)}
                  trailing={
                    <span className="flex items-center gap-2">
                      <span className="text-muted-foreground text-[13px]"><StateWord state={state} /></span>
                      <DateActions template={template} date={date} state={state} small noPost />
                    </span>
                  }
                />
              );
            })}
          </ListCard>
        </section>

        {skipped.length > 0 && (
          <section>
            <SectionHeader title={t('detail.skipped')} />
            <ListCard>
              {skipped.map((date) => (
                <ListRow
                  key={date}
                  className="min-h-11"
                  title={<span className="text-muted-foreground line-through">{words.day(date)}</span>}
                  trailing={<DateActions template={template} date={date} state="skipped" small />}
                />
              ))}
            </ListCard>
          </section>
        )}

        <Facts
          title={t('detail.schedule')}
          rows={[
            [t('detail.frequency'), <span key="f" className="inline-block first-letter:uppercase">{words.frequency(template.frequency)}</span>],
            [t('detail.dayOfMonth'), template.frequency === 'monthly' && template.dayOfMonth],
            [t('detail.weekday'), weekly && template.weekDay != null && words.weekday(template.weekDay, 'long')],
            [t('detail.starts'), start.startDate && [words.day(start.startDate), start.startTime].filter(Boolean).join(' · ')],
            [t('detail.ends'), template.endDate && words.day(template.endDate)],
            [t('detail.repeats'), template.maxExecutions != null && t('detail.repeatsValue', { count: template.maxExecutions })],
            [t('detail.installments'), template.installmentTotal != null && t('detail.installmentsValue', { paid: template.installmentPaid ?? 0, total: template.installmentTotal })],
            [t('detail.whenDue'), t(WHEN_DUE[whenDue(template)])],
          ]}
        />

        <Facts
          title={t('detail.postsTo')}
          rows={[
            [t('detail.from'), isTransfer && acctById(template.fromAccountId).name],
            [isTransfer ? t('detail.to') : t('detail.account'), acctById(template.accountId).name || template.account],
            [tForm('splits'), template.splits?.map((split, i) => (
              <span key={i} className="block">
                {t('detail.split', { account: split.account, share: split.abs != null ? native(split.abs, currency) : `${split.pct}%` })}
              </span>
            ))],
            [t('detail.category'), category?.name],
            [t('detail.description'), template.description],
          ]}
        />
      </PageBody>
    </MobilePage>
  );
}
