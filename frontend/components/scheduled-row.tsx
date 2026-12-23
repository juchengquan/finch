'use client';

import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { CategoryGlyph } from '@/components/category-glyph';
import { CircleCheck, Clock, Dots, Edit, SkipForward, Trash, Undo } from '@/components/icons';
import { useScheduledForm } from '@/components/scheduled-form-dialog';
import { useScheduled } from '@/components/scheduled-provider';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { MoneyRow, RowDetails } from '@/components/ui/money-row';
import { useLookups } from '@/components/use-lookups';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { amountKindFor } from '@/lib/amount';
import { isOpen, postBlock, postsFromForm, type Occurrence, type OccurrenceState, type ScheduledItem } from '@/lib/scheduled';
import { startFieldsFromTemplate } from '@/lib/scheduled-start';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { noRepeat } from '@/lib/no-repeat';
import { cn } from '@/lib/utils';

/** The dates an item's actions would act on: one date's own, or for the whole item the
 *  one it is next due (and the latest skip). Null for what can't be done. */
function actionDates(item: ScheduledItem, occurrence?: Occurrence) {
  const open = occurrence ? (isOpen(occurrence.state) ? occurrence.date : null) : item.due?.date ?? null;
  return {
    open,
    post: postBlock(item.template) ? null : open,
    unskip: occurrence ? (occurrence.state === 'skipped' ? occurrence.date : null) : item.lastSkip,
  };
}

const ACTION_ICON = { post: CircleCheck, change: Edit, skip: SkipForward, unskip: Undo };

/** Post as it is, or change something first. Without an amount Post opens the form too, so
 *  there is nothing to choose. */
const canChange = (template: ScheduledTemplate) => template.amount != null && postsFromForm(template);

/** Skip and Post, or Unskip, for the one date shown beside them. `iconOnly` in a row,
 *  where words would cover that date; changing before posting is in its ⋯ menu then. */
export function DateActions({ template, date, state, small, iconOnly, noPost }: {
  template: ScheduledTemplate;
  date: string;
  state: OccurrenceState;
  small?: boolean;
  iconOnly?: boolean;
  noPost?: boolean;
}) {
  const t = useTranslations('scheduled.actions');
  const words = useScheduledWords();
  const { post, change, skip, unskip, isBusy } = useScheduled();
  const actions = [
    ...(isOpen(state) ? [['skip', skip] as const] : []),
    ...(isOpen(state) && !noPost && !iconOnly && canChange(template) ? [['change', change] as const] : []),
    ...(isOpen(state) && !noPost && !postBlock(template) ? [['post', post] as const] : []),
    ...(state === 'skipped' ? [['unskip', unskip] as const] : []),
  ];
  return actions.map(([key, act]) => {
    const label = t(`${key}Aria`, { name: template.name, date: words.day(date) });
    const Icon = ACTION_ICON[key];
    return (
      <Button
        key={key}
        variant="outline"
        size="sm"
        aria-label={label}
        title={label}
        // Not `disabled`: that would take the focus away in the middle of it.
        aria-disabled={isBusy(template.id) || undefined}
        className={cn('aria-disabled:opacity-60', small && 'h-6 px-2 text-xs', iconOnly && 'size-6 rounded-full p-0 has-[>svg]:px-0')}
        onKeyDown={noRepeat}
        onClick={() => act(template, date)}
      >
        {iconOnly ? <Icon className="size-3.5" /> : t(key)}
      </Button>
    );
  });
}

/** Everything that can be done with an item, or with one date of it: the row's ⋯ menu
 *  and the one on its page. Post, Change, Skip and Unskip name the date they act on. */
export function ScheduledMenu({ item, occurrence, trigger }: { item: ScheduledItem; occurrence?: Occurrence; trigger?: ReactElement }) {
  const { template } = item;
  const t = useTranslations('scheduled');
  const tCommon = useTranslations('common');
  const words = useScheduledWords();
  const { openEdit } = useScheduledForm();
  const { post, change, skip, unskip, remove, isBusy } = useScheduled();
  const dates = actionDates(item, occurrence);
  const block = postBlock(template);
  const busy = isBusy(template.id);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button variant="ghost" size="icon" className="text-muted-foreground size-8 shrink-0 rounded-full" aria-label={t('itemAria', { name: template.name })}>
            <Dots size={16} />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-64">
        <DropdownMenuItem onClick={() => openEdit(template)}><Edit size={14} />{tCommon('edit')}</DropdownMenuItem>
        {dates.open && (
          <DropdownMenuItem disabled={!dates.post || busy} onClick={() => post(template, dates.open!)}>
            <CircleCheck size={14} />
            <span>
              {t('actions.postDate', { date: words.day(dates.open) })}
              {(block || template.amount == null) && <span className="block text-xs">{t(block ? `blocked.${block}` : 'enterAmount')}</span>}
            </span>
          </DropdownMenuItem>
        )}
        {dates.open && canChange(template) && (
          <DropdownMenuItem disabled={busy} onClick={() => change(template, dates.open!)}>
            <Edit size={14} />{t('actions.changeDate', { date: words.day(dates.open) })}
          </DropdownMenuItem>
        )}
        {dates.open && (
          <DropdownMenuItem disabled={busy} onClick={() => skip(template, dates.open!)}>
            <SkipForward size={14} />{t('actions.skipDate', { date: words.day(dates.open) })}
          </DropdownMenuItem>
        )}
        {dates.unskip && (
          <DropdownMenuItem disabled={busy} onClick={() => unskip(template, dates.unskip!)}>
            <Undo size={14} />{t('actions.unskipDate', { date: words.day(dates.unskip) })}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => remove(template)}><Trash size={14} />{tCommon('delete')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** An item's amount in its account's currency, or the word for one that varies. The
 *  stored amount has no sign: the type gives it, and a transfer has none. */
export function ScheduledAmount({ template: { type, amount }, currency, className }: { template: ScheduledTemplate; currency: string; className?: string }) {
  const t = useTranslations('scheduled.row');
  if (amount == null) return <span className="text-muted-foreground text-[13px] font-normal">{t('variable')}</span>;
  return <Amount value={type === 'expense' ? -Math.abs(amount) : Math.abs(amount)} currency={currency} className={className} />;
}

/** "Upcoming", "Overdue": the state of one date. Lapsed has no word, as on iOS. */
export function StateWord({ state }: { state: OccurrenceState }) {
  const t = useTranslations('badges');
  if (state === 'lapsed') return null;
  return (
    <span data-slot="row-status" className={cn(state === 'pending' && 'text-warning', state === 'overdue' && 'text-destructive')}>{t(state)}</span>
  );
}

/**
 * One row about a scheduled item. In the list it speaks for the whole item: how often,
 * and when next. With `occurrence`, under a day of the calendar, for that date alone.
 */
export function ScheduledRow({ item, occurrence, current }: { item: ScheduledItem; occurrence?: Occurrence; current?: boolean }) {
  const { template, due } = item;
  const t = useTranslations('scheduled.row');
  const tBadges = useTranslations('badges');
  const words = useScheduledWords();
  const { catById, acctById } = useLookups();
  const { currencyOf } = useScheduled();
  const category = template.category ? catById(template.category) : null;
  const kind = amountKindFor(template.type, template.amount ?? 0);
  const frequency = <span className="inline-block first-letter:uppercase">{words.frequency(template.frequency)}</span>;
  const time = startFieldsFromTemplate(template).startTime;
  const { installmentTotal: total, installmentPaid: paid = 0 } = template;
  const actions = occurrence ?? (due && { date: due.date, state: 'upcoming' as const });
  return (
    <MoneyRow
      href={`/scheduled/${template.id}`}
      current={current}
      leading={<CategoryGlyph icon={category?.icon} color={category?.color} kind={kind} />}
      title={template.name}
      badges={
        <>
          {!occurrence && item.pending.length > 0 && (
            <span className="text-warning inline-flex shrink-0" title={tBadges('pending')}>
              <Clock size={13} aria-hidden />
              <span className="sr-only">{tBadges('pending')}</span>
            </span>
          )}
          {template.autoPost ? (
            // The first to go where the name needs the room: it wraps out of sight.
            <span className="flex h-[18px] min-w-0 shrink-[1000] flex-wrap overflow-hidden">
              <span aria-hidden className="h-[18px] w-px" />
              <Badge>{t('autoChip')}</Badge>
            </span>
          ) : null}
          {total != null && <Badge variant={paid >= total ? 'success' : 'default'}>{paid}/{total}</Badge>}
        </>
      }
      subtitle={occurrence ? (
        <RowDetails
          lines={2}
          when={<>{occurrence.state !== 'lapsed' && <><StateWord state={occurrence.state} /> · </>}{frequency}{time && ` · ${time}`}</>}
          account={acctById(template.accountId).name || template.account}
        />
      ) : (
        <RowDetails
          lines={3}
          name={frequency}
          when={<span className={cn(due?.overdue && 'text-destructive')}>{words.next(item)}</span>}
          note={item.skipping.length > 0 && t('skipping', { dates: item.skipping.map(words.day).join(', ') })}
        />
      )}
      amount={
        <ScheduledAmount
          template={template}
          currency={currencyOf(template)}
          className={cn(occurrence?.state === 'skipped' && 'text-muted-foreground line-through')}
        />
      }
      stripe={kind}
      hoverActions={actions && (isOpen(actions.state) || actions.state === 'skipped') ? <DateActions template={template} date={actions.date} state={actions.state} iconOnly /> : undefined}
      trailing={<ScheduledMenu item={item} occurrence={occurrence} />}
    />
  );
}
