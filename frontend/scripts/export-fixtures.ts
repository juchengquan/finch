// frontend/scripts/export-fixtures.ts — Phase 1.0 fixture-oracle generator.
//
// (1) Selector fixtures: imports the deterministic CASES, computes each case's
//     `expected` by running the REAL web selector on its `input`, and serializes
//     the result to the JSON the Swift ParityTests target reads.
// (2) Audit fixtures: builds one corrupt in-memory DB per AuditProblem.code,
//     runs the REAL `auditLedger` to capture the expected problem set, and
//     `VACUUM INTO`s a `<code>.sqlite3` the Swift audit-parity test opens.
//
// Run from frontend/:  bun scripts/export-fixtures.ts [output-root]
//
// `output-root` defaults to the repo root, so the files land under
// `contract/fixtures/`, where the native repository's tests read them
// (synced by contract/tools/sync-ios.ts). Another root gets the same layout
// under it; `check-fixtures.ts` exports into a temp root and compares it with
// the committed copies.
//
// Two runs give byte-identical files: the export runs on a fixed clock and a
// counter id source (`withFixtureDeterminism` below), and the zip entries of
// the `.finch` packs carry a fixed date.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { CASES, type SelectorCase } from '@/shared/select.fixtures';
import {
  accountBalance, selectTransactions, categorySpend, budgetProgress,
  cycleWindow, budgetCycleHistory, merchantStats, anomalyScore, type MerchantStats,
  currentMonth, prevMonth, monthlySpending, dailySpending,
  monthlyCashflow, topCategoryDeltas,
  incomeCategoryFlow, recentExpenses, findDuplicate, suggestCategory, weeklyDigest,
  netWorthByMonth, netWorthExplained, balanceSeries, netWorthSeries,
  netWorthByAccountType, selectTransfers, monthForecast, accountForecast,
  holdingsForAccount, holdingValue, holdingGainLoss, holdingsValueForAccount,
  investmentAccountTotal, unrealizedFx, whatIfBaseline, byPurchase,
} from '@/shared/select';
import { latestRateMap } from '@/shared/fx';
import { evaluateCondition } from '@/shared/rules/engine';
import type { Condition } from '@/shared/types/rules';
import { generateInsights, type Insight } from '@/lib/insights';
import en from '@/shared/messages/en.json';
import { stageIosRowsScenario, stageMalformedInterledgerHalves } from '@/backend/db/core/ios-shaped';
import { transactionsCsv } from '@/backend/db/queries/export';
import type { ExchangeRate } from '@/shared/types/exchangeRates';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import type { Holding } from '@/shared/types/holdings';
import { openDb, execFor, applyPragmaBootstrap } from '@/backend/db/core/driver';
import { applyMutation } from '@/backend/db/mutate';
import { applySchema, SCHEMA_VERSION, MIN_READER_VERSION } from '@/backend/db/core/schema';
import { buildPack } from '@/backend/db/core/pack';
import { auditLedger, postSimple, ensureSystemCategories } from '@/backend/db/core/entries';
import { projectState } from '@/backend/db/state';
import { withFixedClock } from '@/backend/db/domain/_shared/clock';
import { withIdSource, countingIds } from '@/shared/ids';
import type { Exec } from '@/backend/db/core/repo';
import type { Tx, ListOptions } from '@/shared/types/transactions';
import type { AccountRow } from '@/shared/types/accounts';
import type { BudgetRow } from '@/shared/types/budgets';

// The repo root: scripts/ lives at frontend/scripts, two levels down.
const REPO_ROOT = path.join(import.meta.dir, '..', '..');

// The two fixture dirs under an output root (single spelling, under the shared
// format's `contract/`): `parity` is what the FinchCore ParityTests target
// reads in finch-ios, `app` the FinchApp test target's round-trip packs.
interface OutDirs { parity: string; app: string }
const outDirs = (root: string): OutDirs => ({
  parity: path.join(root, 'contract', 'fixtures', 'parity'),
  app: path.join(root, 'contract', 'fixtures', 'roundtrip'),
});

// ───────────────────────── determinism ─────────────────────────

// The time every fixture is stamped with (the packs' `exportedAt` too), as the
// TS clock writes it and as SQLite's `datetime('now')` does.
const FIXTURE_TIME = '2026-06-14T00:00:00.000Z';
const FIXTURE_SQL_TIME = '2026-06-14 00:00:00';
const SQL_STAMP = `'${FIXTURE_SQL_TIME}'`;

/** Run one fixture builder on the fixed clock and a counting id source (the
 *  seams in backend/db/domain/_shared/{clock,ids}.ts), so two exports mint the
 *  same ids and stamps. Each builder counts from 1, so adding a fixture leaves
 *  the others' ids alone. It also records SQLite's `datetime('now')` as the
 *  builder starts, which bounds what `restampSqlNow` may rewrite. */
export async function deterministic<T>(fn: () => Promise<T>): Promise<T> {
  const probe = await openDb(':memory:');
  const started = String((probe.prepare("SELECT datetime('now') AS t").all()[0] as { t: string }).t);
  probe.close();
  const prev = builderStartedAt;
  builderStartedAt = started;
  try {
    return await withFixedClock(FIXTURE_TIME, () => withIdSource(countingIds(Date.parse(FIXTURE_TIME)), fn));
  } finally {
    builderStartedAt = prev;
  }
}

/** SQLite's `datetime('now')` when the running builder started; null outside one. */
let builderStartedAt: string | null = null;

/** `datetime('now')` inside the engine's own SQL can't be handed a clock from
 *  here: ensureSystemCategories' INSERT, and tr_post_balance (plus the
 *  balance refresh) setting `accounts.updated_at`. So before a fixture DB is
 *  written, every `*_at` value in SQLite's `datetime('now')` shape written
 *  since the builder started (at or after `builderStartedAt`, and no later
 *  than `datetime('now')` as the restamp runs) becomes the fixed time. A
 *  timestamp a fixture sets on purpose (a past `last_reconciled_at`, a future
 *  `archived_at`, …) falls outside that window and is kept.
 *  TS-clock stamps (ISO, with a `T`) are already fixed, and the export's own
 *  seed SQL stamps the fixed time directly, so neither matches. */
export async function restampSqlNow(x: Exec): Promise<void> {
  const since = builderStartedAt;
  if (since === null) {
    throw new Error('restampSqlNow runs only inside deterministic(), which records when the builder started');
  }
  const shape = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]';
  const tables = await x(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL TABLE%'",
  );
  for (const t of tables) {
    const table = String(t.name);
    for (const c of await x(`PRAGMA table_info("${table}")`)) {
      const col = String(c.name);
      if (!col.endsWith('_at')) continue;
      await x(`UPDATE "${table}" SET "${col}" = ? WHERE "${col}" GLOB ? AND "${col}" >= ? AND "${col}" <= datetime('now') AND "${col}" <> ?`,
        [FIXTURE_SQL_TIME, shape, since, FIXTURE_SQL_TIME]);
    }
  }
}

// ───────────────────────── selector fixtures ─────────────────────────

/** `JSON.stringify` serializes a `Map` as `{}` — but `merchantStats` RETURNS a
 *  `Map<string, MerchantStats>`. This replacer converts any `Map` (at any depth)
 *  to a plain object before serialization. */
function mapToObjectReplacer(_key: string, value: unknown): unknown {
  return value instanceof Map ? Object.fromEntries(value) : value;
}

/** Run the real web selector for a case and return its output (the `expected`). */
function runSelector(c: SelectorCase): unknown {
  const i = c.input as Record<string, unknown>;
  switch (c.selector) {
    case 'accountBalance':     return accountBalance(i.accounts as AccountRow[], i.accountId as string);
    case 'selectTransactions': return selectTransactions(i.txns as Tx[], i.opts as ListOptions);
    case 'categorySpend':      return categorySpend(i.txns as Tx[], i.ledgerId as string, i.month as string | undefined);
    case 'budgetProgress':     return budgetProgress(i.budget as BudgetRow, i.txns as Tx[], i.today as string, i.categories as { id: string; parentId: string | null }[], i.currency as string | undefined);
    case 'cycleWindow':        return cycleWindow(i.frequency as string, i.startDate as string, i.today as string, i.endDate as string | null, i.isRecurring as number | undefined);
    case 'budgetCycleHistory': return budgetCycleHistory(i.budget as BudgetRow, i.txns as Tx[], i.today as string, (i.categories as { id: string; parentId: string | null }[] | undefined) ?? [], i.cycles as number | undefined, i.currency as string | undefined);
    case 'merchantStats':      return merchantStats(i.txns as Tx[], i.ledgerId as string);
    case 'anomalyScore': {
      // `stats` is authored as a plain object; rebuild it into the Map the selector expects.
      const stats = new Map<string, MerchantStats>(Object.entries(i.stats as Record<string, MerchantStats>));
      return anomalyScore(i.tx as Tx, stats, i.opts as { minCount?: number; threshold?: number } | undefined);
    }
    // Phase 1.5 — batch 1
    case 'currentMonth':      return currentMonth(i.txns as Tx[], i.ledgerId as string | undefined);
    case 'prevMonth':         return prevMonth(i.month as string);
    case 'monthlySpending':   return monthlySpending(i.txns as Tx[], i.ledgerId as string, i.endMonth as string, i.n as number);
    case 'dailySpending':     return dailySpending(i.txns as Tx[], i.ledgerId as string, i.endDate as string, i.n as number);
    case 'monthlyCashflow':   return monthlyCashflow(i.txns as Tx[], i.ledgerId as string, i.endMonth as string, i.n as number);
    case 'topCategoryDeltas': return topCategoryDeltas(i.txns as Tx[], i.ledgerId as string, i.curMonth as string, i.categories as { id: string; name: string }[], i.count as number | undefined);
    // Phase 1.5 — batch 2
    case 'incomeCategoryFlow': return incomeCategoryFlow(i.txns as Tx[], i.categories as { id: string; name: string; color?: string | null }[], i.ledgerId as string, i.month as string, i.topN as number | undefined);
    case 'recentExpenses':     return recentExpenses(i.txns as Tx[], i.ledgerId as string, i.limit as number | undefined);
    case 'findDuplicate':      return findDuplicate(i.txns as Tx[], i.ledgerId as string, i.draft as { merchant: string; amount: number; accountId: string; date: string; excludeId?: string });
    case 'suggestCategory':    return suggestCategory(i.txns as Tx[], i.ledgerId as string, i.description as string, i.counterpartyId as string | null | undefined, i.opts as { minCount?: number; minConfidence?: number } | undefined);
    case 'weeklyDigest':       return weeklyDigest(i.txns as Tx[], i.ledgerId as string, i.anchor as string);
    // Phase 1.5 — batch 3a (toBase omitted → web default identity)
    case 'netWorthByMonth':      return netWorthByMonth(i.txns as Tx[], i.accounts as AccountRow[], i.ledgerId as string, i.endMonth as string, i.n as number, undefined, i.currency as string | undefined);
    case 'netWorthExplained':    return netWorthExplained(i.txns as Tx[], i.accounts as AccountRow[], i.ledgerId as string, i.endMonth as string, i.n as number, undefined, i.currency as string | undefined);
    case 'balanceSeries':        return balanceSeries(i.txns as Tx[], i.accountId as string, i.currentBalance as number);
    case 'netWorthSeries':       return netWorthSeries(i.txns as Tx[], i.accounts as AccountRow[], i.ledgerId as string);
    case 'netWorthByAccountType': return netWorthByAccountType(i.accounts as AccountRow[], i.ledgerId as string, undefined, i.currency as string | undefined);
    case 'selectTransfers':      return selectTransfers(i.txns as Tx[], i.accounts as AccountRow[], i.ledgerId as string);
    // Phase 1.5 — batch 3b
    case 'monthForecast':        return monthForecast(i.txns as Tx[], i.scheduled as ScheduledTemplate[], i.ledgerId as string, i.month as string, i.today as string, i.currency as string | undefined);
    case 'accountForecast':      return accountForecast(i.account as AccountRow, i.scheduled as ScheduledTemplate[], i.today as string, i.horizonDays as number);
    // Phase 1.5 — batch 4 (unrealizedFx toBase = identity)
    case 'holdingsForAccount':       return holdingsForAccount(i.holdings as Holding[], i.accountId as string);
    case 'holdingValue':             return holdingValue(i.h as Holding);
    case 'holdingGainLoss':          return holdingGainLoss(i.h as Holding);
    case 'holdingsValueForAccount':  return holdingsValueForAccount(i.holdings as Holding[], i.accountId as string, i.currency as string | undefined);
    case 'investmentAccountTotal':   return investmentAccountTotal(i.account as AccountRow, i.holdings as Holding[]);
    case 'unrealizedFx':             return unrealizedFx(i.account as AccountRow, i.txns as Tx[], (a: number) => a, i.currency as string | undefined);
    case 'latestRateMap':            return latestRateMap(i.rates as ExchangeRate[]);
    // #885
    case 'whatIfBaseline':           return whatIfBaseline(i.txns as Tx[], i.ledgerId as string, i.anchorMonth as string);
    case 'evaluateCondition':        return evaluateCondition(i.tx as Tx, i.condition as Condition);
    case 'generateInsights':         return renderedInsights(i);
    case 'byPurchase':               return byPurchase(i.txns as Tx[]);
  }
}

/** iOS's wording where the web's differs on purpose: the web says which time a figure
 *  covers, iOS says "this period". The fixtures compare the figures. */
const IOS_WORDS: Record<string, string> = {
  topCategoryBody: '{amount} — {pct}% of expenses this period.',
  netWorthBody: "{sign}{delta} across this period's activity.",
};

/** The insight cards as a reader sees them in English: iOS renders its copy
 *  in Swift, the web through `shared/messages/en.json`, so the two compare as text.
 *  Money is a fixed 2-dp figure on both sides (`String(format: "%.2f")` in the
 *  Swift test); there are no budgets or goals, which the two engines take in
 *  different shapes. */
function renderedInsights(i: Record<string, unknown>): { tone: string; title: string; body: string }[] {
  const cards = en.insightCards as unknown as Record<string, string> & { weekdays: Record<string, string> };
  const render = (m: Insight['title']) =>
    (IOS_WORDS[m.key] ?? cards[m.key]).replace(/\{(\w+)\}/g, (_, p: string) => String(m.params?.[p] ?? `{${p}}`));
  const insights = generateInsights({
    transactions: i.txns as Tx[],
    categories: (i.categories as { id: string; name: string }[]).map((c) => ({ id: c.id, name: c.name })),
    goals: [],
    accounts: i.accounts as AccountRow[],
    ledgerId: i.ledgerId as string,
    month: i.month as string,
    fmt: (n) => n.toFixed(2),
    weekdayName: (dow) => cards.weekdays[String(dow)],
  });
  return insights.map((x) => ({ tone: x.tone, title: render(x.title), body: render(x.body) }));
}

async function writeSelectorFixtures(out: string): Promise<number> {
  for (const c of CASES) {
    const expected = runSelector(c);
    const fixture = { name: c.name, selector: c.selector, input: c.input, expected };
    const dir = path.join(out, 'selectors', c.selector);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, `${c.selector}__${c.name}.json`),
      JSON.stringify(fixture, mapToObjectReplacer, 2) + '\n',
    );
  }
  return CASES.length;
}

// ───────────────────────── audit fixtures ─────────────────────────

// Minimal valid-insert helpers (the raw SQL from entries.test.ts's helpers).
// Corruption entries are status='pending' so the confirmed-only balance-drift
// check doesn't fire on every fixture.
const addLedger = (x: Exec, id: string, base: string) =>
  x(`INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES (?,?,?,0,${SQL_STAMP},${SQL_STAMP})`, [id, id, base]);
const addAccount = (x: Exec, id: string, ledgerId: string, currency = 'SGD', balance = 0) =>
  x(`INSERT INTO accounts (id,ledger_id,group_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES (?,?,NULL,?,'savings',?,?,0,1,1,${SQL_STAMP},${SQL_STAMP})`, [id, ledgerId, id, currency, balance]);
const addCategory = (x: Exec, id: string, ledgerId: string, kind = 'expense') =>
  x(`INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,system,created_at,updated_at) VALUES (?,?,NULL,?,?,NULL,NULL,0,NULL,${SQL_STAMP},${SQL_STAMP})`, [id, ledgerId, id, kind]);
const rawEntry = (x: Exec, id: string, ledgerId: string, kind = 'expense') =>
  x(`INSERT INTO entries (id,ledger_id,date,description,kind,status,sealed,created_at,updated_at)
     VALUES (?,?,'2026-06-01','raw',?,'pending',0,${SQL_STAMP},${SQL_STAMP})`, [id, ledgerId, kind]);
const rawLeg = (x: Exec, id: string, entryId: string, accountId: string | null, categoryId: string | null, amount: number, base: number, sort: number, currency = 'SGD') =>
  x(`INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,?,?,?,?,?,1,?)`, [id, entryId, accountId, categoryId, amount, currency, base, sort]);
const seal = (x: Exec, id: string) => x('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);

/** The `instance_id` a fixture ledger's timeline starts with (a fixed one, so
 *  two exports give the same bytes). */
const FIXTURE_INSTANCE_ID = '00000000-0000-4000-8000-000000000001';

/** S2 (design §3.1): a brand-new ledger is stamped with this build's three
 *  versions. Every fixture here IS a brand-new ledger — the contract's DDL plus
 *  rows — so it carries the stamp a real one carries.
 *
 *  Without it the file has no `contract_version`, and the contract runner
 *  treats it as a ledger from before the contract: the baseline upgrade runs,
 *  and its shape check refuses the file, because it already carries the
 *  current DDL (which is the baseline's shape plus the steps above it) and the
 *  baseline only ever creates the objects a file LACKS. A fixture stamped as a
 *  fresh ledger is what the web really writes, and the app can import it. */
async function stampFreshLedger(x: Exec): Promise<void> {
  await x(`INSERT INTO db_metadata (id, app_name, schema_version, contract_version, min_reader_version,
                                    app_version, created_at, updated_at, instance_id, change_count, lineage, history_unknown)
           VALUES (1, 'finch', ?, ?, ?, '1.0.0', ${SQL_STAMP}, ${SQL_STAMP}, ?, 0, '{}', 0)`,
    [SCHEMA_VERSION, SCHEMA_VERSION, MIN_READER_VERSION, FIXTURE_INSTANCE_ID]);
}

/** Fresh in-memory DB with the canonical schema + a clean base ledger
 *  (l1 base SGD, accounts a1/a2 SGD, category c1 expense). */
async function freshAuditDb(): Promise<{ x: Exec; close: () => void }> {
  const driver = await openDb(':memory:');
  applyPragmaBootstrap(driver);
  const x = execFor(driver);
  await applySchema(x);
  await stampFreshLedger(x);
  await addLedger(x, 'l1', 'SGD');
  await addAccount(x, 'a1', 'l1');
  await addAccount(x, 'a2', 'l1');
  await addCategory(x, 'c1', 'l1');
  return { x, close: () => driver.close() };
}

/** A DB holding the rows only iOS writes (backend/db/core/ios-shaped.ts): ledgers
 *  l1/l2, an interledger pair and a grid purchase. */
async function iosRowsDb(): Promise<{ x: Exec; close: () => void }> {
  const driver = await openDb(':memory:');
  applyPragmaBootstrap(driver);
  const x = execFor(driver);
  await applySchema(x);
  await stampFreshLedger(x);
  await stageIosRowsScenario(x);
  return { x, close: () => driver.close() };
}

// One corrupt DB per code. Each trips its target code (+ inherent co-codes,
// e.g. unbalanced ⇒ trial-balance, single/zero-account-leg ⇒ kind-shape); the
// captured `expected` is whatever the real auditLedger returns. `name` (the
// file stem) defaults to the code; a recipe with its own `db` starts there
// instead of the clean base ledger.
const RECIPES: {
  code: string;
  name?: string;
  db?: () => Promise<{ x: Exec; close: () => void }>;
  corrupt: (x: Exec) => Promise<void>;
}[] = [
  { code: 'unsealed', corrupt: async (x) => {                 // balanced but never sealed
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a1', null, -10, -10, 0);
    await rawLeg(x, 'p2', 'e1', null, 'c1', 10, 10, 1);
  } },
  { code: 'unbalanced', corrupt: async (x) => {               // sealed, postings sum ≠ 0
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a1', null, -10, -10, 0);
    await rawLeg(x, 'p2', 'e1', null, 'c1', 5, 5, 1);          // sum_base = -5
    await x('DROP TRIGGER tr_entry_seal');                     // the seal trigger would reject this
    await seal(x, 'e1');
  } },
  { code: 'too-few-legs', corrupt: async (x) => {             // sealed, only 1 leg
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a1', null, 0, 0, 0);
    await x('DROP TRIGGER tr_entry_seal');                     // seal rejects < 2 legs
    await seal(x, 'e1');
  } },
  { code: 'no-account-leg', corrupt: async (x) => {           // sealed, 2 category legs, 0 account legs
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', null, 'c1', 5, 5, 0);
    await rawLeg(x, 'p2', 'e1', null, 'c1', -5, -5, 1);
    await x('DROP TRIGGER tr_entry_seal');                     // seal rejects 0 account legs
    await seal(x, 'e1');
  } },
  { code: 'currency-mismatch', corrupt: async (x) => {        // USD leg on an SGD account
    await x('DROP TRIGGER tr_post_currency_insert');
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a1', null, -7, -7, 0, 'USD'); // a1 is SGD
    await rawLeg(x, 'p2', 'e1', null, 'c1', 7, 7, 1, 'SGD');
    await seal(x, 'e1');
  } },
  { code: 'cross-ledger', corrupt: async (x) => {             // posting on an account in another ledger
    await addLedger(x, 'l2', 'SGD');
    await addAccount(x, 'a2x', 'l2');
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a2x', null, -10, -10, 0);     // a2x belongs to l2
    await rawLeg(x, 'p2', 'e1', null, 'c1', 10, 10, 1);
    await seal(x, 'e1');
  } },
  { code: 'base-identity', corrupt: async (x) => {            // base-currency leg where amount ≠ amount_base
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a1', null, -10, -9, 0);       // SGD = base, amount -10 ≠ base -9
    await rawLeg(x, 'p2', 'e1', null, 'c1', 9, 9, 1);          // keeps the entry balanced (-9+9=0)
    await seal(x, 'e1');
  } },
  { code: 'kind-shape', corrupt: async (x) => {               // a 'transfer' with the wrong leg shape
    await rawEntry(x, 'e1', 'l1', 'transfer');
    await rawLeg(x, 'p1', 'e1', 'a1', null, -10, -10, 0);      // transfer needs 2 account legs, 0 category
    await rawLeg(x, 'p2', 'e1', null, 'c1', 10, 10, 1);
    await seal(x, 'e1');
  } },
  { code: 'trial-balance', corrupt: async (x) => {            // ledger total ≠ 0 (an unbalanced entry)
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a1', null, -10, -10, 0);
    await rawLeg(x, 'p2', 'e1', null, 'c1', 7, 7, 1);          // sum_base = -3
    await x('DROP TRIGGER tr_entry_seal');
    await seal(x, 'e1');
  } },
  { code: 'balance-drift', corrupt: async (x) => {            // cached balance ≠ derived
    await x("UPDATE accounts SET current_balance = 123 WHERE id = 'a1'");
  } },
  // #885: malformed interledger halves, one per clause of the shape rule
  // (see stageMalformedInterledgerHalves), beside a well-formed pair and a grid
  // purchase. Only the malformed ones are flagged.
  { code: 'kind-shape', name: 'kind-shape-interledger', db: iosRowsDb, corrupt: async (x) => {
    await stageMalformedInterledgerHalves(x);
  } },
];

async function writeAuditFixtures(out: string): Promise<{ count: number; covered: Set<string> }> {
  const dir = path.join(out, 'audit');
  await fs.mkdir(dir, { recursive: true });
  const covered = new Set<string>();
  for (const r of RECIPES) {
    const name = r.name ?? r.code;
    const { x, close } = await (r.db ?? freshAuditDb)();
    await r.corrupt(x);
    await restampSqlNow(x);
    const problems = await auditLedger(x, 'l1', { checkBalances: true });
    problems.forEach((p) => covered.add(p.code));
    // VACUUM INTO requires the target not to exist.
    const dbPath = path.join(dir, `${name}.sqlite3`);
    await fs.rm(dbPath, { force: true });
    await x('VACUUM INTO ?', [dbPath]);
    await fs.writeFile(
      path.join(dir, `${name}__corrupt.json`),
      JSON.stringify({ code: r.code, expected: problems }, null, 2) + '\n',
    );
    close();
  }
  return { count: RECIPES.length, covered };
}

/** Projection golden fixture (DESIGN §8.1): a real DB seeded via the chokepoint,
 *  plus the web `projectState`'s `transactions` output, for the Swift Projection
 *  parity test. */
async function writeProjectionFixture(out: string): Promise<number> {
  const driver = await openDb(':memory:');
  applyPragmaBootstrap(driver);
  const x = execFor(driver);
  await applySchema(x);
  await stampFreshLedger(x);
  await addLedger(x, 'l1', 'SGD');
  await addAccount(x, 'a1', 'l1');
  await addAccount(x, 'a2', 'l1');
  await addCategory(x, 'c1', 'l1');
  await ensureSystemCategories(x, 'l1');
  // A few valid entries through the chokepoint (sealed + balanced).
  await postSimple(x, { ledgerId: 'l1', accountId: 'a1', amount: -25, date: '2026-05-01', description: 'Coffee', categoryId: 'c1', skipRules: true });
  await postSimple(x, { ledgerId: 'l1', accountId: 'a1', amount: -10, date: '2026-05-02', description: 'Lunch', categoryId: 'c1', skipRules: true });
  await postSimple(x, { ledgerId: 'l1', accountId: 'a1', amount: 100, date: '2026-05-03', description: 'Pay', categoryId: 'c1', skipRules: true });

  await restampSqlNow(x);
  const state = await projectState(x);
  const dir = path.join(out, 'projection');
  await fs.mkdir(dir, { recursive: true });
  const dbPath = path.join(dir, 'projection.sqlite3');
  await fs.rm(dbPath, { force: true });
  await x('VACUUM INTO ?', [dbPath]);
  await fs.writeFile(path.join(dir, 'projection.json'),
    JSON.stringify({ expected: state.transactions }, null, 2) + '\n');
  driver.close();
  return state.transactions.length;
}

/** #885: the rows only iOS writes, through the readers that work on the DB
 *  rather than on `Tx[]`: the projection (`projectState`'s transactions) and
 *  the CSV export, whole and per ledger. The Swift side runs `Projection.run`
 *  and `TxExport.csv` on the same file. */
async function writeIosRowsFixture(out: string): Promise<number> {
  const { x, close } = await iosRowsDb();
  await restampSqlNow(x);
  const state = await projectState(x);
  const dir = path.join(out, 'ios-rows');
  await fs.mkdir(dir, { recursive: true });
  const dbPath = path.join(dir, 'ios-rows.sqlite3');
  await fs.rm(dbPath, { force: true });
  await x('VACUUM INTO ?', [dbPath]);
  await fs.writeFile(path.join(dir, 'projection.json'),
    JSON.stringify({ expected: state.transactions }, null, 2) + '\n');
  const csv = {
    all: await transactionsCsv(x),
    l1: await transactionsCsv(x, { ledgerId: 'l1' }),
    l2: await transactionsCsv(x, { ledgerId: 'l2' }),
    'l1-2026-05': await transactionsCsv(x, { ledgerId: 'l1', month: '2026-05' }),
  };
  await fs.writeFile(path.join(dir, 'csv.json'), JSON.stringify(csv, null, 2) + '\n');
  close();
  return state.transactions.length;
}

// ───────────────────────── round-trip .finch fixtures ─────────────────────────

// The FinchApp test target reads these (a DIFFERENT dir from the ParityTests
// one): a CLEAN pack `loadPack` accepts, and a DIRTY pack (one unbalanced entry)
// the audit gate must REFUSE with PackError.auditFailed.

/** VACUUM a live exec into a temp file and read its bytes (a self-contained DB). */
async function dbBytesViaVacuum(x: Exec): Promise<Uint8Array> {
  const tmp = path.join(os.tmpdir(), `finch-rt-${process.pid}-${process.hrtime.bigint()}.sqlite3`);
  await fs.rm(tmp, { force: true });
  await x('VACUUM INTO ?', [tmp]);
  const buf = await fs.readFile(tmp);
  await fs.rm(tmp, { force: true });
  return new Uint8Array(buf);
}

/** Wrap DB bytes into a `.finch` via the REAL web `buildPack`. A FIXED
 *  `exportedAt` and zip entry date keep the pack bytes the same across runs. */
async function buildFinch(dbBytes: Uint8Array): Promise<Uint8Array> {
  const { bytes } = await buildPack({
    dbBytes,
    attachmentFiles: [],
    meta: { appVersion: '1.0.0', schemaVersion: SCHEMA_VERSION, exportedAt: '2026-06-14T00:00:00Z', rowCounts: {} },
    entryDate: new Date(FIXTURE_TIME),
  });
  return bytes;
}

async function writeRoundtripFixtures(appFix: string): Promise<void> {
  await fs.mkdir(appFix, { recursive: true });

  // sample.finch — a CLEAN pack (audit passes; loadPack projects + persists).
  {
    const driver = await openDb(':memory:');
    applyPragmaBootstrap(driver);
    const x = execFor(driver);
    await applySchema(x);
    await stampFreshLedger(x);
    await addLedger(x, 'l1', 'SGD');
    await addAccount(x, 'a1', 'l1');
    await addAccount(x, 'a2', 'l1');
    await addCategory(x, 'c1', 'l1');
    await ensureSystemCategories(x, 'l1');
    await postSimple(x, { ledgerId: 'l1', accountId: 'a1', amount: -25, date: '2026-05-01', description: 'Coffee', categoryId: 'c1', skipRules: true });
    await postSimple(x, { ledgerId: 'l1', accountId: 'a1', amount: -10, date: '2026-05-02', description: 'Lunch', categoryId: 'c1', skipRules: true });
    await postSimple(x, { ledgerId: 'l1', accountId: 'a1', amount: 100, date: '2026-05-03', description: 'Pay', categoryId: 'c1', skipRules: true });
    await restampSqlNow(x);
    const problems = await auditLedger(x, 'l1', { checkBalances: true });
    if (problems.length) throw new Error(`sample.finch DB is not clean: ${JSON.stringify(problems)}`);
    await fs.writeFile(path.join(appFix, 'sample.finch'), await buildFinch(await dbBytesViaVacuum(x)));
    driver.close();
  }

  // dirty.finch — one unbalanced sealed entry (legs sum to -5) → audit fails.
  {
    const driver = await openDb(':memory:');
    applyPragmaBootstrap(driver);
    const x = execFor(driver);
    await applySchema(x);
    await stampFreshLedger(x);
    await addLedger(x, 'l1', 'SGD');
    await addAccount(x, 'a1', 'l1');
    await addCategory(x, 'c1', 'l1');
    await x('DROP TRIGGER tr_entry_seal');          // the seal trigger would reject an unbalanced entry
    await rawEntry(x, 'e1', 'l1');
    await rawLeg(x, 'p1', 'e1', 'a1', null, -10, -10, 0);
    await rawLeg(x, 'p2', 'e1', null, 'c1', 5, 5, 1);  // sum = -5 → unbalanced
    await seal(x, 'e1');
    await restampSqlNow(x);
    const problems = await auditLedger(x, 'l1', { checkBalances: true });
    if (!problems.length) throw new Error('dirty.finch DB unexpectedly passed the audit');
    await fs.writeFile(path.join(appFix, 'dirty.finch'), await buildFinch(await dbBytesViaVacuum(x)));
    driver.close();
  }
}

// ───────────────────────── write-side round-trip parity ─────────────────────────

// A canonical, id-/timestamp-agnostic snapshot of the DB. Entries nest their
// postings (both minus random ids); timestamps collapse to booleans; all numbers
// render as fixed "%.6f" strings so the Swift port can compare structurally
// without float/JSON-format drift. Domain tables keep their (arg-provided) ids.
const num = (v: unknown): string | null => (v == null ? null : Number(v).toFixed(6));

async function canonicalState(x: Exec): Promise<Record<string, unknown>> {
  const rows = (sql: string, b: unknown[] = []) => x(sql, b as never);
  const entries = await rows('SELECT * FROM entries');
  const entryObjs = [];
  for (const e of entries) {
    const ps = await rows('SELECT account_id, category_id, amount, currency, amount_base, exchange_rate, orig_amount, orig_currency, memo, cleared_at, sort_order FROM postings WHERE entry_id = ? ORDER BY sort_order', [e.id]);
    entryObjs.push({
      ledger_id: e.ledger_id, date: e.date, time: e.time ?? null, description: e.description ?? null,
      kind: e.kind, status: e.status, counterparty_id: e.counterparty_id ?? null,
      refunded_entry_id: e.refunded_entry_id ?? null, source_template_id: e.source_template_id ?? null,
      occurrence_date: e.occurrence_date ?? null,
      notes: e.notes ?? null, applied_rule_ids: e.applied_rule_ids ?? null,
      reviewed: e.reviewed_at != null, sealed: Number(e.sealed),
      postings: ps.map((p) => ({
        account_id: p.account_id ?? null, category_id: p.category_id ?? null, amount: num(p.amount),
        currency: p.currency, amount_base: num(p.amount_base), exchange_rate: num(p.exchange_rate),
        orig_amount: num(p.orig_amount), orig_currency: p.orig_currency ?? null, memo: p.memo ?? null,
        cleared: p.cleared_at != null, sort_order: Number(p.sort_order),
      })),
    });
  }
  // Content tuple (id-free, order-independent of dictionary key order) so the
  // Swift port can reproduce the exact same entry ordering.
  const ekey = (o: { date: unknown; kind: unknown; description: unknown; postings: { account_id: unknown; category_id: unknown; amount_base: unknown }[] }) =>
    `${o.date}|${o.kind}|${o.description ?? ''}|` +
    o.postings.map((p) => `${p.account_id ?? ''}:${p.category_id ?? ''}:${p.amount_base ?? ''}`).join(';');
  entryObjs.sort((a, b) => (ekey(a) < ekey(b) ? -1 : ekey(a) > ekey(b) ? 1 : 0));

  const map = (rs: Record<string, unknown>[], cols: Record<string, (r: Record<string, unknown>) => unknown>) =>
    rs.map((r) => Object.fromEntries(Object.entries(cols).map(([k, f]) => [k, f(r)])));

  return {
    entries: entryObjs,
    ledgers: map(await rows('SELECT * FROM ledgers ORDER BY id'), { id: (r) => r.id, name: (r) => r.name, base: (r) => r.base_currency, is_default: (r) => Number(r.is_default), color: (r) => r.color ?? null, tagline: (r) => r.tagline ?? null }),
    account_groups: map(await rows('SELECT * FROM account_groups ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, name: (r) => r.name, sort_order: (r) => Number(r.sort_order) }),
    accounts: map(await rows('SELECT * FROM accounts ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, group_id: (r) => r.group_id ?? null, name: (r) => r.name, type: (r) => r.type, currency: (r) => r.currency, current_balance: (r) => num(r.current_balance), sort_order: (r) => Number(r.sort_order), include_in_net_worth: (r) => Number(r.include_in_net_worth), is_active: (r) => Number(r.is_active), archived: (r) => r.archived_at != null, last_reconciled_at: (r) => r.last_reconciled_at ?? null }),
    categories: map(await rows('SELECT * FROM categories ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, parent_id: (r) => r.parent_id ?? null, name: (r) => r.name, kind: (r) => r.kind, system: (r) => r.system ?? null, sort_order: (r) => Number(r.sort_order) }),
    counterparties: map(await rows('SELECT * FROM counterparties ORDER BY id'), { id: (r) => r.id, name: (r) => r.name, is_verified: (r) => Number(r.is_verified) }),
    tags: map(await rows('SELECT * FROM tags ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, name: (r) => r.name, color: (r) => r.color ?? null }),
    budgets: map(await rows('SELECT * FROM budgets ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, group_id: (r) => r.group_id ?? null, name: (r) => r.name, kind: (r) => r.kind, amount: (r) => num(r.amount), saved: (r) => num(r.saved), frequency: (r) => r.frequency, start_date: (r) => r.start_date, start_time: (r) => r.start_time ?? null, end_date: (r) => r.end_date ?? null, end_time: (r) => r.end_time ?? null, is_recurring: (r) => Number(r.is_recurring), rollover: (r) => Number(r.rollover), account_ids: (r) => r.account_ids ?? null, category_ids: (r) => r.category_ids ?? null, warning_pct: (r) => num(r.warning_pct), pending_amount: (r) => num(r.pending_amount) }),
    budget_groups: map(await rows('SELECT * FROM budget_groups ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, name: (r) => r.name, sort_order: (r) => Number(r.sort_order) }),
    holdings: map(await rows('SELECT * FROM holdings ORDER BY id'), { id: (r) => r.id, account_id: (r) => r.account_id, symbol: (r) => r.symbol, shares: (r) => num(r.shares), cost_basis: (r) => num(r.cost_basis), currency: (r) => r.currency, last_price: (r) => num(r.last_price) }),
    exchange_rates: map(await rows('SELECT * FROM exchange_rates ORDER BY date, currency'), { date: (r) => r.date, currency: (r) => r.currency, rate: (r) => num(r.rate), source: (r) => r.source ?? null }),
    scheduled_templates: map(await rows('SELECT * FROM scheduled_templates ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, name: (r) => r.name, kind: (r) => r.kind, amount: (r) => num(r.amount), frequency: (r) => r.frequency, day_of_month: (r) => Number(r.day_of_month), account_id: (r) => r.account_id, from_account_id: (r) => r.from_account_id ?? null, start_date: (r) => r.start_date ?? null, is_active: (r) => Number(r.is_active), splits_enabled: (r) => Number(r.splits_enabled) }),
    rules: map(await rows('SELECT * FROM rules ORDER BY id'), { id: (r) => r.id, ledger_id: (r) => r.ledger_id, priority: (r) => Number(r.priority), condition: (r) => JSON.parse(String(r.condition)), actions: (r) => JSON.parse(String(r.actions)), is_active: (r) => Number(r.is_active) }),
    app_state: map(await rows('SELECT * FROM app_state ORDER BY key'), { key: (r) => r.key, value: (r) => r.value }),
  };
}

// A fixed-id base seed (raw SQL, run identically on both sides) for the entities
// whose handlers generate random ids — the ledger, the three system equity
// categories (resolved by `system` marker, so postOpening/postAdjustment REUSE
// these instead of minting random ones), the user categories, and the accounts.
// createCategory/createLedger/ensureSystemCategories mint random ids, so they
// can't be referenced by a fixed id in later steps; seeding sidesteps that and
// keeps canonicalState comparable.
const N = "datetime('now')";
const SEED_SQL: string[] = [
  `INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES ('personal','Personal','USD',1,${N},${N})`,
  `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,system,created_at,updated_at) VALUES ('sys-open','personal',NULL,'Opening balance','equity',9000,'opening',${N},${N})`,
  `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,system,created_at,updated_at) VALUES ('sys-adj','personal',NULL,'Balance adjustment','equity',9001,'adjustment',${N},${N})`,
  `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,system,created_at,updated_at) VALUES ('sys-fx','personal',NULL,'FX gain/loss','equity',9002,'fx',${N},${N})`,
  `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES ('food','personal',NULL,'Food','expense',0,${N},${N})`,
  `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES ('pay','personal',NULL,'Salary','income',1,${N},${N})`,
  `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES ('fun','personal',NULL,'Fun','expense',2,${N},${N})`,
  `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('a1','personal','Checking','cash','USD',0,0,1,1,${N},${N})`,
  `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('a2','personal','Savings','savings','USD',0,1,1,1,${N},${N})`,
  `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('a3','personal','Brokerage','investment','USD',0,2,1,1,${N},${N})`,
  // KRW, which has no static fallback rate — the no-rate refusal below.
  `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('a4','personal','Seoul','cash','KRW',0,3,1,1,${N},${N})`,
  // VND, unrated until a rate dated after its transfer appears — the both-amounts transfer below.
  `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('a5','personal','Hanoi','cash','VND',0,4,1,1,${N},${N})`,
  // A yen ledger (0 decimals) and a dinar ledger (3), for the minor-unit
  // tolerances (#758). Their system categories are seeded for the same reason
  // as personal's: minted ones would carry random ids.
  // yu1 (a dollar card in the yen ledger) is for the minor-unit storage steps (#926).
  // The x accounts are for the transfers between the two ledgers (#1044), so the
  // balances the steps before them pin stay as they were.
  ...minorUnitLedgerSeed('yen', 'JPY', 'y', [['y1', 'JPY'], ['y2', 'JPY'], ['yu1', 'USD'],
    ['yx1', 'JPY'], ['yx2', 'JPY'], ['yxu', 'USD']]),
  ...minorUnitLedgerSeed('dinar', 'BHD', 'd', [['d1', 'BHD'], ['d2', 'BHD'], ['du1', 'USD'], ['du2', 'USD'],
    ['dx1', 'BHD'], ['dx2', 'BHD'], ['dxu', 'USD']]),
];

function minorUnitLedgerSeed(id: string, base: string, p: string, accounts: [string, string][]): string[] {
  const cat = (cid: string, name: string, kind: string, order: number, system: string | null) =>
    `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,system,created_at,updated_at) VALUES ('${cid}','${id}',NULL,'${name}','${kind}',${order},${system ? `'${system}'` : 'NULL'},${N},${N})`;
  return [
    `INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES ('${id}','${id}','${base}',0,${N},${N})`,
    cat(`${p}-sys-open`, 'Opening balance', 'equity', 9000, 'opening'),
    cat(`${p}-sys-adj`, 'Balance adjustment', 'equity', 9001, 'adjustment'),
    cat(`${p}-sys-fx`, 'FX gain/loss', 'equity', 9002, 'fx'),
    // Where the money of a transfer between ledgers goes (#1044).
    cat(`${p}-sys-inter`, 'Between ledgers', 'equity', 9003, 'interledger'),
    cat(`${p}-food`, 'Food', 'expense', 0, null),
    cat(`${p}-fun`, 'Fun', 'expense', 1, null),
    ...accounts.map(([aid, ccy], i) =>
      `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('${aid}','${id}','${aid}','cash','${ccy}',0,${i},1,1,${N},${N})`),
  ];
}

/** A deterministic write-action sequence over the seeded fixed ids. Every entity
 *  it creates is either arg-id-honoring (counterparty/tag/budget/group/scheduled/
 *  rule) or an entry/posting (canonicalState nests those minus ids). No action
 *  references a randomly-generated id, so web + Swift converge on one end state. */
const WRITE_SEQUENCE: { action: string; args: Record<string, unknown>; expectError?: string }[] = [
  { action: 'createCounterparty', args: { id: 'cp1', name: 'Starbucks' } },
  { action: 'createTag', args: { id: 'tg1', ledgerId: 'personal', name: 'work', color: '#f00' } },
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: -25, merchant: 'Coffee', categoryId: 'food', date: '2026-05-01', skipRules: true } },
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: 2000, merchant: 'Pay', categoryId: 'pay', date: '2026-05-02', kind: 'income', skipRules: true } },
  { action: 'createTransfer', args: { fromAccountId: 'a1', toAccountId: 'a2', fromAmount: 500, date: '2026-05-03' } },
  { action: 'createBudget', args: { id: 'b1', ledgerId: 'personal', name: 'Food', type: 'expense', amount: 300, categoryIds: ['food'], startDate: '2026-01-01' } },
  // A budget whose cycle turns over at 09:30 rather than midnight — the only
  // difference from b1, so the fixture pins that start_time survives the write
  // path and lands in canonical state on both stacks.
  { action: 'createBudget', args: { id: 'b2', ledgerId: 'personal', name: 'Lunch', type: 'expense', amount: 120, categoryIds: ['food'], startDate: '2026-01-01', startTime: '09:30' } },
  { action: 'createBudgetGroup', args: { id: 'bg1', ledgerId: 'personal', name: 'Essentials' } },
  { action: 'setExchangeRate', args: { date: '2026-05-01', currency: 'EUR', rate: 1.1 } },
  { action: 'setDisplayCurrency', args: { ledgerId: 'personal', currency: 'USD' } },
  { action: 'createScheduled', args: { id: 's1', ledgerId: 'personal', name: 'Rent', type: 'expense', amount: 1500, frequency: 'monthly', dayOfMonth: 1, accountId: 'a1', startDate: '2026-01-01' } },
  { action: 'createRule', args: { id: 'r1', ledgerId: 'personal', name: 'Coffee', condition: { field: 'merchant', op: 'contains', value: 'coffee' }, actions: [{ type: 'set_category', categoryId: 'food' }] } },
  { action: 'adjustAccountBalance', args: { accountId: 'a2', targetBalance: 600, date: '2026-05-04' } },
  // bulkRecategorize over that adjustment: skipped, not a failed batch (it books
  // against the ledger's own equity category).
  { action: 'bulkRecategorize', args: { ids: ['$lastAccountPosting'], categoryId: 'fun' } },
  // Stateful chain: split the just-added tx (id resolved at runtime, identically
  // on both sides) — exercises setTransactionSplits against the oracle.
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: -100, merchant: 'SplitMe', categoryId: 'food', date: '2026-05-05', skipRules: true } },
  { action: 'setTransactionSplits', args: { id: '$lastAccountPosting', splits: [{ categoryId: 'food', amount: -60 }, { categoryId: 'pay', amount: -40 }] } },
  // An amount-only edit keeps both category legs, re-scaled 60:40 (it used to
  // collapse the split into its first category).
  { action: 'updateTransaction', args: { id: '$lastAccountPosting', patch: { amount: -150 } } },
  // Confirm the income tx via its account-posting id (re-uses the same chain pattern).
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: -7, merchant: 'Pending', categoryId: 'food', date: '2026-05-06', status: 'pending', skipRules: true } },
  { action: 'setReviewed', args: { id: '$lastAccountPosting', reviewed: true } },
  // Rules-on-insert: r1 (Coffee→food) exists by now; this tx omits skipRules, so
  // the postEntry hook fires — categoryId 'pay' is re-pointed to 'food' and
  // applied_rule_ids stamps 'r1'. Verified byte-for-byte against the oracle.
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: -8, merchant: 'Morning Coffee', categoryId: 'pay', date: '2026-05-07' } },
  // Cross-currency: a JPY purchase on a USD account. Exercises the foreign-
  // currency path — orig_amount/orig_currency carried, native+base derived via
  // rateToHub (a JPY rate is set first so the conversion is deterministic), plus
  // the FX residue. No rate row is written by the conversion. Verified byte-for-
  // byte against the oracle.
  { action: 'setExchangeRate', args: { date: '2026-05-08', currency: 'JPY', rate: 0.0065 } },
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: -3820, currency: 'JPY', merchant: 'Yodobashi', categoryId: 'food', date: '2026-05-08', skipRules: true } },
  // Clear the income tx, then reconcile a2 to a statement balance — exercises
  // setCleared + reconcileAccount (posts a cleared 'reconcile' adjustment for the
  // gap) byte-for-byte against the oracle.
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a2', amount: -30, merchant: 'ClearMe', categoryId: 'food', date: '2026-05-09', skipRules: true } },
  { action: 'setCleared', args: { id: '$lastAccountPosting', cleared: true } },
  // Reconcile's "add missing": booked cleared in the same write (cleared: true).
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a2', amount: -12, merchant: 'OnStatement', categoryId: 'food', date: '2026-05-10', skipRules: true, cleared: true } },
  { action: 'reconcileAccount', args: { accountId: 'a2', statementBalance: 500, statementDate: '2026-05-31', statementTime: '09:15', postAdjustment: true } },

  // Holdings on an investment account — exercises create/setPrice/update (these
  // tables were previously never seeded by the oracle).
  { action: 'createHolding', args: { id: 'h1', ledgerId: 'personal', accountId: 'a3', symbol: 'vti', shares: 10, costBasis: 2000 } },
  { action: 'setHoldingPrice', args: { id: 'h1', price: 250, date: '2026-05-10' } },
  { action: 'updateHolding', args: { id: 'h1', patch: { shares: 12 } } },

  // More action coverage.
  { action: 'verifyCounterparty', args: { id: 'cp1' } },

  // bulkRecategorize on a CLEARED transaction — byte-verifies that the rebuild
  // preserves cleared_at (the leg-metadata fix), then tag it.
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: -40, merchant: 'Recat', categoryId: 'food', date: '2026-05-11', time: '10:00', skipRules: true } },
  { action: 'setCleared', args: { id: '$lastAccountPosting', cleared: true } },
  { action: 'bulkRecategorize', args: { ids: ['$lastAccountPosting'], categoryId: 'fun' } },
  { action: 'setTransactionTags', args: { id: '$lastAccountPosting', tagIds: ['tg1'] } },

  // --- Parity expansion: high-risk actions the oracle didn't cover (2026-06-20) ---
  // NOTE: createAccount-with-openingBalance is intentionally NOT here — its
  // opening-equity entry is stamped with the wall-clock date (no date arg), so it
  // makes the fixture non-reproducible across days. Pinning it would need an
  // engine change (an opening-date arg).
  // updateCategory reparenting: food > fun > pay — exercises the cycle + depth-cap
  // math (pay lands at depth 3, the limit). No kind enforcement on reparent.
  { action: 'updateCategory', args: { id: 'fun', patch: { parentId: 'food' } } },
  { action: 'updateCategory', args: { id: 'pay', patch: { parentId: 'fun' } } },
  // updateTransaction foreign-currency re-lock: edit a JPY entry's amount + date,
  // re-deriving amount_base via an FX lookup at the new date.
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a1', amount: -2000, currency: 'JPY', merchant: 'Relock', categoryId: 'food', date: '2026-05-12', skipRules: true } },
  { action: 'updateTransaction', args: { id: '$lastAccountPosting', patch: { amount: -5000, date: '2026-05-13' } } },
  // Split tender: one purchase paid from TWO accounts (Task 4's manual path —
  // `accounts` instead of a single `accountId`). ONE entry, two account legs
  // (-120/-80 of -200) plus one auto-balanced category leg. `currency` sent
  // explicitly, the same way the Add sheet does for a split (with no single
  // account, there's no account currency to default to). First parity-oracle
  // coverage for this path — until fix round 2, web's `addTransaction` action
  // had no `accounts` branch at all (see task-11-report.md "Correction 1").
  { action: 'addTransaction', args: { ledgerId: 'personal', accounts: [{ accountId: 'a1', amount: -120 }, { accountId: 'a2', amount: -80 }], currency: 'USD', amount: -200, merchant: 'Furniture', categoryId: 'fun', date: '2026-05-14', skipRules: true } },
  // A second template (s2), created BEFORE the split CRUD below so it is still
  // active — and NOT split-enabled — when the generateDueScheduled sweep runs.
  // (s1 becomes splits_enabled=1 in that block, so it's skipped by generateDue;
  // s2 is what actually produces rows below.)
  { action: 'createScheduled', args: { id: 's2', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 45, frequency: 'monthly', dayOfMonth: 15, accountId: 'a2', startDate: '2026-01-15' } },
  // No exchange rate for the pair: a KRW purchase on a4 (KRW has no rows and no
  // static fallback) is REFUSED — it used to book ₩50,000 as 50,000 USD and pin a
  // 1.0 KRW rate. `expectError` steps must throw that code and leave no trace
  // (each side rolls the step back, as the real write path does). s4 is the same
  // account as a template: generateDueScheduled below skips its Feb–Apr
  // occurrences rather than failing the sweep, and pins no KRW rate.
  // A 1:1 KRW row left by pre-#820 code ('derived', exactly 1) is in the table and
  // changes none of that: the lookup skips 'derived' rows, so it books nothing.
  { action: 'setExchangeRate', args: { date: '2026-05-14', currency: 'KRW', rate: 1, source: 'derived' } },
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a4', amount: -50000, merchant: 'Seoul', categoryId: 'food', date: '2026-05-15', skipRules: true }, expectError: 'error.fx.noRate' },
  { action: 'createScheduled', args: { id: 's4', ledgerId: 'personal', name: 'Seoul rent', type: 'expense', amount: 500000, frequency: 'monthly', dayOfMonth: 10, accountId: 'a4', startDate: '2026-02-10' } },
  // A transfer INTO the unrated a5. With only the sent amount there is nothing
  // to convert $100 by: refused. With BOTH amounts typed, the two imply the rate,
  // so the VND leg is valued at the $100 that left — balanced, no FX leg, no VND
  // rate saved. Moving its date re-values the legs, still without a VND rate.
  { action: 'createTransfer', args: { fromAccountId: 'a1', toAccountId: 'a5', fromAmount: 100, date: '2026-05-16' }, expectError: 'error.fx.noRate' },
  { action: 'createTransfer', args: { fromAccountId: 'a1', toAccountId: 'a5', fromAmount: 100, toAmount: 2500000, date: '2026-05-16' } },
  { action: 'updateTransaction', args: { id: '$lastAccountPosting', patch: { date: '2026-05-17' } } },
  // Then a VND rate appears, dated AFTER the transfer (a September refresh).
  // Nothing below may reach forward to it: a note edit leaves the legs as booked;
  // a date move that still precedes it keeps the VND leg worth the dollars; so do
  // both amounts changed (each leg used to scale its own old base, leaving an FX
  // leg) and changeLedgerBase at the end. No VND rate is saved under May.
  { action: 'setExchangeRate', args: { date: '2026-09-01', currency: 'VND', rate: 0.00004 } },
  { action: 'updateTransfer', args: { id: '$lastAccountPosting', patch: { note: 'Hanoi' } } },
  { action: 'updateTransaction', args: { id: '$lastAccountPosting', patch: { date: '2026-05-18' } } },
  { action: 'updateTransfer', args: { id: '$lastAccountPosting', patch: { fromAmount: 120, toAmount: 2800000 } } },
  // scheduled split CRUD (add/update/remove → leaves one split on s1).
  { action: 'addScheduledSplit', args: { templateId: 's1', accountId: 'a2', pct: 40 } },
  { action: 'addScheduledSplit', args: { templateId: 's1', accountId: 'a3', pct: 25 } },
  { action: 'updateScheduledSplit', args: { templateId: 's1', index: 0, pct: 30 } },
  { action: 'removeScheduledSplit', args: { templateId: 's1', index: 1 } },
  // A THIRD template (s3): income + splits_enabled, actually POSTED below — the
  // path Task 11 changed from "N unrelated entries" to "one entry, N account
  // legs" (parity fixtures never exercised this before; s1 is expense-typed and
  // is only ever split-CRUD'd above, never posted, and s2 above is unsplit).
  // Split-enabled ⇒ generateDueScheduled below skips it too, same as s1.
  { action: 'createScheduled', args: { id: 's3', ledgerId: 'personal', name: 'Salary', type: 'income', amount: 3000, frequency: 'monthly', dayOfMonth: 25, accountId: 'a1', startDate: '2026-01-25' } },
  { action: 'addScheduledSplit', args: { templateId: 's3', accountId: 'a2', pct: 60 } },
  { action: 'addScheduledSplit', args: { templateId: 's3', accountId: 'a3', pct: 40 } },
  // generateDueScheduled with an explicit `today` (deterministic). s1 is
  // skipped entirely — generateDue skips split-enabled templates, and s1 just
  // became one above — so this is NOT "s1's Jan–Apr occurrences" (the old
  // comment here claimed that; it stopped being true the moment the split CRUD
  // above was added). It's s2 (monthly, dayOfMonth 15, startDate 2026-01-15)
  // that actually generates rows: Jan–Apr occurrences, exercising the
  // date-dedup + occurrence math end to end.
  // `time` pinned for the same reason `today` is: postings now always carry one,
  // and an unpinned "now" would make this fixture differ on every regeneration.
  { action: 'generateDueScheduled', args: { today: '2026-04-15', time: '09:00' } },
  // Cancel the last generated row (s2's April occurrence): the delete records a
  // skip in app_state, so the same sweep run again does not post it back.
  { action: 'deleteTransactionSkippingOccurrence', args: { id: '$lastAccountPosting', today: '2026-04-15' } },
  { action: 'generateDueScheduled', args: { today: '2026-04-15', time: '09:00' } },
  // postScheduled with a PINNED date — reproducible offline now that the action
  // takes an explicit date, so it finally gets a parity gate (it was excluded
  // before: it used to stamp `new Date()`, making it non-reproducible offline).
  { action: 'postScheduled', args: { templateId: 's2', date: '2026-05-20', time: '10:15' } },
  { action: 'postScheduled', args: { templateId: 's2', date: '2026-05-21', time: '10:16', occurrenceDate: '2026-05-18' } },
  // s3 (income, 60/40 split across a2/a3) — ONE entry with two account legs plus
  // the auto-balanced category leg, not two unrelated entries. This is the
  // Task 11 code path; first parity coverage for it.
  { action: 'postScheduled', args: { templateId: 's3', date: '2026-05-25', time: '11:00' } },
  // addTransaction/createTransfer carrying sourceTemplateId + occurrenceDate —
  // the write path the shipped UI actually uses ("Post now" on the Scheduled
  // calendar opens a prefilled edit sheet; saving it calls addTransaction /
  // createTransfer with the link), as opposed to the silent postScheduled path
  // exercised above.
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a2', amount: -45, merchant: 'Gym', categoryId: 'fun', date: '2026-05-25', sourceTemplateId: 's2', occurrenceDate: '2026-05-22', skipRules: true } },
  { action: 'createTransfer', args: { fromAccountId: 'a1', toAccountId: 'a2', fromAmount: 1500, date: '2026-06-03', sourceTemplateId: 's1', occurrenceDate: '2026-06-01' } },
  // Reorder support (drag-to-reorder): the new sortOrder patch fields on
  // updateAccount + updateAccountGroup (and createAccountGroup, prior uncovered).
  { action: 'createAccountGroup', args: { id: 'ag1', ledgerId: 'personal', name: 'Cash Group' } },
  { action: 'updateAccountGroup', args: { id: 'ag1', patch: { sortOrder: 5 } } },
  { action: 'updateAccount', args: { id: 'a1', patch: { groupId: 'ag1', sortOrder: 3 } } },
  { action: 'updateBudgetGroup', args: { id: 'bg1', patch: { sortOrder: 4 } } },   // budget-group reorder parity
  // changeLedgerBase — the highest-risk action: re-derive EVERY entry's amount_base
  // from USD to EUR (mass FX conversion + rounding + FX-residue drop/recompute).
  // Needs an EUR rate on/before every entry date (the earliest are the Jan
  // generateDue occurrences) — seed one at 2026-01-01.
  { action: 'setExchangeRate', args: { date: '2026-01-01', currency: 'EUR', rate: 1.08 } },
  // A KRW rate mistyped ten times too high books a taxi at it (−20,000 × 0.0072 =
  // −144 USD). Then, with the rate corrected, the refused purchase books at the
  // corrected one (−50,000 × 0.00072 = −36 USD) although the taxi shares its date:
  // the taxi used to save a copy of 0.0072 under that date, which outranked the
  // correction. A closer rate dated between them wins the same way (−30,000 ×
  // 0.00075 = −22.50). The base change then re-derives everything.
  { action: 'setExchangeRate', args: { date: '2026-05-01', currency: 'KRW', rate: 0.0072, source: 'manual' } },
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a4', amount: -20000, merchant: 'Seoul taxi', categoryId: 'food', date: '2026-05-15', skipRules: true } },
  { action: 'setExchangeRate', args: { date: '2026-05-01', currency: 'KRW', rate: 0.00072 } },
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a4', amount: -50000, merchant: 'Seoul', categoryId: 'food', date: '2026-05-15', skipRules: true } },
  { action: 'setExchangeRate', args: { date: '2026-05-12', currency: 'KRW', rate: 0.00075, source: 'manual' } },
  { action: 'addTransaction', args: { ledgerId: 'personal', accountId: 'a4', amount: -30000, merchant: 'Seoul market', categoryId: 'food', date: '2026-05-15', skipRules: true } },
  // Confirm all of the ledger's pending rows (the generated ones included).
  { action: 'confirmAllPending', args: { ledgerId: 'personal' } },
  // Budgets b1/b2 convert with the base (they used to keep their USD numbers).
  { action: 'changeLedgerBase', args: { ledgerId: 'personal', newBase: 'EUR' } },
  // The base change left fx rounding legs on the KRW purchases. That residue is
  // not a category: these re-categorise them (both used to do nothing, because
  // the fx leg made each one read as a split).
  { action: 'updateTransaction', args: { id: '$postingOf:Seoul market', patch: { category: 'fun' } } },
  { action: 'bulkRecategorize', args: { ids: ['$postingOf:Seoul'], categoryId: 'fun' } },

  // --- Minor-unit tolerances (#758): each check allows half the smallest unit of
  // the currency its amounts are in, so both engines are compared on that line.
  // Five steps flip against the old flat 0.005 (marked FLIPS); four are refused
  // or accepted under both rules and pin an edge of the new one (marked BOTH);
  // the other four are setup.
  // Yen ledger: half a yen per figure.
  // Setup.
  { action: 'addTransaction', args: { ledgerId: 'yen', accountId: 'y1', amount: -1000, merchant: 'Ramen', categoryId: 'y-food', date: '2026-06-01', skipRules: true } },
  // BOTH: 1.1 off over two splits is past half a yen × 2 — refused under both rules.
  { action: 'setTransactionSplits', args: { id: '$lastAccountPosting', splits: [{ categoryId: 'y-food', amount: -600 }, { categoryId: 'y-fun', amount: -398.9 }] }, expectError: 'error.split.sumMismatch' },
  // FLIPS: 0.4 off is accepted (a flat 0.005 refused it).
  { action: 'setTransactionSplits', args: { id: '$lastAccountPosting', splits: [{ categoryId: 'y-food', amount: -600 }, { categoryId: 'y-fun', amount: -399.6 }] } },
  // FLIPS: an accounts split 0.4 off is accepted (a flat 0.005 refused it).
  { action: 'addTransaction', args: { ledgerId: 'yen', accounts: [{ accountId: 'y1', amount: -600 }, { accountId: 'y2', amount: -400.4 }], currency: 'JPY', amount: -1000, merchant: 'Izakaya', categoryId: 'y-fun', date: '2026-06-02', skipRules: true } },
  // Setup, then FLIPS: a sub-yen cleared balance reconciled to a whole-yen
  // statement posts no adjustment (a flat 0.005 posted one of 0.30). Since #926
  // the -1000.3 is stored as -1000, so no sub-yen remainder reaches the check;
  // the step now pins that whole-yen storage.
  { action: 'addTransaction', args: { ledgerId: 'yen', accountId: 'y2', amount: -1000.3, merchant: 'Konbini', categoryId: 'y-food', date: '2026-06-03', skipRules: true, cleared: true } },
  { action: 'reconcileAccount', args: { accountId: 'y2', statementBalance: -1000, statementDate: '2026-06-30', postAdjustment: true } },
  // Dinar ledger: half a fils per figure.
  // Setup.
  { action: 'addTransaction', args: { ledgerId: 'dinar', accountId: 'd1', amount: -10, merchant: 'Souq', categoryId: 'd-food', date: '2026-06-01', skipRules: true } },
  // FLIPS: two fils off is refused (a flat 0.005 accepted it).
  { action: 'setTransactionSplits', args: { id: '$lastAccountPosting', splits: [{ categoryId: 'd-food', amount: -6.002 }, { categoryId: 'd-fun', amount: -4 }] }, expectError: 'error.split.sumMismatch' },
  // BOTH: 0.0008 off, inside half a fils × 2 — accepted under both rules.
  { action: 'setTransactionSplits', args: { id: '$lastAccountPosting', splits: [{ categoryId: 'd-food', amount: -6.0008 }, { categoryId: 'd-fun', amount: -4 }] } },
  // FLIPS: an accounts split two fils off is refused (a flat 0.005 accepted it).
  { action: 'addTransaction', args: { ledgerId: 'dinar', accounts: [{ accountId: 'd1', amount: -6.002 }, { accountId: 'd2', amount: -4 }], currency: 'BHD', amount: -10, merchant: 'Bazaar', categoryId: 'd-fun', date: '2026-06-02', skipRules: true }, expectError: 'error.split.accountsMismatch' },
  // Setup: a dinar rate, for the converted figures below.
  { action: 'setExchangeRate', args: { date: '2026-06-01', currency: 'BHD', rate: 2.65 } },
  // BOTH: dollar shares in the dinar ledger. Each is rounded to the fils on
  // conversion since #926 ($10.00 → 3.774, $19.01 → 7.174 = 10.948; $29.01 →
  // 10.947): at most half a fils out per figure, so accepted. (Before #926 they
  // were rounded to the cent and a converted figure kept a half-cent allowance.)
  { action: 'addTransaction', args: { ledgerId: 'dinar', accounts: [{ accountId: 'du1', amount: -10 }, { accountId: 'du2', amount: -19.01 }], currency: 'USD', amount: -29.01, merchant: 'Duty free', categoryId: 'd-fun', date: '2026-06-03', skipRules: true } },
  // Dinar shares with a dollar total. Only the stated $29.01 is converted, to
  // 10.947 since #926. Shares of 10.945 are two fils off and refused (#758's
  // half-cent allowance for a converted figure accepted them); shares of 10.947
  // are accepted.
  { action: 'addTransaction', args: { ledgerId: 'dinar', accounts: [{ accountId: 'd1', amount: -3.77 }, { accountId: 'd2', amount: -7.175 }], currency: 'USD', amount: -29.01, merchant: 'Gold souq', categoryId: 'd-fun', date: '2026-06-04', skipRules: true }, expectError: 'error.split.accountsMismatch' },
  { action: 'addTransaction', args: { ledgerId: 'dinar', accounts: [{ accountId: 'd1', amount: -3.772 }, { accountId: 'd2', amount: -7.175 }], currency: 'USD', amount: -29.01, merchant: 'Gold souq', categoryId: 'd-fun', date: '2026-06-04', skipRules: true } },

  // --- Minor-unit storage (#926): every amount is stored to its own currency's
  // precision, so 3-decimal and 0-decimal amounts are compared as stored. The
  // USD steps above are the "dollars unchanged" check: their figures are
  // exactly what they were before #926.
  // A 1.234-dinar purchase, stored as 1.234 (it was 1.23), three times: the
  // account balance is -3.702 (a balance kept to the cent drifted to -3.69).
  { action: 'addTransaction', args: { ledgerId: 'dinar', accountId: 'd2', amount: -1.234, merchant: 'Bakery', categoryId: 'd-food', date: '2026-06-05', skipRules: true } },
  { action: 'addTransaction', args: { ledgerId: 'dinar', accountId: 'd2', amount: -1.234, merchant: 'Bakery 2', categoryId: 'd-food', date: '2026-06-05', skipRules: true } },
  { action: 'addTransaction', args: { ledgerId: 'dinar', accountId: 'd2', amount: -1.234, merchant: 'Bakery 3', categoryId: 'd-food', date: '2026-06-05', skipRules: true, cleared: true } },
  // A fils split of the last purchase.
  { action: 'setTransactionSplits', args: { id: '$lastAccountPosting', splits: [{ categoryId: 'd-food', amount: -0.611 }, { categoryId: 'd-fun', amount: -0.623 }] } },
  // A dollar purchase in the dinar ledger: $10.01 → 3.777 BHD (was 3.78).
  { action: 'addTransaction', args: { ledgerId: 'dinar', accountId: 'du1', amount: -10.01, merchant: 'Airport', categoryId: 'd-fun', date: '2026-06-06', skipRules: true } },
  // A dinar transfer, then rescaled from one side: 2.468 on both legs, no fx leg
  // (the to-leg used to be rescaled to 2.47).
  { action: 'createTransfer', args: { fromAccountId: 'd1', toAccountId: 'd2', fromAmount: 1.234, date: '2026-06-07' } },
  { action: 'updateTransfer', args: { id: '$lastAccountPosting', patch: { fromAmount: 2.468 } } },
  // A one-fils reconcile adjustment, and a balance adjustment to a fils target.
  { action: 'reconcileAccount', args: { accountId: 'd2', statementBalance: -3.703, statementDate: '2026-06-30', postAdjustment: true } },
  { action: 'adjustAccountBalance', args: { accountId: 'd1', targetBalance: -5.555, date: '2026-06-30' } },
  // A dollar purchase in the yen ledger: $10.01 at 149.2537 yen is ¥1,494 (was
  // ¥1,494.03).
  { action: 'setExchangeRate', args: { date: '2026-06-01', currency: 'JPY', rate: 0.0067 } },
  { action: 'addTransaction', args: { ledgerId: 'yen', accountId: 'yu1', amount: -10.01, merchant: 'Vending', categoryId: 'y-food', date: '2026-06-06', skipRules: true } },
  // --- Same-currency transfers compared as stored (#928): each side rounded to
  // its currency's minor units, then equal, or refused.
  // 10.004 out, 10.006 in would be saved as 10.00 and 10.01: refused. (The web
  // saved it; FinchCore's shape check already refused it.)
  { action: 'createTransfer', args: { fromAccountId: 'a1', toAccountId: 'a2', fromAmount: 10.004, toAmount: 10.006, date: '2026-06-08' }, expectError: 'error.transfer.sameCurrencyMismatch' },
  // 10.00 out, 10.004 in are both $10.00: accepted, stored equal.
  { action: 'createTransfer', args: { fromAccountId: 'a1', toAccountId: 'a2', fromAmount: 10, toAmount: 10.004, date: '2026-06-08' } },
  // 3.00 edited on one side to 0.105: the other side is the same $0.11, not a
  // ratio-scaled copy that rounds to $0.10.
  { action: 'createTransfer', args: { fromAccountId: 'a1', toAccountId: 'a2', fromAmount: 3, date: '2026-06-08' } },
  { action: 'updateTransfer', args: { id: '$lastAccountPosting', patch: { fromAmount: 0.105 } } },
  // A dinar 1.234 out, 1.230 in: refused (both saved it with a 0.004 fx leg);
  // 1.234 / 1.234 is accepted.
  { action: 'createTransfer', args: { fromAccountId: 'd1', toAccountId: 'd2', fromAmount: 1.234, toAmount: 1.23, date: '2026-06-08' }, expectError: 'error.transfer.sameCurrencyMismatch' },
  { action: 'createTransfer', args: { fromAccountId: 'd1', toAccountId: 'd2', fromAmount: 1.234, toAmount: 1.234, date: '2026-06-08' } },
  { action: 'updateTransfer', args: { id: '$lastAccountPosting', patch: { fromAmount: 1.234, toAmount: 1.23 } }, expectError: 'error.transfer.sameCurrencyMismatch' },
  // Two dollar cards in the dinar ledger, 10.00 / 10.004: one amount, valued
  // once (3.774 both sides), so no fx leg (it was 3.774 against 3.775).
  { action: 'createTransfer', args: { fromAccountId: 'du1', toAccountId: 'du2', fromAmount: 10, toAmount: 10.004, date: '2026-06-08' } },

  // --- auto_post semantics (#1015): auto_post=1 materializes due occurrences
  // confirmed (balances move); auto_post=0 materializes them pending. Both
  // simple entries and transfers are pinned.
  //
  // The mark (#1058): the sweeps above left `scheduledAutoPostThrough` at
  // 2026-04-15, so these start in January and book May 1 alone, and the two that
  // auto-post are recorded in `scheduledAutoPostSince` from April 16. (s4's three
  // dates without a rate stay in `scheduledRefused` throughout.) May 5 is
  // before every other active template's next uncovered occurrence, so only these
  // four generate here.
  { action: 'createScheduled', args: { id: 's-auto', ledgerId: 'personal', name: 'Auto bill', type: 'expense', amount: 30, frequency: 'monthly', dayOfMonth: 1, accountId: 'a2', autoPost: true, startDate: '2026-01-01' } },
  { action: 'createScheduled', args: { id: 's-manual', ledgerId: 'personal', name: 'Manual bill', type: 'expense', amount: 20, frequency: 'monthly', dayOfMonth: 1, accountId: 'a2', autoPost: false, startDate: '2026-01-01' } },
  { action: 'createScheduled', args: { id: 's-auto-xfer', ledgerId: 'personal', name: 'Auto sweep', type: 'transfer', amount: 10, frequency: 'monthly', dayOfMonth: 1, accountId: 'a2', fromAccountId: 'a1', autoPost: true, startDate: '2026-01-01' } },
  { action: 'createScheduled', args: { id: 's-manual-xfer', ledgerId: 'personal', name: 'Manual sweep', type: 'transfer', amount: 15, frequency: 'monthly', dayOfMonth: 1, accountId: 'a2', fromAccountId: 'a1', autoPost: false, startDate: '2026-01-01' } },
  { action: 'generateDueScheduled', args: { today: '2026-05-05', time: '09:00' } },

  // --- Transfers between ledgers confirm as a pair (#1044), between the yen and
  // the dinar ledger, so each half has its own base currency. Each half is
  // described by the account on the other side ("yen · yx1"), which is how
  // $postingOf names one half. The first two pairs are dated after June 15, so the
  // "due" step at the end can't confirm a half these steps should have.
  // From the receiving side: '$lastAccountPosting' is the half that arrives in dx1.
  { action: 'createInterledgerTransfer', args: { fromAccountId: 'yx1', toAccountId: 'dx1', fromAmount: 1500, toAmount: 3.805, date: '2026-06-21', status: 'pending' } },
  { action: 'confirmTransaction', args: { id: '$lastAccountPosting' } },
  // From the sending side (dx2's half, "yen · yx2"), with a merchant: that half is
  // renamed and linked, yx2's half is confirmed and keeps its own name.
  { action: 'createInterledgerTransfer', args: { fromAccountId: 'dx2', toAccountId: 'yx2', fromAmount: 5.25, toAmount: 2070, date: '2026-06-22', status: 'pending' } },
  { action: 'confirmPendingWithMerchant', args: { id: '$postingOf:yen · yx2', counterpartyId: 'cp1' } },
  // Every pending row of the dinar ledger: the pair is confirmed on both sides
  // (two dollar cards, neither in its ledger's base currency), and the yen
  // ledger's own pending row is not.
  { action: 'addTransaction', args: { ledgerId: 'yen', accountId: 'yx1', amount: -800, merchant: 'Bento', categoryId: 'y-food', date: '2026-06-20', status: 'pending', skipRules: true } },
  { action: 'createInterledgerTransfer', args: { fromAccountId: 'yxu', toAccountId: 'dxu', fromAmount: 20, toAmount: 20, date: '2026-06-12', status: 'pending' } },
  { action: 'confirmAllPending', args: { ledgerId: 'dinar' } },
  // What is due in the yen ledger by June 15: the first pair is confirmed on both
  // sides. The pair dated the 20th, Bento, and the dinar ledger's own due row all
  // stay pending. A day that does not exist is refused.
  { action: 'addTransaction', args: { ledgerId: 'dinar', accountId: 'dx1', amount: -1.5, merchant: 'Kiosk', categoryId: 'd-food', date: '2026-06-13', status: 'pending', skipRules: true } },
  { action: 'createInterledgerTransfer', args: { fromAccountId: 'yx1', toAccountId: 'dxu', fromAmount: 3000, toAmount: 19.5, date: '2026-06-13', status: 'pending' } },
  { action: 'createInterledgerTransfer', args: { fromAccountId: 'dx1', toAccountId: 'yxu', fromAmount: 2.5, toAmount: 6.63, date: '2026-06-20', status: 'pending' } },
  { action: 'confirmAllPending', args: { ledgerId: 'yen', dueAsOf: '2026-02-30' }, expectError: 'error.invalidArgs' },
  { action: 'confirmAllPending', args: { ledgerId: 'yen', dueAsOf: '2026-06-15' } },
];

/** Resolve `$lastAccountPosting` to the most-recent account-leg posting id (the
 *  same logical row on web + Swift), so the declarative sequence can chain. */
async function resolveArgs(x: Exec, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  let cached: string | undefined;
  const lastPosting = async () => {
    if (cached === undefined) {
      const r = await x('SELECT id FROM postings WHERE account_id IS NOT NULL ORDER BY rowid DESC LIMIT 1', []);
      cached = String(r[0].id);
    }
    return cached;
  };
  // `$postingOf:<description>` — the account-leg posting of the entry with that
  // description. For steps after a base change, which rebuilds postings in an
  // order that follows each engine's random entry ids, so "last" names a
  // different row on each side.
  const postingOf = async (description: string) => {
    const r = await x(
      'SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.description = ? AND p.account_id IS NOT NULL ORDER BY p.sort_order LIMIT 1',
      [description],
    );
    return String(r[0].id);
  };
  const one = async (e: unknown) => {
    if (e === '$lastAccountPosting') return lastPosting();
    if (typeof e === 'string' && e.startsWith('$postingOf:')) return postingOf(e.slice('$postingOf:'.length));
    return e;
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    // Resolve the placeholder inside arrays too (e.g. bulkRecategorize.ids).
    out[k] = Array.isArray(v) ? await Promise.all(v.map(one)) : await one(v);
  }
  return out;
}

async function writeWriteParityFixture(out: string): Promise<void> {
  const driver = await openDb(':memory:');
  applyPragmaBootstrap(driver);
  const x = execFor(driver);
  await applySchema(x);
  await stampFreshLedger(x);
  for (const sql of SEED_SQL) await x(sql, []);
  for (const step of WRITE_SEQUENCE) {
    const args = await resolveArgs(x, step.args);
    if (!step.expectError) { await applyMutation(x, step.action, args); continue; }
    // The server wraps every mutation in BEGIN/COMMIT (and Swift's Apply in a
    // write transaction), so a refused step leaves nothing behind; mirror that.
    await x('SAVEPOINT expect_error', []);
    const code = await applyMutation(x, step.action, args).then(() => null, (e) => (e as { code?: string }).code ?? String(e));
    await x('ROLLBACK TO expect_error', []);
    await x('RELEASE expect_error', []);
    if (code !== step.expectError) throw new Error(`${step.action}: expected ${step.expectError}, got ${code ?? 'success'}`);
  }
  const expected = await canonicalState(x);
  const dir = path.join(out, 'writeparity');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'sequence.json'),
    JSON.stringify({ seedSql: SEED_SQL, sequence: WRITE_SEQUENCE, expected }, null, 2) + '\n');
  driver.close();
}

/** The ISO 4217 minor-units exceptions table, sorted for byte-stable output.
 *  CurrencyParityTests compares FinchCore's Swift copy against this file. */
async function writeCurrencyFixture(out: string): Promise<void> {
  const { MINOR_UNIT_EXCEPTIONS } = await import('@/shared/currency');
  const sorted = Object.fromEntries(
    Object.entries(MINOR_UNIT_EXCEPTIONS).sort(([a], [b]) => a.localeCompare(b)),
  );
  await fs.writeFile(path.join(out, 'currency-minor-units.json'), JSON.stringify(sorted, null, 2) + '\n');
}

/** Write every fixture under `root` (laid out like the repo). Returns the
 *  audit codes no recipe tripped; the CLI exits 2 when there are any. */
export async function exportFixtures(
  root: string = REPO_ROOT,
  log: (line: string) => void = console.log,
): Promise<{ uncoveredAuditCodes: string[] }> {
  const out = outDirs(root);
  await fs.mkdir(out.parity, { recursive: true });
  await deterministic(() => writeWriteParityFixture(out.parity));
  log('  write-parity fixture: sequence.json');
  await writeCurrencyFixture(out.parity);
  log('  currency fixture: currency-minor-units.json');
  const sel = await writeSelectorFixtures(out.parity);
  const aud = await deterministic(() => writeAuditFixtures(out.parity));
  const proj = await deterministic(() => writeProjectionFixture(out.parity));
  const iosRows = await deterministic(() => writeIosRowsFixture(out.parity));
  await deterministic(() => writeRoundtripFixtures(out.app));
  log('  round-trip fixtures: sample.finch + dirty.finch');
  log(`  projection fixture: ${proj} txns`);
  log(`  ios-rows fixture: ${iosRows} txns + CSV`);
  const allCodes = ['unsealed', 'unbalanced', 'too-few-legs', 'no-account-leg', 'currency-mismatch',
    'cross-ledger', 'base-identity', 'kind-shape', 'trial-balance', 'balance-drift'];
  const missing = allCodes.filter((c) => !aud.covered.has(c));
  log(`export-fixtures: wrote ${sel} selector fixtures + ${aud.count} audit fixtures → ${path.relative(process.cwd(), out.parity)}`);
  log(`  audit codes covered: ${[...aud.covered].sort().join(', ')}`);
  return { uncoveredAuditCodes: missing };
}

if (import.meta.main) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : REPO_ROOT;
  exportFixtures(root).then(({ uncoveredAuditCodes }) => {
    if (uncoveredAuditCodes.length) {
      console.error(`  !! UNCOVERED audit codes: ${uncoveredAuditCodes.join(', ')}`);
      process.exit(2);
    }
  }, (e) => { console.error(e); process.exit(1); });
}
