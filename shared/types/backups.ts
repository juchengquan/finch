// shared/types/backups.ts — the ledger as a file: what it says about itself, its backups,
// and the answers about replacing it.

/** The ledger's one row about itself. */
export interface DbMetadata {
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
  /** Made by hand, or saved before a ledger was replaced: never pruned, restorable,
   *  deleted only by hand. */
  kept: boolean;
  /** Made by an update of finch before it changed anything (shared/update-copy.ts). `kept` is true
   *  as well: only a later update deletes it, once there are three newer ones. */
  beforeUpdate?: true;
}

/** The daily copy to iCloud Drive that a job outside finch makes and reports. */
export interface OutsideCopy {
  /** ISO, or null before the first good one. */
  lastGoodAt: string | null;
  /** When the last try failed, ISO; null once one has worked again. */
  failedAt: string | null;
}

/** The answer of an import and of a restore. */
export interface ImportResult {
  ok: true;
  metadata: DbMetadata;
  /** The snapshot of the ledger it replaced: a backup, or a `.kept.` copy
   *  when that ledger was one this build had refused. */
  backupPath: string;
}

/** What to say once after finch recovered a ledger an older finch had opened: `problems` is
 *  how many its check found. */
export interface LedgerNotice {
  kind: 'olderVersionChecked';
  problems: number;
}
