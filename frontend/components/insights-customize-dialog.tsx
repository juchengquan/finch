'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { SortableList } from '@/components/sortable-list';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import type { useInsightsLayout } from '@/components/use-insights-layout';

/** Which cards Insights shows, and their order. The page behind changes with every
 *  switch and move; there is nothing to save. */
export function InsightsCustomizeDialog({
  open,
  onOpenChange,
  insights: { layout, isDefault, setShown, move, reset },
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  insights: ReturnType<typeof useInsightsLayout>;
}) {
  const t = useTranslations('insights');
  const tCommon = useTranslations('common');
  const items = useMemo(() => layout.order.map((id) => ({ id, name: t(`cards.${id}`) })), [layout.order, t]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-md">
        <DialogHeader className="px-5 pt-5 pb-3 text-left">
          <DialogTitle>{t('customize.title')}</DialogTitle>
          <DialogDescription>{t('customize.description')}</DialogDescription>
        </DialogHeader>
        <div className="border-border overflow-x-hidden overflow-y-auto border-y">
          <SortableList
            items={items}
            onMove={move}
            dimmed={(id) => layout.hidden.has(id)}
            control={(id) => (
              <Switch
                aria-label={t('customize.show', { card: t(`cards.${id}`) })}
                checked={!layout.hidden.has(id)}
                onCheckedChange={(shown) => setShown(id, shown)}
              />
            )}
          />
        </div>
        <DialogFooter className="flex-row justify-between px-5 py-3 sm:justify-between">
          {/* Not `disabled`, which would drop the focus as it does its work. */}
          <Button
            variant="ghost"
            className="aria-disabled:cursor-default aria-disabled:opacity-50"
            aria-disabled={isDefault || undefined}
            onClick={() => { if (!isDefault) reset(); }}
          >
            {t('customize.reset')}
          </Button>
          <DialogClose asChild>
            <Button>{tCommon('done')}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
