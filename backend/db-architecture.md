# Database layer architecture

> **Status:** post-refactor (2026-06). The `backend/db/` directory is layered: `core/` → `domain/` → `mutate.ts`.

This is the contributor-facing reference for the post-refactor layout. The agent-facing orientation lives in `backend/AGENTS.md`; this document is the deeper dive.

## Layers

### `backend/db/core/` — the DB engine

Plain DB access. No business logic, no knowledge of any specific domain.

| File | Purpose |
|---|---|
| `driver.ts` | Cross-runtime SQLite driver (`better-sqlite3` server, `bun:sqlite` tests) |
| `schema.ts` | Canonical `SCHEMA`, `SCHEMA_VERSION`, `MIGRATIONS`, `migrate()`, `applySchema()` |
| `entries.ts` | Posting logic, `recomputeAccountFromPostings`, `auditLedger`, `rebuildEntry` |
| `entries-schema.ts` | The schema DDL for entries / postings / entry_attachments / entries_fts |
| `repo.ts` | `Exec`, `Row`, `SqlBind` (`ProjectedState`, what the server answers with, is in `shared/types/state.ts`) |
| `seed.ts` | `seedReference`, `insertTransactions`, `seedTransactionTags` |
| `server.ts` | `getServerDb`, `withWrite`, `getCachedAudit`, `importDbBytes`, `exportDbBytes` |
| `paths.ts` | File path resolution for attachments |
| `sealed-entry.ts` | The two-phase sealed-insert helpers (`insertSealedEntry`, `appendResidueIfNeeded`) |
| `checksum.ts` | Checksum for pack import/export |
| `pack.ts` | Pack format (`.finch` files) |
| `test-utils.ts` | `bareDb`, `freshDb`, `seededDb`, `seededAndAudited` (the test harness) |

The `I18nError` class and the wire-format helpers (`fromWireError`, `toWireError`) live outside it, in `shared/i18n-error.ts` — they're shared with the client (`frontend/lib/api-client.ts`) and the route handler (`backend/api/mutate/route.ts`), so they sit outside the DB engine.

**Cannot import from `domain/*`.**

### `backend/db/domain/` — per-domain slices

One folder per first-class domain. Each folder is self-contained. There are 14 first-class domains: `accounts/`, `accountGroups/`, `transactions/`, `budgets/`, `budgetGroups/`, `categories/`, `counterparties/`, `tags/`, `rules/`, `scheduled/`, `transfers/`, `holdings/`, `attachments/`, `ledgers/`.

> **Note:** `accountGroups/` and `budgetGroups/` are first-class domains with their own `queries.ts`, and their types in `shared/types/` — they are *not* merged into `accounts/` or `budgets/`.

| Domain | What it owns |
|---|---|
| `accounts/` | Account rows + create/update/archive/unarchive/delete; I18nError codes |
| `accountGroups/` | Account-group rows + create/update/delete |
| `transactions/` | Transaction (entry + postings) rows, addTransaction / updateTransaction / deleteTransaction / setCleared / setReviewed / markAllReviewed / reconcileAccount / bulkRecategorize / confirmTransaction / confirmPendingWithMerchant / confirmAllPending / adjustAccountBalance / removeAttachment; I18nError codes |
| `budgets/` | Budget rows; I18nError codes |
| `budgetGroups/` | Budget-group rows |
| `categories/` | Category rows + 3-level depth helpers (in `_depth.ts`); I18nError codes |
| `counterparties/` | Counterparty rows + verify/unverify |
| `tags/` | Tag rows |
| `rules/` | Conditional rules + backfill |
| `scheduled/` | Scheduled templates + postScheduled + generateDueScheduled (honours app_state `scheduledSkips`; never books before `scheduledAutoPostThrough`, see `auto-post-mark.ts`) + deleteTransactionSkippingOccurrence / deleteTransactions (helpers in `_helpers.ts`) |
| `transfers/` | Transfer rows; I18nError codes |
| `holdings/` | Holding rows + price updates |
| `attachments/` | Attachment rows + file resolution; I18nError codes |
| `ledgers/` | Ledger rows + recomputeAmountBases; I18nError codes |

The actual SQL (`q*` functions) lives in `backend/db/queries/<x>.ts` — a sibling of `core/`. Each per-domain `domain/<x>/queries.ts` is a thin re-export shim:

```ts
// backend/db/domain/accounts/queries.ts
export * from '@/backend/db/queries/accounts';
```

The row, patch and input types are in `shared/types/<x>.ts`, imported straight from there by both sides. A domain keeps a `types.ts` only for shapes no screen uses (`attachments`, `rules`, `scheduled`, `transactions`), and its shim re-exports those.

The rest of `backend/` (`api/`, `rates/`, `report/`) should import from `backend/db/domain/<x>/queries` (the shim), not from `backend/db/queries/<x>` (the engine-internal file). The shim is the public read-API surface.

**`errors.ts` is optional.** Domains that throw I18nErrors have one (e.g. `accounts`, `transactions`, `budgets`, `categories`, `transfers`, `attachments`, `ledgers`). Domains whose handlers only do SQL and never throw (`tags`, `counterparties`, `holdings`, `rules`, `accountGroups`, `budgetGroups`) omit it.

**`mutations.ts` is optional.** Domains that have wire actions have one. `budgetGroups/` is currently read-only on the wire and omits it.

Per-domain folder structure (when fully populated):

```
domain/<x>/
├── queries.ts        # re-exports from backend/db/queries/<x>.ts
├── queries.test.ts   # tests for queries (4 domains have these)
├── types.ts          # shapes only the server uses (no SQL imports) — optional; the rest is in shared/types/<x>.ts
├── errors.ts         # I18nError code constants (as const) — optional
├── mutations.ts      # per-action handlers (a `handlers` map keyed by ActionName) — optional
└── mutations.test.ts # tests for the per-action handlers (7 domains have these)
```

Plus two escape hatches:

- `domain/_shared/` — cross-cutting helpers used by more than one domain. Currently: `with-dedup-message.ts`, `tx-touches.ts`, `post-helpers.ts` (postSingle), `reset-tables.ts` (resetDb), `backup-config.ts` (mergeBackupConfig), `attachment-cleanup.ts` (unlinkAttachmentFiles), `mobile-tabs.ts` (setMobileTabIds), `accepted.ts` (which amounts, days and times a request may bring; what is stored already is never judged), `caller-id.ts` (alreadyAdded: an add that is sent again), `open-occurrence.ts` (whether a scheduled date can still be posted, for Post and for an add linked to it), `picked-merchant.ts` (keepPickedMerchant), `undo-offer.ts` (the delete that can still be undone, below). Any domain can import from these.
- `domain/_app/` — app-wide singletons: `system` (exchange rates, in `system.ts`), `appState` (the `app_state` table, in `appState.ts`), `metadata` (db_metadata, in `metadata.ts` + `metadata.types.ts`), `export` (CSV export, in `export.ts` + `export.types.ts`), `fetched-rates` (which currencies `backend/rates/` fetches, and storing the answer: written past the dispatcher, so not counted as a user's change). Not first-class domains. `edit-transaction.ts` is the transaction view's one save (`editTransaction`): it composes the handlers of `transactions/`, `transfers/` and `tags/` in one savepoint, and refuses to write over a value that changed since the view read it. `edit-transaction-args.ts` reads the request strictly: anything it doesn't understand is refused with `error.invalidArgs`. `undo-delete.ts` reads what a delete takes and puts it back (below). The `_app/mutations.ts` file owns the other mutations that target these (`setExchangeRate`, `deleteExchangeRate`, `setMobileTabIds`, `setDisplayCurrency`, `setBackupFrequency`, `setBackupRetention`, `reset`).

Plus the central types file:

- `shared/api/actions.ts` — the discriminated `Args` union keyed by action name. The wire contract for `/api/mutate`. `ActionName = keyof Args`; `ArgsFor<A> = Args[A]` is the per-action args shape. There is also `shared/api/actions.test.ts` — a union-shape smoke test that asserts the union is exhaustive and non-overlapping.

### `backend/db/mutate.ts` — the thin dispatcher

53 lines. Imports per-domain `handlers` maps and merges them into one `ALL` map. The `applyMutation(exec, action, args)` function looks up the action in `ALL` and dispatches.

**The only file that knows about all 74 actions.**

### The route layer (outside `backend/db/`)

`backend/api/mutate/route.ts` calls `applyMutation(exec, action, args)`. It catches errors and uses `toWireError` (from `shared/i18n-error.ts`) to serialize I18nError to the wire shape. What each route takes and answers is described in `shared/api/index.ts`, and the compiler holds the route to it (`backend/api-route.ts`).

## Undo after a delete

Every action that deletes transactions runs inside `undoable`
(`domain/_app/undo-delete.ts`): `deleteTransaction`, `deleteTransactionSkippingOccurrence`,
`deleteTransactions`, `deleteTransfer` and `deleteInterledgerTransfer`. It reads what the
delete will take, and the answer carries a token (header `x-finch-undo`). `undoDelete` with
that token puts everything back in one write. The rows never leave the server, so a request
can't bring rows of its own. A new action that deletes transactions goes through `undoable`
too; one that deletes them along with something else (a ledger, a reset) doesn't.

- **What comes back**, under the same ids: entries, postings, tags, receipts, both halves of a
  transfer between ledgers, the links the delete cleared on rows that stayed
  (`refunded_entry_id`, `group_id`), and the scheduled dates it skipped, if they weren't
  skipped before. A new table or link that hangs off an entry has to be added there.
- **Balances** are recomputed. **Budgets** get the figures they had before the delete: a
  recount would apply today's limit to old periods. A period that closed in between is closed
  again by `withWrite`, with the transactions in it.
- **One offer at a time**, in memory (`domain/_shared/undo-offer.ts`), for `UNDO_HOLD_MS`.
  `withWrite` ends it after any write that counted as a user's change, except `KEEPS_UNDO`
  (`shared/undo.ts`: a reviewed or cleared mark), and after any write that added or removed
  entries. So a scheduled run ends it only when it booked something, and fetched exchange
  rates don't. Opening the ledger again ends it too: that is an import, a restore or a restart.
- **Refused** with `error.undo.stale` when the token isn't the open offer's, or when an id is
  taken or something a row needs is gone. A token that has been used already is answered as
  done and writes nothing, so asking again after a lost answer is safe.
- **Receipt files** stay until the offer ends. `<ledger file>.undo.json` lists them beside the
  ledger meanwhile, and opening the ledger removes what a stopped server left. A file that a
  receipt still names is never removed.
- **An entry that wouldn't pass the seal again** (one from a damaged file) is deleted without
  an offer.

The native engine's `TransactionUndo` is the model; nothing of the offer is in the ledger.

## Layer rules (enforced by ESLint)

| From | To | Allowed? |
|---|---|---|
| `core/*` | `core/*` | ✓ |
| `core/*` | `domain/*` | ✗ (no domain knowledge in core) |
| `domain/<x>/` | same domain (`<x>/`) | ✓ |
| `domain/<x>/` | `core/*` | ✓ |
| `domain/<x>/` | `domain/_shared/` | ✓ |
| `domain/<x>/` | `domain/_app/` | ✓ |
| `domain/<x>/` | `shared/api/actions.ts` | ✓ |
| `domain/<x>/` | sibling domain `domain/<y>/` | ⚠ — 5 known cross-domain deps use direct `queries` imports today (`accounts → accountGroups`, `transactions → attachments`, `budgets → budgetGroups`, `rules → counterparties`, `scheduled → counterparties`); a future PR introduces `domain/<x>/_deps.ts` re-exports to formalize this |
| `backend/db/*` | `shared/*` | ✓ |
| `backend/api/*` and `backend/`'s other files | `backend/db/domain/<x>/queries` | ✓ (read queries are public) |
| `backend/api/*` and `backend/`'s other files | `backend/db/domain/<x>/mutations` | ✗ — use the wire-level `@/backend/db/mutate.applyMutation` instead |
| `backend/api/*` and `backend/`'s other files | `backend/db/core/*` | ✓ |
| `backend/api/*` and `backend/`'s other files | `backend/db/mutate.ts` | ✓ (the public entry point) |
| `backend/*` | `frontend/*` | ✗, types too |
| `frontend/*` | `backend/*` | ✗, types too: what both use is in `shared/`. Except `app/api/*`, which passes the handlers on to Next.js, `proxy.ts`, scripts and tests |

The last two rows are held by `frontend/lib/boundary.test.ts`, which reads every import.

## Wire shape (preserved bit-for-bit from the pre-refactor code)

```
POST /api/mutate
  { action: "archiveAccount", args: { id: "acct-xyz" } }

→ withWrite((exec) => applyMutation(exec, body.action, body.args))
→ mutate.ts: looks up 'archiveAccount' in the merged ALL map
→ domain/accounts/mutations.ts: handlers.archiveAccount(exec, args)
→ domain/accounts/queries.ts → @/backend/db/queries/accounts → qArchiveAccount(exec, args.id)
→ SQL: UPDATE accounts SET is_active = 0, archived_at = datetime('now') ...

Response (success):
  { ...projectedState... }

Response (I18nError — the engine refusing the request), status 400:
  { error: { code: "error.account.hasTransactions", params: {...}, message: "..." } }

Response (plain Error — an internal fault), status 500:
  { error: { message: "Budget not found" } }  // same shape, no code (backend/api-error.ts)
```

## Worked example: adding a new action to the `tags` domain

Scenario: add a `mergeTags(sourceId, targetId)` action that reassigns all transactions from `sourceId` to `targetId` and deletes the source. Tags currently has no `errors.ts` and no `mutations.test.ts`, so this example also shows how a domain graduates from a "SQL-only" shape to the full shape.

1. **Add the args type** to `shared/types/tags.ts`:
   ```ts
   export interface MergeTagsArgs { sourceId: string; targetId: string; }
   ```

2. **Add the row to the central Args map** in `shared/api/actions.ts`:
   ```ts
   import type { MergeTagsArgs, ... } from '@/shared/types/tags';

   export type Args = {
     // ...existing entries...
     mergeTags: MergeTagsArgs;
   };
   ```
   A new action doesn't raise `API_VERSION`; changing what an existing one takes or means can (`shared/api/version.ts`).

   `tsc` will fail at the dispatcher if you forget this — the `Handler<A>` constraint enforces that every action in `Args` is reachable from the merged `ALL` map.

3. **Add the query function** in `backend/db/queries/tags.ts` (the SQL home), then re-export it via `domain/tags/queries.ts`:
   ```ts
   // backend/db/queries/tags.ts
   export async function qMergeTags(exec: Exec, sourceId: string, targetId: string): Promise<void> {
     // BEGIN; UPDATE entry_tags SET tag_id = targetId WHERE tag_id = sourceId; DELETE FROM tags WHERE id = sourceId; COMMIT;
   }
   ```
   The `domain/tags/queries.ts` shim (`export * from '@/backend/db/queries/tags'`) auto-picks it up.

4. **Create `domain/tags/errors.ts`** (graduating from the "no errors" shape):
   ```ts
   export const TAG_ERROR_CODES = {
     notFound: 'error.notFound.tag',
     mergeSelf: 'error.tag.mergeSelf',
   } as const;
   ```

5. **Add the handler** in `domain/tags/mutations.ts`:
   ```ts
   import { I18nError } from '@/shared/i18n-error';
   import { TAG_ERROR_CODES } from './errors';
   import { qMergeTags } from './queries';

   export const handlers = {
     // ...existing handlers...
     mergeTags: async (exec, args: Args['mergeTags']) => {
       if (args.sourceId === args.targetId) {
         throw new I18nError(TAG_ERROR_CODES.mergeSelf, {}, 'Cannot merge a tag into itself');
       }
       await qMergeTags(exec, args.sourceId, args.targetId);
     },
   } satisfies Partial<{ [K in ActionName]: Handler<K> }>;
   ```

6. **Add a test** in `domain/tags/mutations.test.ts` (newly created):
   ```ts
   test('mergeTags reassigns and deletes', async () => { ... });
   test('mergeTags throws I18nError when source === target', async () => { ... });
   ```

That's it. The `mutate.ts` dispatcher auto-picks up the new handler from the merged `ALL` map. The `applyMutation` function exposed by the route handler makes it reachable via `/api/mutate`. No dispatcher change needed.

## Test counts (post-refactor)

- Total: 533 pass / 0 fail
- Per-domain tests: split across `domain/<x>/{queries,mutations}.test.ts` and `domain/_app/{system,export}.test.ts` (only 4 domains have `queries.test.ts`; 7 domains have `mutations.test.ts` — the rest are read-only or have no test surface yet)
- Central types: `shared/api/actions.test.ts` (union-shape smoke test)
- Dispatcher tests: `backend/db/mutate.test.ts`
- Engine tests: `backend/db/{driver,migrate,pack,paths,seed,server,state,entries,import,metadata,autobackup,probe}.test.ts`
