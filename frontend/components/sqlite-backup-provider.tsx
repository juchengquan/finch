'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useHydrated } from '@/components/use-hydrated';
import { ask, callApi, fetchDbInfo, responseError } from '@/lib/api-client';
import { retryDelays, useReach } from '@/lib/reach';
import { endAllSessions } from '@/lib/reconcile-session';
import type { DbAudit } from '@/shared/types/audit';
import type { BackupEntry, DbMetadata, ImportResult, OutsideCopy } from '@/shared/types/backups';

// The server owns the authoritative SQLite file (see backend/db/server.ts), synced
// on every change. This provider surfaces where that file lives, downloads a
// point-in-time copy, and drives import / on-disk-backup / restore operations
// from the Settings UI.

/** The overwrite warning's answer (design §7.4): replace the ledger anyway. */
export interface OverwriteOptions {
  confirmOverwrite?: boolean;
}

/** The codes of the server's overwrite warning: the import would lose changes. */
export const isOverwriteWarning = (err: unknown): boolean =>
  String((err as { code?: unknown } | null)?.code ?? '').startsWith('error.importOverwrite.');

/** The copy to iCloud Drive is a daily one. A Mac that was off then makes it at the next
 *  login, so one day missed says nothing yet. */
const COPY_IS_OLD_MS = 48 * 60 * 60 * 1000;

interface BackupContextValue {
  serverPath: string | null;
  audit: DbAudit | null;
  metadata: DbMetadata | null;
  /** Null until they were read. */
  backups: BackupEntry[] | null;
  /** When the last backup failed, ISO, or null. */
  backupFailedAt: string | null;
  /** The daily copy to iCloud Drive; null when no job reports one. `old` as it was when it
   *  was read: a page left open would call one old that has long been followed by newer ones. */
  outsideCopy: (OutsideCopy & { old: boolean }) | null;
  download: () => Promise<void>;
  downloadCsv: (scope?: { ledgerId?: string; month?: string }) => Promise<void>;
  /** A printable PDF report for one ledger over an inclusive date range,
   *  with its labels in the active UI locale. */
  downloadPdf: (scope: { ledgerId: string; from: string; to: string; locale: string }) => Promise<void>;
  /** `confirmOverwrite` once the user has seen the overwrite warning (a 409,
   *  error.importOverwrite.*) and chosen to replace the ledger anyway. */
  importFile: (file: File, opts?: OverwriteOptions) => Promise<ImportResult>;
  backupNow: () => Promise<{ path: string }>;
  refreshBackups: () => Promise<void>;
  restore: (name: string, opts?: OverwriteOptions) => Promise<ImportResult>;
  deleteBackup: (name: string) => Promise<void>;
  downloadBackup: (name: string) => Promise<void>;
  refreshMetadata: () => Promise<void>;
}

const noop = async () => {};

const BackupContext = createContext<BackupContextValue>({
  serverPath: null,
  audit: null,
  metadata: null,
  backups: null,
  backupFailedAt: null,
  outsideCopy: null,
  download: noop,
  downloadCsv: noop,
  downloadPdf: noop,
  importFile: async () => ({ ok: true, metadata: {} as DbMetadata, backupPath: '' }),
  backupNow: async () => ({ path: '' }),
  refreshBackups: noop,
  restore: async () => ({ ok: true, metadata: {} as DbMetadata, backupPath: '' }),
  deleteBackup: noop,
  downloadBackup: noop,
  refreshMetadata: noop,
});

export function useBackup(): BackupContextValue {
  return useContext(BackupContext);
}

export function SqliteBackupProvider({ children }: { children: React.ReactNode }) {
  const [serverPath, setServerPath] = useState<string | null>(null);
  const [audit, setAudit] = useState<DbAudit | null>(null);
  const [metadata, setMetadata] = useState<DbMetadata | null>(null);
  const [backups, setBackups] = useState<BackupEntry[] | null>(null);
  const [backupFailedAt, setBackupFailedAt] = useState<string | null>(null);
  const [outsideCopy, setOutsideCopy] = useState<BackupContextValue['outsideCopy']>(null);

  // What failed is read again: once the server can be reached, when a ledger arrives, and
  // after a fault of the server's own (5xx: it was stopping, say) with the growing pauses of
  // any read. A ledger that finch refuses is not asked about over and over.
  const unread = useRef(new Set<() => Promise<void>>());
  const nextTry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const faults = useRef(0);
  /** Taken off the screen, nothing is asked again, also not for a read still on its way. */
  const mounted = useRef(false);
  const wanted = useCallback(() => mounted.current, []);
  const readUnread = useCallback(() => {
    clearTimeout(nextTry.current);
    nextTry.current = undefined;
    for (const again of [...unread.current]) void again();
  }, []);
  const reading = useCallback(async (again: () => Promise<void>, read: () => Promise<void>) => {
    unread.current.delete(again);
    try {
      await read();
      if (unread.current.size === 0) faults.current = 0;
    } catch (err) {
      unread.current.add(again);
      console.error('Could not read about the ledger file', err);
      const pause = retryDelays[Math.min(faults.current, retryDelays.length - 1)];
      if (((err as { status?: number }).status ?? 0) < 500 || pause === undefined || nextTry.current !== undefined || !mounted.current) return;
      faults.current += 1;
      nextTry.current = setTimeout(readUnread, pause);
    }
  }, [readUnread]);

  const refreshInfo = useCallback(function again(): Promise<void> {
    return reading(again, async () => {
      const info = await fetchDbInfo({ wanted });
      setServerPath(info.path);
      setAudit(info.audit);
    });
  }, [reading, wanted]);

  const refreshMetadata = useCallback(function again(): Promise<void> {
    return reading(again, async () => {
      setMetadata(await (await ask('GET /api/export/metadata', { wanted })).json());
    });
  }, [reading, wanted]);

  const refreshBackups = useCallback(function again(): Promise<void> {
    return reading(again, async () => {
      const data = await (await ask('GET /api/backups', { wanted })).json();
      setBackups(data.backups);
      setBackupFailedAt(data.failedAt);
      const copy = data.outsideCopy; // none from a backend from before it
      setOutsideCopy(copy ? { ...copy, old: !!copy.lastGoodAt && Date.now() - Date.parse(copy.lastGoodAt) > COPY_IS_OLD_MS } : null);
    });
  }, [reading, wanted]);

  useEffect(() => {
    mounted.current = true; // here, as an effect can run again after its clean-up
    void refreshInfo();
    void refreshMetadata();
    void refreshBackups();
    const stop = useReach.subscribe(({ away }, before) => { if (before.away && !away) readUnread(); });
    return () => {
      mounted.current = false;
      stop();
      clearTimeout(nextTry.current);
      nextTry.current = undefined;
    };
  }, [refreshInfo, refreshMetadata, refreshBackups, readUnread]);
  const hydrated = useHydrated();
  useEffect(() => { if (hydrated) readUnread(); }, [hydrated, readUnread]);

  // Always pack: DB + receipts + manifest. The server route still supports
  // the bare-DB path via the `withAttachments=0` query for any external
  // tooling, but the in-app download is standardised on `.finch`.
  const download = useCallback(async () => {
    const res = await callApi('GET /api/export', { query: { withAttachments: '1' } });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/download');
    const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/-(\d{3})Z$/, 'Z');
    downloadBytes(bytes, `finch-${ts}.finch`, 'application/zip');
  }, []);

  // Optional scope narrows the export to one ledger and/or month; omitted = the
  // full all-ledgers dump. The filename mirrors the server's scoped name.
  const downloadCsv = useCallback(async (scope?: { ledgerId?: string; month?: string }) => {
    const res = await callApi('GET /api/export/transactions', { query: { ledger: scope?.ledgerId, month: scope?.month } });
    if (!res.ok) throw new Error(`CSV export failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/download');
    const suffix = [scope?.ledgerId, scope?.month].filter(Boolean).join('-');
    downloadBytes(bytes, suffix ? `finch-transactions-${suffix}.csv` : 'finch-transactions.csv', 'text/csv;charset=utf-8');
  }, []);

  // The PDF report is per-ledger (its summary adds up in one base currency),
  // over an inclusive date range.
  const downloadPdf = useCallback(async (scope: { ledgerId: string; from: string; to: string; locale: string }) => {
    const { ledgerId: ledger, from, to, locale } = scope;
    const res = await callApi('GET /api/export/report', { query: { ledger, from, to, locale } });
    if (!res.ok) throw new Error(`PDF export failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/download');
    const suffix = [scope.ledgerId, scope.from || 'all', scope.to || 'all'].filter(Boolean).join('-');
    downloadBytes(bytes, `finch-report-${suffix}.pdf`, 'application/pdf');
  }, []);

  const importFile = useCallback(
    async (file: File, opts?: OverwriteOptions): Promise<ImportResult> => {
      const res = await callApi('POST /api/import', { form: { file, confirmOverwrite: opts?.confirmOverwrite ? 'true' : undefined } });
      if (!res.ok) throw await responseError(res, `Import failed (${res.status})`);
      endAllSessions();
      const data = await res.json();
      await Promise.all([refreshMetadata(), refreshBackups()]);
      return data;
    },
    [refreshMetadata, refreshBackups],
  );

  const backupNow = useCallback(async (): Promise<{ path: string }> => {
    const res = await callApi('POST /api/backups', { body: { force: true } });
    if (!res.ok) throw await responseError(res, `Backup failed (${res.status})`);
    const { path } = await res.json();
    await refreshBackups();
    return { path };
  }, [refreshBackups]);

  const restore = useCallback(
    async (name: string, opts?: OverwriteOptions): Promise<ImportResult> => {
      const res = await callApi('POST /api/restore-backup', { body: opts?.confirmOverwrite ? { name, confirmOverwrite: true } : { name } });
      if (!res.ok) throw await responseError(res, `Restore failed (${res.status})`);
      endAllSessions();
      const data = await res.json();
      await Promise.all([refreshMetadata(), refreshBackups()]);
      return data;
    },
    [refreshMetadata, refreshBackups],
  );

  const deleteBackup = useCallback(async (name: string) => {
    const res = await callApi('DELETE /api/backups/[name]', { params: { name } });
    // Also after a refusal: it is gone already, and the list is old.
    await refreshBackups();
    if (!res.ok) throw await responseError(res, `Delete failed (${res.status})`);
  }, [refreshBackups]);

  const downloadBackup = useCallback(async (name: string) => {
    const res = await callApi('GET /api/backups/[name]', { params: { name } });
    if (!res.ok) throw await responseError(res, `Download failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/download');
    // As the server names it: without ".bak" it can be imported.
    downloadBytes(bytes, name.replace(/\.bak$/, ''), 'application/octet-stream');
  }, []);

  return (
    <BackupContext.Provider
      value={{
        serverPath,
        audit,
        metadata,
        backups,
        backupFailedAt,
        outsideCopy,
        download,
        downloadCsv,
        downloadPdf,
        importFile,
        backupNow,
        refreshBackups,
        restore,
        deleteBackup,
        downloadBackup,
        refreshMetadata,
      }}
    >
      {children}
    </BackupContext.Provider>
  );
}
