// shared/types/audit.ts — what the ledger check found, and the answer of GET /api/db-info
// that carries it.

export interface AuditProblem {
  code: 'unsealed' | 'unbalanced' | 'too-few-legs' | 'no-account-leg' | 'currency-mismatch'
      | 'cross-ledger' | 'base-identity' | 'kind-shape' | 'trial-balance' | 'balance-drift'
      /** File-wide: a table an older finch brought back, with rows (brought-back.ts). */
      | 'brought-back-table';
  entryId?: string;
  detail: string;
}

/** The audit-summary shape carried by /api/db-info, the backup-provider
 *  context, and the Settings ▸ Audit Row. One alias so all three reference
 *  the same field set. */
export interface DbAudit {
  problems: AuditProblem[];
  problemCount: number;
  checkedAt: string;
}

export interface DbInfoResponse {
  path: string;
  schemaVersion: string;
  /** The newest ledger version this build reads (its SCHEMA_VERSION): a
   *  ledger whose floor is above it is refused
   *  (plans/2026-12-15-contract-and-versions-design.md §2.5). */
  readsUpTo: string;
  audit: DbAudit;
}
