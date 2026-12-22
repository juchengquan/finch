'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CategoryGlyph } from '@/components/category-glyph';
import { EmptyState } from '@/components/empty-state';
import { Doc, Download } from '@/components/icons';
import { sharePct } from '@/components/insights-cards';
import { useInsights } from '@/components/insights-panel';
import { useBackup } from '@/components/sqlite-backup-provider';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Card, ListCard, ListRow } from '@/components/ui/list-card';
import { PageHeader } from '@/components/ui/page-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLookups } from '@/components/use-lookups';
import { monthYear } from '@/lib/month-label';
import { spendingByCategory } from '@/lib/select';

/** The last day of a `YYYY-MM` month. */
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}`;
};

/** One month's spending, every category, with exports. On a wide screen the month and
 *  its total stand beside the list. */
export function InsightsBreakdown() {
  const t = useTranslations('insights.breakdown');
  const tInsights = useTranslations('insights');
  const locale = useLocale();
  const { transactions, ledgerId, month: thisMonth } = useInsights();
  const { catById } = useLookups();
  const { downloadCsv, downloadPdf } = useBackup();
  const [picked, setPicked] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // The months this ledger has something in, newest first.
  const months = useMemo(() => {
    const set = new Set<string>();
    for (const tx of transactions) if ((tx.ledgerId ?? 'personal') === ledgerId) set.add(tx.date.slice(0, 7));
    return [...set].sort().reverse();
  }, [transactions, ledgerId]);
  // The month the cards show, as long as nothing else is picked. A bill already entered
  // for next month must not open the page there.
  const month = [picked, thisMonth].find((m) => m && months.includes(m)) ?? months.find((m) => m < thisMonth) ?? months[0] ?? '';
  const { total, rows } = spendingByCategory(transactions, ledgerId, month);

  const exportAs = async (kind: 'CSV' | 'PDF') => {
    if (exporting) return;
    setExporting(true);
    try {
      if (kind === 'CSV') await downloadCsv({ ledgerId, month });
      else await downloadPdf({ ledgerId, from: `${month}-01`, to: lastDay(month), locale });
      toast.success(t('exportToast'), { description: `${monthYear(month, locale)} · ${kind}` });
    } catch (err) {
      toast.error(t('exportFailure'), { description: String((err as Error).message ?? err) });
    } finally {
      setExporting(false);
    }
  };

  if (!month) return <EmptyState title={tInsights('emptyTitle')} description={tInsights('insightsEmpty')} />;

  return (
    <div className="flex flex-col gap-4 md:grid md:grid-cols-[1fr_1.7fr] md:items-start md:gap-6">
      <Card>
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="text-muted-foreground text-[13px]">{t('monthLabel')}</span>
          <Select value={month} onValueChange={setPicked} items={Object.fromEntries(months.map((m) => [m, monthYear(m, locale)]))}>
            <SelectTrigger aria-label={t('monthLabel')} className="h-9 w-auto min-w-[110px] gap-1.5 rounded-full px-3 text-[13px] font-medium">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {months.map((m) => <SelectItem key={m} value={m}>{monthYear(m, locale)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <PageHeader
          label={tInsights('spent')}
          value={<Amount value={total} />}
          sublabel={t('categoriesCount', { count: rows.length })}
        />
        <div className="grid grid-cols-2 gap-2 md:grid-cols-1 lg:grid-cols-2">
          <Button variant="secondary" aria-disabled={exporting || undefined} onClick={() => exportAs('CSV')}>
            <Download /> {t('exportCsv')}
          </Button>
          <Button variant="secondary" aria-disabled={exporting || undefined} onClick={() => exportAs('PDF')}>
            <Doc /> {t('exportPdf')}
          </Button>
        </div>
      </Card>
      {rows.length === 0 ? (
        <EmptyState title={tInsights('noSpending', { period: monthYear(month, locale) })} />
      ) : (
        <ListCard role="list" aria-label={tInsights('cards.categoryBreakdown')}>
          {rows.map((r) => {
            const { name, color, icon } = catById(r.categoryId);
            return (
              <ListRow
                key={r.categoryId ?? ''}
                role="listitem"
                leading={<CategoryGlyph icon={icon} color={color} />}
                title={name}
                trailing={
                  <span className="flex shrink-0 items-baseline gap-3">
                    <span className="text-muted-foreground text-[13px] tabular-nums">{r.share === null ? tInsights('refunded') : sharePct(r.share)}</span>
                    <Amount value={r.spent} className="min-w-20 text-right text-[15px]" />
                  </span>
                }
              />
            );
          })}
        </ListCard>
      )}
    </div>
  );
}
