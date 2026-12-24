'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { failureToast } from '@/components/failure-toast';
import { isOverwriteWarning, type OverwriteOptions } from '@/components/sqlite-backup-provider';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { ErrorWithI18n } from '@/shared/i18n-error';
import type { ImportResult } from '@/shared/types/backups';

/** What to tell the user when something about the ledger file failed. A refusal from
 *  the server (a backup finch can't import, a ledger it won't open) carries a message
 *  key; anything else shows its own text. Without an answer a `write` (an import, a restore, a
 *  backup made or deleted) may have been done, so it says to check first; a `read` (a
 *  download) can just be tried again. */
export function useReasonOf(): (err: unknown, fallback: string, what: 'read' | 'write') => string {
  const t = useTranslations();
  return (err, fallback, what) => {
    const coded = err as Partial<ErrorWithI18n> | undefined;
    if (coded?.code && t.has(coded.code)) return t(coded.code, coded.params);
    if (err instanceof TypeError) return t(what === 'write' ? 'error.checkFirst' : 'error.noAnswer');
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
        setWarning({ message: reasonOf(err, '', 'write'), replacement });
        return;
      }
      setWarning(null);
      failureToast(err, reasonOf(err, replacement.failure, 'write'));
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    replace: (replacement) => run(replacement, false),
    prompt: (
      <ConfirmDialog
        open={!!warning}
        onOpenChange={(o) => !o && setWarning(null)}
        title={t('title')}
        description={warning?.message}
        confirmLabel={busy ? t('busy') : t('confirm')}
        onConfirm={() => warning && void run(warning.replacement, true)}
        destructive
        busy={busy}
      />
    ),
  };
}

export const formatBytes = (n: number): string => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
};
