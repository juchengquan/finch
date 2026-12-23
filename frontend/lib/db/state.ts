// The persistence bridge between the Zustand store and the relational SQLite
// database. The store stays the in-memory working model; the database is its
// persisted, queryable form.
//
// Reference entities (ledgers/accounts/categories/…) come from the static seed;
// the store's transactions become real rows; the remaining store slices
// (pending/recurring/overrides) live in the transitional `app_state` table
// until their own phase migrates them to real tables.

import { seedReference, insertTransactions, seedTransactionTags } from './core/seed';
import { enrichLegTxs } from './queries/transactions';
import { listAccounts } from './queries/accounts';
import { listAccountGroups } from './queries/accountGroups';
import { listCategories } from './queries/categories';
import { listBudgets } from './queries/budgets';
import { listBudgetGroups } from './queries/budgetGroups';
import { listCounterparties } from './queries/counterparties';
import { listLedgers } from './queries/ledgers';
import { listExchangeRates } from './queries/system';
import { listTags } from './queries/tags';
import { listRules } from './queries/rules';
import { listScheduled } from './queries/scheduled';
import { listHoldings } from './queries/holdings';
import { listAttachments } from './queries/attachments';
import { getAppState } from './queries/appState';
import { applyIdOrder } from '@/shared/order';
import { normalizeTrackedCurrencies } from '@/shared/currencies';
import type { Exec, PersistState, ProjectedState } from './core/repo';
import type { Tx } from '@/shared/types/transactions';

/** Build a complete relational DB (in the given connection) from store state. */
export async function buildState(exec: Exec, state: PersistState): Promise<void> {
  await exec('BEGIN');
  try {
    await seedReference(exec);
    await insertTransactions(exec, state.transactions);
    await seedTransactionTags(exec);
    await exec('COMMIT');
  } catch (err) {
    await exec('ROLLBACK');
    throw err;
  }
}

/** Read the full app state (reference/derived data + the live transactions). */
export async function projectState(exec: Exec): Promise<ProjectedState> {
  // Load account postings joined to their entry headers (opening excluded).
  const BASE_SELECT = `
    SELECT p.id AS pid, p.account_id AS p_account, p.amount AS p_amount, p.amount_base AS p_base,
           p.currency AS p_ccy, p.orig_amount, p.orig_currency, p.cleared_at AS p_cleared, p.memo AS p_memo,
           e.id AS eid, e.ledger_id, e.date, e.time, e.description, e.kind, e.status, e.counterparty_id,
           e.refunded_entry_id, e.source_template_id, e.occurrence_date, e.notes, e.applied_rule_ids, e.reviewed_at, e.pending_kind,
           e.created_at AS e_created_at
      FROM postings p JOIN entries e ON e.id = p.entry_id
     WHERE p.account_id IS NOT NULL AND e.kind != 'opening'
     ORDER BY e.date DESC, e.time DESC, e.created_at DESC, p.sort_order
  `;
  const txRawRows = await exec(BASE_SELECT, []);

  // Map each raw row into a partial Tx (category/splits/tags filled by enrichLegTxs).
  const partials: Tx[] = txRawRows.map((r) => {
    const amount = Number(r.p_base);
    const nativeAmount = Number(r.orig_amount ?? r.p_amount);
    const currency = r.orig_currency != null ? String(r.orig_currency)
      : r.p_ccy != null ? String(r.p_ccy) : undefined;
    return {
      id: String(r.pid),
      merchant: String(r.p_memo ?? r.description ?? ''),
      category: null,
      amount,
      currency,
      nativeAmount,
      accountAmount: Number(r.p_amount),
      account: String(r.p_account),
      date: String(r.date),
      time: r.time == null ? undefined : String(r.time),
      note: r.notes == null ? undefined : String(r.notes),
      pending: String(r.status) === 'pending',
    // Cache of the date rule (see entries.pending_kind). The web UI does not group
    // by it yet, but the column travels in packs, so the projection carries it
    // rather than silently dropping a value iOS wrote.
    pendingKind: r.pending_kind == null ? null : String(r.pending_kind),
      kind: String(r.kind) as Tx['kind'],
      ledgerId: String(r.ledger_id),
      sourceTemplateId: r.source_template_id == null ? undefined : String(r.source_template_id),
      occurrenceDate: r.occurrence_date == null ? undefined : String(r.occurrence_date),
      refundedTransactionId: r.refunded_entry_id == null ? undefined : String(r.refunded_entry_id),
      counterpartyId: r.counterparty_id == null ? undefined : String(r.counterparty_id),
      clearedAt: r.p_cleared == null ? null : String(r.p_cleared),
      appliedRuleIds: (() => {
        const raw = r.applied_rule_ids;
        if (raw == null) return undefined;
        try {
          const v = JSON.parse(String(raw));
          return Array.isArray(v) ? v.map(String) : undefined;
        } catch { return undefined; }
      })(),
      reviewedAt: r.reviewed_at == null ? null : String(r.reviewed_at),
    };
  });
  const entryIds = txRawRows.map((r) => String(r.eid));
  const transactions = await enrichLegTxs(exec, partials, entryIds);

  const [ledgers, accounts, accountGroups, namedBudgets, budgetGroups, categories, counterparties, exchangeRates, tags, scheduled, holdings, rules, rawAttachments] =
    await Promise.all([
      listLedgers(exec),
      listAccounts(exec, undefined, { includeArchived: true }),
      listAccountGroups(exec),
      listBudgets(exec),
      listBudgetGroups(exec),
      listCategories(exec),
      listCounterparties(exec),
      listExchangeRates(exec),
      listTags(exec),
      listScheduled(exec),
      listHoldings(exec),
      listRules(exec),
      listAttachments(exec),
    ]);
  const mobileTabIds = await readMobileTabIds(exec);
  const displayCurrencyByLedger = await readDisplayCurrencyByLedger(exec);
  const backupConfig = await readBackupConfig(exec);
  const scheduledSkips = await readScheduledSkips(exec);
  const budgetOrderByLedger = await readBudgetOrderByLedger(exec);
  const ledgerOrder = await readLedgerOrder(exec);
  const trackedCurrencies = await readTrackedCurrencies(exec);

  // Cache canonical merchant names by counterparty id so renames on the
  // catalog follow history without touching `entries.description`.
  const cpNameById = new Map(counterparties.map((c) => [c.id, c.name]));
  for (const t of transactions) {
    if (t.counterpartyId) {
      const canonical = cpNameById.get(t.counterpartyId);
      if (canonical) t.merchant = canonical;
    }
  }

  // Remap attachment transactionId from entry_id to account-posting id.
  // The client keys attachments by Tx.id (= account-posting id). Build a map
  // entry_id → first account-posting id (by sort_order) from the raw rows.
  const entryToPostingId = new Map<string, string>();
  for (const r of txRawRows) {
    const eid = String(r.eid);
    if (!entryToPostingId.has(eid)) entryToPostingId.set(eid, String(r.pid));
  }
  const attachments = rawAttachments.map((a) => {
    const postingId = entryToPostingId.get(a.transactionId);
    return postingId ? { ...a, transactionId: postingId } : a;
  });

  return {
    transactions,
    ledgers: applyIdOrder(ledgers, ledgerOrder),
    accounts,
    accountGroups,
    budgets: namedBudgets,
    budgetGroups,
    categories,
    counterparties,
    exchangeRates,
    tags,
    holdings,
    scheduled,
    rules,
    attachments,
    mobileTabIds,
    displayCurrencyByLedger,
    budgetOrderByLedger,
    ledgerOrder,
    trackedCurrencies,
    backupConfig,
    scheduledSkips,
  };
}

/** Skipped occurrences (app_state `scheduledSkips`, shared with the native
 *  app): templateId → dates. {} when unset or malformed; dates sorted, and
 *  non-string entries dropped, so a bad blob cannot break the page. */
async function readScheduledSkips(exec: Exec): Promise<Record<string, string[]>> {
  const raw = await getAppState(exec, 'scheduledSkips');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) out[k] = v.filter((d): d is string => typeof d === 'string').sort();
    }
    return out;
  } catch {
    return {};
  }
}

// The mobile bottom-bar section ids, stored as a JSON array in app_state. Returns
// [] when unset/malformed; the client applies its own default.
async function readMobileTabIds(exec: Exec): Promise<string[]> {
  const raw = await getAppState(exec, 'mobileTabs');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

// Per-ledger display currency, stored as a JSON object (ledgerId → currency) in
// app_state. Returns {} when unset/malformed; the client falls back to each
// ledger's base currency.
async function readDisplayCurrencyByLedger(exec: Exec): Promise<Record<string, string>> {
  const raw = await getAppState(exec, 'displayCurrencyByLedger');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}


// The per-ledger manual budget order (app_state `budgetOrderByLedger`).
// {} when unset or malformed; only string-array values survive.
async function readBudgetOrderByLedger(exec: Exec): Promise<Record<string, string[]>> {
  const raw = await getAppState(exec, 'budgetOrderByLedger');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) out[k] = v.filter((id): id is string => typeof id === 'string');
    }
    return out;
  } catch {
    return {};
  }
}

// The global manual ledger order (app_state `ledgerOrder`). [] when unset or
// malformed; the projection then keeps its query order (today's default).
async function readLedgerOrder(exec: Exec): Promise<string[]> {
  const raw = await getAppState(exec, 'ledgerOrder');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

// Tracked FX currencies (app_state `fxTrackedCurrencies`). null when the key
// was never written (the pickers then offer every currency), [] when the user
// turned everything off. Normalised like the native setter on read too, so a
// hand-edited blob can't put USD or duplicates in the pickers.
export async function readTrackedCurrencies(exec: Exec): Promise<string[] | null> {
  const raw = await getAppState(exec, 'fxTrackedCurrencies');
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return normalizeTrackedCurrencies(parsed.filter((c): c is string => typeof c === 'string'));
  } catch {
    return null;
  }
}

// Per-DB backup config. Persisted as JSON under app_state['backupConfig'] so
// it travels with the database (a .finch pack carries it; restoring on
// another device keeps the user's preferences).
//
// Precedence (highest to lowest):
//   1. app_state['backupConfig']                       — what the user picked
//   2. FINCH_BACKUP_MIN_INTERVAL_MS / FINCH_BACKUP_KEEP — env-var fallback
//   3. Hardcoded defaults (1h / 14)                    — final fallback
export interface BackupConfigSlice {
  /** Minimum ms between auto-backups. 0 = on every change; -1 = off
   *  (auto-backup disabled; user can still hit Backup now). */
  frequencyMs: number;
  /** Maximum number of backups kept on disk. */
  retention: number;
}

function envFallbackFrequencyMs(): number {
  const v = Number(process.env.FINCH_BACKUP_MIN_INTERVAL_MS);
  return Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 60 * 60 * 1000;
}

function envFallbackRetention(): number {
  const v = Number(process.env.FINCH_BACKUP_KEEP);
  return Number.isFinite(v) && v > 0 ? Math.trunc(v) : 14;
}

/** Effective backup config = app_state if set, else env-var fallback, else
 *  hardcoded defaults. Exported because the autoBackup runtime in server.ts
 *  reads it too — single source of truth so the Settings UI shows exactly
 *  what's in effect at runtime. */
export async function readBackupConfig(exec: Exec): Promise<BackupConfigSlice> {
  const frequencyDefault = envFallbackFrequencyMs();
  const retentionDefault = envFallbackRetention();
  const raw = await getAppState(exec, 'backupConfig');
  if (!raw) return { frequencyMs: frequencyDefault, retention: retentionDefault };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { frequencyMs: frequencyDefault, retention: retentionDefault };
    }
    const freq = Number((parsed as { frequencyMs?: unknown }).frequencyMs);
    const ret = Number((parsed as { retention?: unknown }).retention);
    return {
      frequencyMs: Number.isFinite(freq) ? Math.trunc(freq) : frequencyDefault,
      retention: Number.isFinite(ret) && ret > 0 ? Math.trunc(ret) : retentionDefault,
    };
  } catch {
    return { frequencyMs: frequencyDefault, retention: retentionDefault };
  }
}
