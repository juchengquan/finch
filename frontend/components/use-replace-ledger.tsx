'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { isOverwriteWarning, type ImportResult, type OverwriteOptions } from '@/components/sqlite-backup-provider';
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
import type { ErrorWithI18n } from '@/lib/i18n-error';

/** What to tell the user when something about the ledger file failed. A refusal from
 *  the server (a backup finch can't import, a ledger it won't open) carries a message
 *  key; anything else shows its own text. */
export function useReasonOf(): (err: unknown, fallback: string) => string {
  const t = useTranslations();
  return (err, fallback) => {
    const coded = err as Partial<ErrorWithI18n> | undefined;
    if (coded?.code && t.has(coded.code)) return t(coded.code, coded.params);
    return err instanceof Error ? err.message : fallback;
  };
}

interface Replacement {
  /** Send it; with `confirmOverwrite` once the warning was answered. */
  send: (opts: OverwriteOptions) => Promise<ImportResult>;
  success: string;
  failure: string;
  /** Close the question that led here: it is answered, one way or the other. */
  onSettled: () => void;
}

/**
 * Replace the whole ledger file, from a backup or an import. When that would lose
 * changes the file doesn't have, the server refuses and says what they are (design
 * §7.4); `prompt` then asks once more before it is sent again. Draw `prompt` on the
 * page. On success the page loads again, over the new file.
 */
export function useReplaceLedger(): { busy: boolean; replace: (r: Replacement) => Promise<void>; prompt: ReactNode } {
  const t = useTranslations('settings.replace');
  const tCommon = useTranslations('common');
  const reasonOf = useReasonOf();
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState<{ message: string; replacement: Replacement } | null>(null);

  const run = async (replacement: Replacement, confirmOverwrite: boolean) => {
    setBusy(true);
    try {
      const result = await replacement.send({ confirmOverwrite });
      toast.success(replacement.success, {
        description: t('previousKept', { file: result.backupPath.split(/[\\/]/).pop() ?? '' }),
      });
      replacement.onSettled();
      setWarning(null);
      // The server dropped its cache on the swap and every page holds the old ledger.
      setTimeout(() => window.location.reload(), 800);
    } catch (err) {
      if (!confirmOverwrite && isOverwriteWarning(err)) {
        replacement.onSettled();
        setWarning({ message: reasonOf(err, ''), replacement });
        return;
      }
      setWarning(null);
      toast.error(reasonOf(err, replacement.failure));
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    replace: (replacement) => run(replacement, false),
    prompt: (
      <Dialog open={!!warning} onOpenChange={(o) => !o && !busy && setWarning(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('title')}</DialogTitle>
            <DialogDescription>{warning?.message}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>{tCommon('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={() => warning && void run(warning.replacement, true)} disabled={busy}>
              {busy ? t('busy') : t('confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
  };
}

export const formatBytes = (n: number): string => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
};
