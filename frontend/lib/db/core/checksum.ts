// SHA-256 over a deterministic row dump of the canonical tables. Stamped on
// export, verified on import; a mismatch is a hard reject (corruption /
// tampering). The dump excludes `db_metadata` itself — otherwise the checksum
// would depend on its own value.
//
// Version-aware (#1018): new exports cover all 18 CANONICAL_TABLES tables.
// Packs exported before #1018 were hashed over the 15 tables that list held
// then (LEGACY_CHECKSUM_TABLES), so verification accepts either digest: a new
// pack matches the 18-table hash, an old one the 15-table hash. FinchCore's
// Checksum.swift is the same pair of lists and the same two-digest check.

import { createHash } from 'node:crypto';
import type { Exec } from './repo';
import { CANONICAL_TABLES } from '../queries/metadata';

/** The canonical tables as they stood before #1018, in their original order:
 *  the exact input old packs' db_metadata.checksum was computed over. Frozen;
 *  never add to or reorder this list. */
export const LEGACY_CHECKSUM_TABLES: readonly string[] = [
  'ledgers',
  'account_groups',
  'accounts',
  'categories',
  'counterparties',
  'entries',
  'postings',
  'entry_tags',
  'entry_attachments',
  'budgets',
  'tags',
  'scheduled_templates',
  'scheduled_splits',
  'exchange_rates',
  'app_state',
];

/**
 * Deterministically dump the given tables to a single string and hash it.
 * Rows are sorted by `id` when the table has one, otherwise by a stringified
 * key composed of every column (still deterministic, just slower). Defaults
 * to the current 18-table CANONICAL_TABLES.
 */
export async function computeChecksum(
  exec: Exec,
  tables: readonly string[] = CANONICAL_TABLES,
): Promise<string> {
  const hash = createHash('sha256');
  for (const table of tables) {
    let rows: Record<string, unknown>[];
    try {
      // PRAGMA table_info tells us whether the table exists + its column shape.
      const info = await exec(`PRAGMA table_info(${table})`);
      if (info.length === 0) {
        hash.update(`${table}\n[]\n`);
        continue;
      }
      const hasId = info.some((c) => String(c.name) === 'id');
      const orderBy = hasId ? 'id' : info.map((c) => String(c.name)).join(', ');
      rows = await exec(`SELECT * FROM ${table} ORDER BY ${orderBy}`);
    } catch {
      hash.update(`${table}\n[]\n`);
      continue;
    }
    hash.update(`${table}\n`);
    for (const r of rows) {
      // Sort keys so column-order changes don't affect the hash; nulls / numbers
      // / strings all stringify deterministically via JSON.
      const stable = Object.keys(r)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = r[k];
          return acc;
        }, {});
      hash.update(JSON.stringify(stable));
      hash.update('\n');
    }
  }
  return hash.digest('hex');
}

/** Verify a stored checksum against the current 18-table dump, else the old
 *  15-table one (packs exported before #1018). A digest that matches neither
 *  is a mismatch. */
export async function verifyChecksum(exec: Exec, stored: string): Promise<boolean> {
  if (stored === (await computeChecksum(exec))) return true;
  return stored === (await computeChecksum(exec, LEGACY_CHECKSUM_TABLES));
}
