'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, fetchDbInfo, responseError } from '@/lib/api-client';
import { endAllSessions } from '@/lib/reconcile-session';
import type { DbAudit } from '../lib/db/core/entries';

// The server owns the authoritative SQLite file (see lib/db/server.ts), synced
// on every change. This provider surfaces where that file lives, downloads a
// point-in-time copy, and drives import / on-disk-backup / restore operations
// from the Settings UI.

export interface DbMetadataView {
  appName: string;
  schemaVersion: string;
  appVersion: string;
  createdAt: string;
  updatedAt: string;
  exportedAt: string | null;
  exportedFrom: string | null;
  rowCounts: Record<string, number> | null;
  checksum: string | null;
}

export interface BackupEntry {
  path: string;
  name: string;
  size: number;
  createdAt: string;
  /** A copy kept of a ledger finch couldn't open, before it was replaced:
   *  never pruned, restorable, deleted only by hand. */
  kept: boolean;
}

/** The overwrite warning's answer (design §7.4): replace the ledger anyway. */
export interface OverwriteOptions {
  confirmOverwrite?: boolean;
}

/** The codes of the server's overwrite warning: the import would lose changes. */
export const isOverwriteWarning = (err: unknown): boolean =>
  String((err as { code?: unknown } | null)?.code ?? '').startsWith('error.importOverwrite.');

export interface ImportResult {
  ok: true;
  metadata: DbMetadataView;
  backupPath: string;
}

interface BackupContextValue {
  serverPath: string | null;
  audit: DbAudit | null;
  metadata: DbMetadataView | null;
  backups: BackupEntry[];
  /** When the last backup failed, ISO, or null. */
  backupFailedAt: string | null;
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
  backups: [],
  backupFailedAt: null,
  download: noop,
  downloadCsv: noop,
  downloadPdf: noop,
  importFile: async () => ({ ok: true, metadata: {} as DbMetadataView, backupPath: '' }),
  backupNow: async () => ({ path: '' }),
  refreshBackups: noop,
  restore: async () => ({ ok: true, metadata: {} as DbMetadataView, backupPath: '' }),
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
  const [metadata, setMetadata] = useState<DbMetadataView | null>(null);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [backupFailedAt, setBackupFailedAt] = useState<string | null>(null);

  const refreshMetadata = useCallback(async () => {
    try {
      const res = await apiFetch(`export/metadata`);
      if (!res.ok) return;
      const data = (await res.json()) as DbMetadataView;
      setMetadata(data);
    } catch (err) {
      console.error('Could not read export metadata', err);
    }
  }, []);

  const refreshBackups = useCallback(async () => {
    try {
      const res = await apiFetch(`backups`);
      if (!res.ok) return;
      const data = (await res.json()) as { backups: BackupEntry[]; failedAt?: string | null };
      setBackups(data.backups);
      setBackupFailedAt(data.failedAt ?? null);
    } catch (err) {
      console.error('Could not list backups', err);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchDbInfo()
      .then((info) => {
        if (!cancelled) {
          setServerPath(info.path);
          setAudit(info.audit);
        }
      })
      .catch((err) => console.error('Could not read db info', err));
    void apiFetch(`export/metadata`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) setMetadata(data as DbMetadataView);
      })
      .catch((err) => console.error('Could not read export metadata', err));
    void apiFetch(`backups`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) setBackups((data as { backups: BackupEntry[] }).backups);
      })
      .catch((err) => console.error('Could not list backups', err));
    return () => {
      cancelled = true;
    };
  }, []);

  // Always pack: DB + receipts + manifest. The server route still supports
  // the bare-DB path via the `withAttachments=0` query for any external
  // tooling, but the in-app download is standardised on `.finch`.
  const download = useCallback(async () => {
    const res = await apiFetch(`export?withAttachments=1`);
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/db/core/storage');
    const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/-(\d{3})Z$/, 'Z');
    downloadBytes(bytes, `finch-${ts}.finch`, 'application/zip');
  }, []);

  // Optional scope narrows the export to one ledger and/or month; omitted = the
  // full all-ledgers dump. The filename mirrors the server's scoped name.
  const downloadCsv = useCallback(async (scope?: { ledgerId?: string; month?: string }) => {
    const params = new URLSearchParams();
    if (scope?.ledgerId) params.set('ledger', scope.ledgerId);
    if (scope?.month) params.set('month', scope.month);
    const qs = params.toString();
    const res = await apiFetch(`export/transactions${qs ? `?${qs}` : ''}`);
    if (!res.ok) throw new Error(`CSV export failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/db/core/storage');
    const suffix = [scope?.ledgerId, scope?.month].filter(Boolean).join('-');
    downloadBytes(bytes, suffix ? `finch-transactions-${suffix}.csv` : 'finch-transactions.csv', 'text/csv;charset=utf-8');
  }, []);

  // The PDF report is per-ledger (its summary adds up in one base currency),
  // over an inclusive date range.
  const downloadPdf = useCallback(async (scope: { ledgerId: string; from: string; to: string; locale: string }) => {
    const params = new URLSearchParams();
    if (scope.ledgerId) params.set('ledger', scope.ledgerId);
    if (scope.from) params.set('from', scope.from);
    if (scope.to) params.set('to', scope.to);
    if (scope.locale) params.set('locale', scope.locale);
    const res = await apiFetch(`export/report?${params.toString()}`);
    if (!res.ok) throw new Error(`PDF export failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/db/core/storage');
    const suffix = [scope.ledgerId, scope.from || 'all', scope.to || 'all'].filter(Boolean).join('-');
    downloadBytes(bytes, `finch-report-${suffix}.pdf`, 'application/pdf');
  }, []);

  const importFile = useCallback(
    async (file: File, opts?: OverwriteOptions): Promise<ImportResult> => {
      const form = new FormData();
      form.append('file', file);
      if (opts?.confirmOverwrite) form.append('confirmOverwrite', 'true');
      const res = await apiFetch(`import`, { method: 'POST', body: form });
      if (!res.ok) throw await responseError(res, `Import failed (${res.status})`);
      endAllSessions();
      const data = (await res.json()) as ImportResult;
      await Promise.all([refreshMetadata(), refreshBackups()]);
      return data;
    },
    [refreshMetadata, refreshBackups],
  );

  const backupNow = useCallback(async (): Promise<{ path: string }> => {
    const res = await apiFetch(`backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    if (!res.ok) throw await responseError(res, `Backup failed (${res.status})`);
    const data = (await res.json()) as { path?: string };
    await refreshBackups();
    return { path: data.path! };
  }, [refreshBackups]);

  const restore = useCallback(
    async (name: string, opts?: OverwriteOptions): Promise<ImportResult> => {
      const res = await apiFetch(`restore-backup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts?.confirmOverwrite ? { name, confirmOverwrite: true } : { name }),
      });
      if (!res.ok) throw await responseError(res, `Restore failed (${res.status})`);
      endAllSessions();
      const data = (await res.json()) as ImportResult;
      await Promise.all([refreshMetadata(), refreshBackups()]);
      return data;
    },
    [refreshMetadata, refreshBackups],
  );

  const deleteBackup = useCallback(async (name: string) => {
    const res = await apiFetch(`backups/${encodeURIComponent(name)}`, { method: 'DELETE' });
    // Also after a refusal: it is gone already, and the list is old.
    await refreshBackups();
    if (!res.ok) throw await responseError(res, `Delete failed (${res.status})`);
  }, [refreshBackups]);

  const downloadBackup = useCallback(async (name: string) => {
    const res = await apiFetch(`backups/${encodeURIComponent(name)}`);
    if (!res.ok) throw await responseError(res, `Download failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { downloadBytes } = await import('../lib/db/core/storage');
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
