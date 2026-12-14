# Contract and versions: the design (2026-12-15)

Issue #867, part of #861. It makes exact the decisions in
`plans/2026-12-14-web-resumes-contract-first.md` (cited below as "D1"–"D12").
It covers the version fields and checks, stamping, the `contract/` folder, the
migration format, the baseline upgrade, the overwrite warning, and the web's
read support. It changes no code. Section 11 lists the build issues that follow
from it. Section 10 lists what the owner still has to settle.

**In plain terms:**
- Every ledger file will say which finch it needs. An older finch refuses the
  file instead of guessing, and keeps it safe until you update.
- No app ever winds a file's version back.
- Both apps build a new ledger from one shared schema file.
- A web-made ledger is upgraded once to the same shape an iOS ledger already
  has. That upgrade runs under the one pragma setting that was measured not to
  lose postings, and it counts every row before it commits.
- An import warns you first when it would overwrite changes you haven't
  exported.

Line references are to `origin/feat/frontend` at `2b52347c`.

---

## 0. Decisions at a glance

| # | Item | Rule |
|---|---|---|
| 1 | Version fields | `db_metadata.schema_version` (exists) and `db_metadata.min_reader_version` (new), mirrored in the manifest. Kept as ISO-8601 UTC strings, compared byte-wise. |
| 1 | Files without the field | Their minimum reader is their own `schema_version`. Every file made before the contract is therefore readable by every checking build. |
| 1 | Kept-copy `"unknown"` manifest | The manifest claims nothing, so the check reads the database inside. |
| 2 | The check | It runs on a read-only connection before any pragma write, migration or seed, on open and on every import path, in both engines. It refuses when `min_reader_version > SCHEMA_VERSION`. |
| 2 | Refused live file | The file is protected: never written, never migrated, never shown. You can export it as-is, or replace it (a copy is kept first). |
| 2 | Rollout | The checking build is installed on iPhone, Mac and web before any PR that moves a version past `2026-10-19T00:00:00Z` merges. |
| 3 | Stamping | A version only ever moves up: `MAX(current, new)`. Only a completed step or a fresh database stamps it. The frozen iOS list stamps `FROZEN_VERSION` once, after it finishes. |
| 4 | Schema text | `contract/schema.sql` builds fresh databases only. `contract/baseline.sql` is frozen and pinned by hash. The Swift and TypeScript copies are generated and hash-checked. |
| 4 | Web and `contract/` | The web uses a generated TypeScript module inside `frontend/`. No Next config change and no runtime file reads. |
| 5 | Migration format | One folder per step. Plain SQL by default. Paired Swift + TypeScript steps carry a shared before/after fixture. The contract runner swallows no errors. |
| 6 | Baseline upgrade | One paired step `B`, in this order: add columns, rebuild `entries`, rebuild `categories`, create what's missing, rebuild FTS, repair `pending_kind`, check the shape, check the counts, stamp. `foreign_keys` is OFF before BEGIN and `legacy_alter_table` is ON. |
| 7 | Overwrite warning | `db_metadata.lineage` (export ids) and `db_metadata.change_count` (user changes since). A manual export starts a new lineage entry. Automatic backups never do. Every import path checks before it backs up or replaces anything. |
| 8 | Read support | The web projection, selectors (`purchaseKey`), audit (the interledger shape rule) and CSV handle interledger and grouped rows, joined to the parity gate, before `B` merges. The #872 locks stay. |

---

## 1. Version fields

### 1.1 Where they live

**In the database:** two columns of `db_metadata`, the single-row table both
engines already keep (`Schema.swift:359-370`, mirrored in the web `SCHEMA`):

| column | exists today | meaning |
|---|---|---|
| `schema_version TEXT NOT NULL` | yes | The newest contract version whose changes this file has. |
| `min_reader_version TEXT` | **no, added by step `B`** (§6) | The oldest `SCHEMA_VERSION` that can read and write this file correctly. NULL or absent means "see §1.4". |

**In the pack manifest** (`pack.ts:43-64`, `Pack.swift:230-283`):

| field | exists today | rule |
|---|---|---|
| `schema_version` | yes | Copied from the exported database's `db_metadata` (§3.1, S6), never from the app's constant. `"unknown"` for an as-is export (§1.5). |
| `min_reader_version` | **no, added in step 3** | Copied from the exported database. Omitted when the database has none, and for an as-is export. |

Both manifest fields are optional for readers. iOS decodes them with
`decodeIfPresent`, and the web types them `?: string`. An old reader ignores the
unknown key: `JSONDecoder` and `JSON.parse` both skip it.

**The database is authoritative.** The manifest copy exists so that a reader
can refuse early, before it extracts a large pack. When the two disagree, the
stricter value wins (§2.1).

**Contract invariant:** `db_metadata`, `db_metadata.schema_version` and
`db_metadata.min_reader_version` are never renamed, retyped or dropped by any
future step. They are the one thing every finch, past and future, must be able
to read.

### 1.2 Format: keep the timestamp strings

Versions stay `YYYY-MM-DDTHH:MM:SSZ`. They match
`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$` and are compared byte-wise, which is
`<`/`>` on strings in TypeScript and Swift, and `MAX()` under BINARY collation
in SQLite.

Reasons for not moving to integers:

1. The field already holds timestamps in every file. Old builds compare it as a
   string: the web at `server.ts:353` and in the runner at `schema.ts:887-891`.
   An integer such as `"3"` would compare as newer than `"2026-…"`, and `"10"`
   as older. An old web build would then skip all its migrations and re-stamp
   `2026-10-19T00:00:00Z` over it (`schema.ts:894`), lowering the version.
   Changing the format breaks exactly the builds that can't be fixed.
2. Fixed-width timestamps sort correctly and need no registry. Two branches
   pick different hours, and the generator (§4.2) refuses duplicates.
3. "Baseline + 1" is still a meaningful idea: it is the next step's timestamp.

**Classifying a stored value** (in `probe`, §2.1):

| stored `schema_version` | class | why |
|---|---|---|
| matches the ISO pattern | `version` | the normal case |
| matches `^\d+$` (`"2"` … `"7"`) | `prede` | These are web files from the 2026-05-27/28 integer era. **Measured:** `MAX('7','2026-10-19T00:00:00Z')` is `'7'`, so a plain comparison would call them *newer*. They predate double-entry, and the web already refuses them as not carry-forwardable (`server.ts:53-66`). They must never get the "update the app" message. |
| absent table, or no row | `version` with value `""` | a web file from before metadata existed; it sorts below everything |
| anything else | `malformed` | refused with "can't read this file's version" |

A `min_reader_version` that is present but not ISO is also `malformed`.

### 1.3 The constants each engine carries

All of them are generated from `contract/versions.json` (§4.2):

| constant | value | meaning |
|---|---|---|
| `FROZEN_VERSION` | `2026-10-19T00:00:00Z` | The last version before the contract. Every file in existence today carries it or an earlier one. The frozen iOS list stamps it (§3.3). |
| `BASELINE_VERSION` | set when step `B` merges. The examples use `2027-01-10T00:00:00Z`. | The version of contract step `B`, the first step. |
| `SCHEMA_VERSION` | the newest contract step's version (before step 5: `FROZEN_VERSION`) | What this build stamps, and **its reader version**: the build reads a file iff the file's minimum reader is ≤ this value. |
| `MIN_READER_VERSION` | the maximum `min_reader_version` declared by any contract step | What a fresh database is stamped with. |

### 1.4 Files written before the field existed

A file with no `min_reader_version` column, or a NULL in it, needs a reader at
least as new as its own `schema_version`:

```
effectiveMinReader(file) = file.min_reader_version ?? file.schema_version
```

Every file in existence today is at or below `FROZEN_VERSION`, which includes
iOS-shaped files with interledger rows. So every checking build reads every
existing file, and the web keeps showing iOS files with the #872 locks exactly
as now. A future file that somehow lacks the field (a bug) is refused by any
build older than its schema, which is the safe direction.

### 1.5 The kept-copy `"unknown"` manifest

`UnopenedCopies.pack` (`FinchStore+ImportExport.swift:458-480`) writes
`schema_version: "unknown"` and empty `row_counts`, and wire format §4.2 tells
readers to take the version from the database. That stays, with two
refinements:

- An as-is pack (a kept copy, or a refused live file, §2.3) **omits**
  `min_reader_version`. Readers treat an absent field, or `"unknown"` in either
  field, as making no claim.
- Wire format §4.2 says "after the import's own upgrade". That changes to
  "**before** any upgrade": the check reads the staged database's
  `db_metadata` on a read-only connection (§2.2). The step-3 build updates
  that sentence.

A kept copy that is too new for this build is refused like any other import:
nothing changes, and the copy stays listed. After an update, the same restore
works. If the copy's database can't be opened even read-only, the import fails
as it does today (`PackError.migrationFailed`). There is no version to check.

---

## 2. The checks

### 2.1 The rule

```
probe(path) -> Probe                      // read-only connection, no PRAGMA writes
  if no table outside sqlite_% exists      -> Fresh
  meta = SELECT * FROM db_metadata WHERE id = 1   (missing table or row -> schema "", minReader null)
  classify meta.schema_version (§1.2)      -> Prede | Malformed | ok
  m = column min_reader_version exists ? meta.min_reader_version : null
  if m != null and m not ISO               -> Malformed
  -> File(schema: s, minReader: m ?? s)

admit(probe, manifest?) -> Admit | Refuse(reason)
  Fresh                 -> Admit
  Prede                 -> Refuse(.predatesDoubleEntry)     // today's web message, both engines
  Malformed             -> Refuse(.unreadableVersion)
  File(s, m):
    floor = max(m, manifest?.min_reader_version if ISO else "")   // stricter wins
    floor > SCHEMA_VERSION -> Refuse(.needsNewerApp(floor))
    else                   -> Admit
```

`manifest.schema_version` never refuses anything. It is informational and may
be `"unknown"`.

**Why "read-only connection, no PRAGMA writes":** the web opens with
`applyPragmaBootstrap` (`server.ts:75`), which sets `journal_mode = WAL`. That
writes the file header of a non-WAL database. The probe must run before it. It
uses its own read-only connection, closes it, and only then opens the
read-write connection.

### 2.2 Where it runs: before any migration, everywhere

| path | today | the check goes |
|---|---|---|
| iOS launch, `FinchStore.bootstrap` (`FinchStore.swift:163-187`) | opens, runs `Migrations.runAll`, no check | before `DatabaseQueue(path:)` read-write and before `runAll` |
| iOS import, `FinchStore.stage` (`FinchStore+ImportExport.swift:59-79`), which serves file import, Backups restore, kept-copy restore and Force import | parse → extract → open+migrate | after `Pack.extract`, before `DatabaseQueue` + `runAll`. The manifest pre-check goes right after `Pack.parse`. |
| web open, `open()` (`server.ts:68-100`) | `applyPragmaBootstrap` → `assertCarryForwardable` → `applySchema` → `migrate` | first, before `applyPragmaBootstrap` |
| web `validateImportBytes` (`server.ts:323-376`), used by `/api/import` for both bare `.sqlite3` and `.finch` and by `/api/restore-backup` | `applySchema` and possibly `migrate` run **before** the version comparison at :353, and the comparison is `schema_version > SCHEMA_VERSION` | first, on the probe file, before `applyPragmaBootstrap`/`applySchema`. The string comparison at :353 is replaced by `admit`. |
| web `importPackBytesLocked` (`server.ts:440`) | `parsePack` | the manifest pre-check right after `parsePack` |

After step 5, `applySchema` no longer runs on existing files at all (§4.4). The
order is then always **probe → admit → (migrations) → audit → …**.

### 2.3 A refused live file: what "opens read-only" means concretely

D6 says a refused file "opens read-only with an 'update the app' message". A
file is refused exactly when this build can't promise to read it correctly:
that is the meaning of `min_reader_version`. So showing its ledger would mean
showing figures the build may be getting wrong. This design therefore reads
"read-only" as **protected and exportable, not displayed**. Open question 1
asks the owner to confirm this.

**iOS:**
- `bootstrap` does not open the file read-write. It does not migrate or seed.
  It sets `liveFileUnopened = true` and a new
  `@Published liveFileRefusal: VersionRefusal?` (floor, file `schema_version`).
  It sets `dataError` to the new message: *"This ledger was saved by a newer
  version of finch. Update finch to open it. Nothing in it has been changed."*
  The message is new copy, added in step 3, with zh.
- Because `liveFileUnopened` is set, the existing step-0 machinery already
  does the right thing: a restore or import keeps a copy of the file first
  (`UnopenedCopies.keep`, `FinchStore+ImportExport.swift:147-151`). The
  scheduled backup writes nothing (`AutoBackupManager.writeBackup` guards on
  `!store.ledgers.isEmpty`, `AutoBackupManager.swift:113`), and no write path
  has a `dbQueue`.
- **Still possible:** *Export a copy*, which packs the live file as-is by
  reusing `UnopenedCopies.pack`'s fold-then-pack path for the live file. It is
  an as-is pack (§1.5), and SQLite alone folds the `-wal`. Also *Restore a
  backup* and *Import*, each of which keeps a copy first, and browsing the
  Backups list.
- **Not possible:** any write, ambient side effects (pending-kind refresh,
  auto-post, rollover), the widget refresh (it keeps its last snapshot, which
  the build marks stale) and Spotlight indexing.

**Web:**
- `open()` probes. When it refuses, `getServerDb()` rejects with a typed
  `LedgerRefused { floor, schemaVersion }` and caches the refusal, not a
  connection.
- `/api/state` and `/api/db-info` return `409 { code: 'db.needsNewerApp', floor,
  schemaVersion }`. `StoreHydration` renders a full-page notice with the same
  copy as iOS and three actions: Export, Import, Restore backup.
- `/api/export` builds an as-is pack from a **read-only** connection with
  `VACUUM INTO`. Measured: this works on bun:sqlite 3.51.0 and better-sqlite3
  3.53.1, and folds an unflushed `-wal` (§12.2). It does no `stampExport` and
  no lineage write.
- `/api/import` and `/api/restore-backup` replace the file. Their safety
  snapshot (`autoBackupLocked({force:true})`, `server.ts:406, 484`) becomes an
  as-is pack of the refused file, built the same read-only way.
- `/api/mutate`, the attachments write route, the auto-backup schedule and the
  `rollBudgetsIfDue` call in `readState` all refuse with the same 409.

### 2.4 A refused import

The live file is untouched. The staged copy is deleted (or, for a refused kept
copy, simply left where it is). Both apps show *"This backup was saved by a
newer version of finch. Update finch to import it."* (new copy, step 3). No
read-only state is involved, because only the live file has one.

### 2.5 Rollout order

A finch build from before step 3 can't protect itself. It opens any file, runs
its whole migration list, and re-stamps `2026-10-19T00:00:00Z` over it. The
old web does this via `ensureMetadataRow` (`schema.ts:894`); old iOS does it in
every step's `ensureMetadataRow` (`Migrations.swift:31-209, 381-391`). So:

1. **Step 3 ships alone.** It writes nothing new. Files keep `FROZEN_VERSION`
   and get no new column. It only adds `probe`/`admit`, the refusal states, the
   never-lower stamping (§3.1) and the manifest fields (§1.1).
2. **It is installed before anything needs it:** on the iPhone and the Mac
   (TestFlight or a dev install), and deployed on the web server. The owner
   confirms each one. The build shows `Reads up to 2026-10-19T00:00:00Z` under
   Settings › Database info on iOS, and in `/api/db-info` on the web.
3. **The gate:** no PR that makes any file carry a version above
   `FROZEN_VERSION` may merge until the owner has confirmed (2). The first
   such PR is step 5. Its issue carries the checkbox *"checking build installed
   on iPhone, Mac and web"*, and the orchestrator does not merge it unticked.
4. After that, ordinary order is safe. A device that lags behind a later bump
   refuses the newer file (§2.3) rather than damaging it.

---

## 3. Stamping

### 3.1 The rules

- **S1. Only a completed step moves the version.** It does so inside the
  step's own transaction, as the step's last statement:

  ```sql
  UPDATE db_metadata
     SET schema_version     = MAX(schema_version, :stepVersion),
         min_reader_version = MAX(COALESCE(min_reader_version, ''), :stepMinReader),
         app_version        = :appVersion,
         updated_at         = :now
   WHERE id = 1;
  ```

  The `COALESCE` is required. **Measured:** `MAX(NULL, x)` is NULL.
  `min_reader_version` is only written once the column exists, which is from
  step `B` on (§6.2, step 1).
- **S2. A fresh database** is stamped with `schema_version = SCHEMA_VERSION`
  and `min_reader_version = MIN_READER_VERSION`. Before step 5, `schema.sql`
  has no `min_reader_version` column, so only `schema_version` is written.
- **S3. Nothing else writes either column.** On an existing file,
  `ensureMetadataRow` updates only `app_version` and `updated_at`, and inserts
  the row (S2 values) when it is missing. This fixes the web's unconditional
  re-stamp (`schema.ts:855-870`, called at `:894`) and iOS's `ON CONFLICT … SET
  schema_version = excluded.schema_version` (`Migrations.swift:381-391`).
  It lands in step 3.
- **S4. Each step declares its `min_reader_version`.** The default is its own
  version. Lower is allowed only with the older-reader proof of open
  question 3, which recommends always raising for now.
- **S5. The web's frozen legacy list** (`MIGRATIONS`, keys ≤ `FROZEN_VERSION`,
  `schema.ts:483-807`) keeps its per-version stamp at `schema.ts:927`, rewritten
  as S1 with `min = ''`. Those versions only run when they are above the file's
  own version, so this never lowers anything.
- **S6. An export copies the versions from the clone's `db_metadata`**, never
  from the app constant. Today the web uses `SCHEMA_VERSION` at `server.ts:842`
  and iOS uses `Schema.version` at `FinchStore+ImportExport.swift:250`. With
  never-lower stamping, a file can be newer than the app that exports it.
- **S7. A test on each engine** opens a file stamped above `SCHEMA_VERSION`
  (with an admitting floor), writes through the action chokepoint, exports, and
  asserts that both columns are unchanged in the file and in the manifest.

### 3.2 The frozen iOS GRDB list

Today, 15 of the 17 registered GRDB migrations (`Migrations.swift:18-226`)
re-stamp `Schema.version`, the moving constant. The last two don't. From step 4 on, `Schema.version` is generated and moves
forward, so the frozen list must not use it. The changes, and the only edits
the frozen bodies ever get:

1. **No per-step stamp.** Each `try Self.ensureMetadataRow(db)` inside a
   frozen body is removed. After `migrator.migrate(dbQueue)` returns, `runAll`
   stamps once: `schema_version = MAX(schema_version, FROZEN_VERSION)`, with the
   row inserted if missing.

   *Why once and not per step:* GRDB commits each migration on its own
   (`FinchStore.swift:178-180`). A per-step stamp can mark a half-migrated file
   as `FROZEN_VERSION` and then fail, and the web would skip its own
   `2026-10-19` repair on it (`schema.ts:490`, because `version <= cur`). That
   hazard exists today.
2. **Frozen DDL.** `baseline-2026-06-14` (`:18-21`) and `widenEntryKind`
   (`:442`) call `Schema.apply`. They switch to `BaselineSchema.apply`,
   generated from `contract/baseline.sql` (§4.1). A frozen step must keep
   creating the shape it was written for, not whatever the newest schema is.
3. **The gate** (from step 5): `runAll` runs the frozen list only when the
   file's `schema_version < BASELINE_VERSION`. A file at or above `B` has been
   through step `B` on one engine or the other, so its shape is the contract's,
   and a frozen step must never touch it. Without the gate,
   `baseline-2026-06-14` would `CREATE … IF NOT EXISTS` baseline objects into a
   later shape. That would bring back an object a later step dropped.

After the frozen list, `runAll` runs the contract steps (§5.4). They are not
GRDB migrations: GRDB identifiers aren't versions, and GRDB runs every
migration whose identifier is missing, regardless of the file's version.

Why `FROZEN_VERSION` and not `B` (D4 says "a fixed baseline version"): `B` is
claimed only by step `B` itself, after its shape check (§6.5). The frozen list
can stop partway, and a file it leaves at `FROZEN_VERSION` still runs `B`, which
converges it. Open question 8 records this reading of D4.

### 3.3 Worked examples

The examples use `B = 2027-01-10T00:00:00Z`, `B+1 = 2027-02-01T00:00:00Z` and
`B+2 = 2027-03-01T00:00:00Z`. Step `B+1` declares `min_reader = B+1`. Step
`B+2` declares `min_reader = B+2`, except in variant 1b.

**Example 1: a web file at B+1 opened by iOS at B+2.**

| step | `schema_version` | `min_reader_version` | what happens |
|---|---|---|---|
| file as the web left it | B+1 | B+1 | |
| probe / admit on iOS (`SCHEMA_VERSION` = B+2) | | | floor B+1 ≤ B+2 → admit |
| frozen GRDB list | | | skipped: B+1 ≥ B (§3.2.3). `grdb_migrations` is absent and stays absent. |
| contract steps > B+1 | B+2 | B+2 | step B+2 runs and stamps `MAX(B+1,B+2)` for both columns |
| exported, then imported on the web (`SCHEMA_VERSION` = B+1) | | | floor B+2 > B+1 → **refused**, nothing changes, "update finch" |

**Example 1b:** the same, but step B+2 is proven safe for older readers and
declares `min_reader = B+1`. After iOS: `schema_version` B+2,
`min_reader_version` B+1. The web at B+1 admits it (B+1 ≤ B+1). No known step
is above B+2, so nothing runs. Its writes stamp nothing (S3), and the file stays
at B+2: **no lowering**. When iOS opens it again, nothing is due.

**Example 2, the reverse: an iOS file at B+1 opened by the web at B+2.** The web
admits it (B+1 ≤ B+2). The web's frozen legacy list has nothing above B+1.
Contract step B+2 runs → B+2 / B+2. The file's `grdb_migrations` table rides
along untouched; the web never reads it. Back on iOS at B+1, it is refused
(floor B+2), and in variant 1b admitted. iOS's frozen list is skipped either way
(B+2 ≥ B).

**Example 3: a pre-contract web file (`2026-08-12T01:00:00Z`, no
`min_reader_version` column) opened by iOS at B+2.** Effective floor is
`2026-08-12T01:00:00Z` ≤ B+2 → admit. The file is below B, so the frozen list
runs. `grdb_migrations` is absent, so every frozen step runs, and
`clearsReviewBacklog` is false because the file is web-made
(`Migrations+ReviewBacklog.swift:54-56`). Then the stamp moves it to
`MAX(…, FROZEN_VERSION) = FROZEN_VERSION`. Step `B` follows: its shape work is a
no-op because the frozen steps already widened everything, its checks pass,
and it adds the `min_reader_version` column and stamps B / B. Steps B+1 and B+2
follow → B+2 / B+2.

**Example 4: what the gate prevents.** An iPhone still on a build from before
step 3 imports the file from example 3 at B. It runs every GRDB step it has.
`Schema.apply` creates IF-NOT-EXISTS objects, and each step re-stamps
`2026-10-19T00:00:00Z`. The version is lowered, and the web then replays step
B's work on a file whose rows the old iOS has been writing with its old
assumptions. Nothing in the file can stop this. Only the rollout order (§2.5)
can.

---

## 4. Schema text

### 4.1 The files

- **`contract/schema.sql`:** the complete DDL for a brand-new database at
  `SCHEMA_VERSION`. **Used only to build fresh databases.** Existing files
  change only through steps.
  - Every statement is `CREATE … IF NOT EXISTS`.
  - **No `PRAGMA` lines.** Today's DDL starts with `PRAGMA foreign_keys = ON;`
    (`Schema.swift:20`). Inside a transaction that line does nothing (measured,
    §12.1 "inside txn" rows). Outside one, it would switch foreign keys back on
    in the middle of a rebuild. Connection pragmas belong to each engine's
    bootstrap: `applyPragmaBootstrap` on the web, and GRDB's default
    `foreignKeysEnabled` on iOS.
  - **No backticks and no `"""#`**, so the text is safe in a Swift raw string
    (`#"""…"""#`). The generator refuses either.
  - Comments are allowed. SQLite stores them in `sqlite_master`, and one source
    text means both engines' fresh databases store identical schema text.
    Today the comments differ: a `diff` of the two DDLs has five hunks, one
    of them comment-only, and comment changes inside the other four.
- **`contract/baseline.sql`:** `schema.sql` as it stands when step `B` merges.
  **Never edited afterwards.** Its sha256 is pinned in
  `contract/versions.json`, and both engines' tests compare against the pin.
  The frozen steps (§3.2.2) and step `B` build from it.
- Until step 5, `schema.sql` = `baseline.sql` = today's iOS shape, the union.
  The web keeps its own narrower `SCHEMA` until step 5, under a guard test
  (§11, step 4).

### 4.2 Generation and the hash check

`contract/tools/generate.ts` runs with bun from the repo root and has no
dependencies beyond `node:fs` and `node:crypto`. It reads `contract/` and writes:

- **`ios/FinchCore/Sources/FinchCore/Storage/Schema+Generated.swift`:**
  `Schema.version`, `Schema.minReaderVersion`, `Schema.frozenVersion`,
  `Schema.baselineVersion`, `Schema.ddl`, `Schema.ddlSHA256`,
  `BaselineSchema.ddl`, `BaselineSchema.sha256` and `ContractSteps.all`
  (version, min reader, pragma flags, SQL text or a paired-step key). The
  hand-written part of `Schema.swift` keeps `appName` and `apply(to:)`.
- **`frontend/lib/db/core/contract.generated.ts`:** the same constants.
  String literals are emitted with `JSON.stringify`, so no template literal is
  involved. `schema.ts` re-exports `SCHEMA`, `SCHEMA_VERSION` and the rest from
  it.

Checks:
1. `bun contract/tools/generate.ts --check` regenerates both files in memory and
   fails on any difference. It runs in the PR `guards` job beside #866's
   fixture-freshness check.
2. Each engine has a unit test: `sha256(Schema.ddl) == Schema.ddlSHA256` and
   `BaselineSchema.sha256 == <pin>`. This catches a hand edit of a generated
   file even when nobody ran the generator.
3. The generator refuses duplicate step versions, versions that aren't ISO, a
   step whose version is ≤ the previous one, and a step whose `min_reader` is
   above its own version.
4. **Fresh equals upgraded:** each engine's test builds a database from
   `schema.sql`, builds another from `baseline.sql` plus every step, and asserts
   that their shape fingerprints (§6.5) are equal. This is what keeps
   `schema.sql` and the steps from drifting apart.

### 4.3 How the web reads `contract/` under Next 16

It doesn't, at runtime: it imports the generated module inside `frontend/`.

- Turbopack: *"Files outside of the project root are not resolved"*
  (`node_modules/next/dist/docs/01-app/03-api-reference/08-turbopack.md:92`).
  The root is detected from `bun.lock` (`:96-102`), which is `frontend/`.
  Widening `turbopack.root` to the repo root would put `ios/` (and its build
  folders) inside the watched root, which the docs warn against (`:117`).
- Reading `contract/*.sql` with `fs` at runtime would need `outputFileTracingRoot`
  set to the repo root, plus `outputFileTracingIncludes` for the files
  (`…/05-config/01-next-config-js/output.md:82-91, 144-155`). Today's
  `next.config.ts` sets neither.
- The generated module needs no config change. It works under `bun test`,
  `tsc` and both runtimes unchanged, and it mirrors what iOS gets.

### 4.4 The fresh-database path, per engine

- **Web, `open()`:** `isFresh` (file absent, `server.ts:71`) → `exec(SCHEMA)`
  (contract) → seed → stamp S2. From step 5, `applySchema` no longer runs on an
  existing file (today it does, at `server.ts:86`, and in `validateImportBytes`
  at `:339`). Step `B`'s convergence (§6.2, step 4) takes over the one job it
  did: creating objects that older files got without a migration.
- **iOS, `runAll`:** fresh means no table outside `sqlite_%`. Then:
  `Schema.apply` (contract) → stamp S2 → the frozen list is skipped by the gate
  (S2 stamps ≥ B), and no contract step is due. Before step 5 there is no gate,
  so a fresh database also runs the frozen list. That is harmless while
  `schema.sql` = `baseline.sql`: every frozen step checks the shape and does
  nothing.

---

## 5. Migration format

### 5.1 Layout of a step

```
contract/steps/20270110T000000Z/       # version without separators (':' is unsafe in paths)
  step.json
  up.sql                               # kind "sql"
  fixture/before.sql                   # required for "paired"; recommended for "sql"
  fixture/after.json
  README.md                            # paired: the spec both implementations follow
```

```json
{
  "version": "2027-01-10T00:00:00Z",
  "min_reader_version": "2027-01-10T00:00:00Z",
  "kind": "sql",
  "foreign_keys_off": false,
  "legacy_alter_table": false,
  "summary": "one line"
}
```

The pragma needs are **declared**, not inferred. Today the web infers them by
running a regex over the step's source text (`turnsForeignKeysOff`,
`schema.ts:900-901`).

### 5.2 Plain SQL steps (the default)

`up.sql` is executed as one multi-statement string (`exec` on the web,
`execute(sql:)` in GRDB), so trigger bodies need no splitting. Rules:
- No `PRAGMA` (the runner applies the declared ones).
- No `date('now')`, `random()` or anything else that depends on the clock or
  chance. If a step needs "today", it is paired and takes `now` as a parameter.
- Idempotence comes from the version gate. A plain SQL step runs exactly once
  per file, so it doesn't need `IF NOT EXISTS` tricks, and it gets no error
  swallowing.

### 5.3 Paired steps

Use a paired step when SQL can't express the change: branching on the shape, or
logic over rows. It has one spec (`README.md`) and two implementations under
the same version:
- `frontend/lib/db/contract-steps/<version>.ts`:
  `export default async (exec, { now }) => …`
- `ios/FinchCore/Sources/FinchCore/Storage/ContractSteps/Step<version>.swift`:
  `static func run(_ db: Database, now: String) throws`

**The shared fixture proves the two are equal.** `fixture/before.sql` builds the
input database. `fixture/after.json` is the canonical dump after the step:
every table in `CANONICAL_TABLES` plus `entries_fts`, rows ordered by primary
key, values as JSON with REALs printed as each runtime's shortest round-trip
form, and the shape fingerprint of §6.5. Each engine's test builds `before`,
runs its own implementation with `now = "2027-01-01T00:00:00Z"`, dumps, and
compares byte-for-byte with `after.json`. The generator fails if a paired step
in `contract/` lacks either implementation.

**No one-engine repair of shared data (D3).** A migration that changes shared
rows is a contract step, so either it is SQL, or both engines run it under a
fixture. The iOS-only `2026-11-02-review-backlog` stays frozen history
(`Migrations+ReviewBacklog.swift`). It runs only on files below `B` that iOS
had already opened.

### 5.4 The contract runner, and how it reports errors

The same algorithm runs in both engines. On the web it lives in
`lib/db/core/contract-runner.ts`; on iOS it is a `ContractRunner` called from
`runAll` after the frozen list.

```
for step in ContractSteps.all where step.version > file.schema_version, ascending:
  if step.foreignKeysOff:
    exec "PRAGMA foreign_keys = OFF"           // BEFORE BEGIN: a no-op inside a transaction
    assert (PRAGMA foreign_keys) == 0          // fails loudly if a transaction is already open
  brokenBefore = step.foreignKeysOff ? count(PRAGMA foreign_key_check) : 0
  exec "BEGIN IMMEDIATE"
  try:
    if step.legacyAlterTable: exec "PRAGMA legacy_alter_table = ON"
    run step body                              // SQL string, or the paired function — no try/catch inside
    if step.foreignKeysOff and count(PRAGMA foreign_key_check) > brokenBefore:
      throw ContractStepError(version, "broke N foreign key references")
    stamp (S1)
    exec "COMMIT"
  catch e:
    exec "ROLLBACK"
    throw ContractStepError(version: step.version, sqliteCode, message: e.message)
  finally:
    exec "PRAGMA legacy_alter_table = OFF"
    if step.foreignKeysOff: exec "PRAGMA foreign_keys = ON"
```

- **No swallowing, anywhere in a contract step.** The legacy web runner's
  `isAlreadyAppliedError` (`schema.ts:815-841`) swallows "duplicate column",
  "already exists" and "no such column/table/index". It stays, but only for the
  frozen legacy list, whose entries depend on it. A test asserts that contract
  steps never go through `runMigrationStmt`. On iOS, the frozen bodies'
  `catch { if !"\(error)".contains("duplicate column") … }` stays frozen too,
  and no contract step may contain a `catch`.
- **The foreign key check counts only new breakage.** This matches the web's
  `brokenBefore` (`schema.ts:915`). GRDB's own deferred check, used by the
  frozen list, fails on *any* violation, including ones already in the file
  (`GRDB/Migration/Migration.swift:98`, GRDB 7.11.0). That behaviour is
  unchanged; see open question 7.
- **What the user sees:**
  - A failure on open goes through the existing "couldn't upgrade" path
    (`FinchStore.swift:174-186`; on the web, `open()` rejects and the cached
    promise clears, `server.ts:120-125`), and the message gains the step
    version.
  - A failure on import is `PackError.migrationFailed("step <version>: …")`
    on iOS, or the web route's error. The live file is untouched, because
    every step ran on the staged copy.
  - The file stays at the last completed version, so a fixed build resumes
    there.

---

## 6. The baseline upgrade (step `B`)

### 6.1 What it is

Step `B` is the first contract step. It is **paired**, because it branches on
the file's shape. It brings any file below `B` to exactly the `baseline.sql`
shape, which is today's iOS shape:
- the `entries.group_id`, `entries.interledger_link_id` and
  `scheduled_templates.start_time` columns;
- `'interledger'` in both CHECKs;
- the six `entries` triggers;
- the new `db_metadata.min_reader_version` column.

It then proves the result and stamps `B` / `B`. On an iOS file the shape work is
a no-op, and only the checks, the trigger convergence, the `pending_kind`
repair and the stamp do anything.

### 6.2 The exact order

Everything below runs inside the runner's transaction (§5.4). It declares
`foreign_keys_off: true` and `legacy_alter_table: true`.

```
0.  before = counts(db)                                        -- §6.6

1.  -- additive columns; each guarded by PRAGMA table_info, never by catching an error
    ALTER TABLE entries             ADD COLUMN group_id TEXT;             -- if missing
    ALTER TABLE entries             ADD COLUMN interledger_link_id TEXT;  -- if missing
    ALTER TABLE scheduled_templates ADD COLUMN start_time TEXT;           -- if missing
    ALTER TABLE db_metadata         ADD COLUMN min_reader_version TEXT;   -- if missing

2.  -- entries, if checkList(entries, kind) lacks 'interledger' (§6.4)
    <baseline CREATE TABLE entries, renamed to entries_new>;
    INSERT INTO entries_new (<every baseline entries column, in order>)
         SELECT <same list> FROM entries;      -- all exist after step 1
    DROP TABLE entries;                        -- takes its indexes and its 6 triggers with it
    ALTER TABLE entries_new RENAME TO entries;

3.  -- categories, if checkList(categories, system) lacks 'interledger'
    <baseline CREATE TABLE categories, renamed to categories_new>;
    INSERT INTO categories_new (<baseline column list>) SELECT <same> FROM categories;
    DROP TABLE categories;
    ALTER TABLE categories_new RENAME TO categories;

4.  -- converge: every baseline object (table, index, trigger, the FTS table) whose
    -- name is absent from sqlite_master is created from its baseline statement.
    -- This recreates the entries/categories indexes and triggers dropped in 2-3, and
    -- anything an older file never got (it replaces applySchema-on-open, §4.4).

5.  -- FTS, only if step 2 ran
    DELETE FROM entries_fts;
    INSERT INTO entries_fts (id, description, notes)
         SELECT id, COALESCE(description,''), COALESCE(notes,'') FROM entries;

6.  -- pending_kind consistency (today iOS-only, 2026-11-24; now shared, so a file
    -- that lost its triggers on iOS and then went to the web is still repaired)
    UPDATE entries SET pending_kind = NULL
     WHERE status <> 'pending' AND pending_kind IS NOT NULL;
    UPDATE entries SET pending_kind = CASE WHEN date > :today THEN 'upcoming' ELSE 'due' END
     WHERE status = 'pending' AND pending_kind IS NULL;        -- :today from `now`, not date('now')

7.  shapeCheck(db)                       -- §6.5; throws on any mismatch
8.  countCheck(before, counts(db))       -- §6.6; throws on any difference
    -- the runner then checks foreign_key_check for new breakage, and stamps B / B
```

**Why this order:**
- *Columns first:* the copy in step 2 can then name every baseline column, with
  no per-file column lists.
- *`entries` before `categories`:* the same order as iOS's frozen steps
  (`2026-08-12-entries-interledger-kind`, then
  `-categories-interledger-system`), so the two engines take the same path.
  Under these pragmas neither rebuild depends on the other (§12.1).
- *Indexes and triggers after the copy:* no trigger fires during the copy, so
  `pending_kind` and `entries_fts` are not rewritten row by row from the clock,
  which is what iOS's `widenEntryKind` does today (`Migrations.swift:442-452`).
  The fixture comparison stays deterministic.
- *SQLite's documented order* (create new, copy, drop old, rename new), not
  iOS's rename-aside. Both pass with the right pragmas (§12.1). The documented
  order also stays correct if a future maintainer runs it with
  `legacy_alter_table` OFF: it aborts at the RENAME instead of committing
  dangling references, as rename-aside does.

### 6.3 The pragmas, and the evidence

`foreign_keys` is OFF, **set before BEGIN**, and `legacy_alter_table` is ON. The
scratch runs (§12.1) cover 2 methods × 3 `foreign_keys` settings × 2
`legacy_alter_table` settings × 2 tables × 2 SQLite runtimes. They are
summarised for `entries` and `categories`:

| `foreign_keys` | `legacy_alter_table` | `entries` rebuild | `categories` rebuild (no RESTRICT child) |
|---|---|---|---|
| **OFF before BEGIN** | **ON** | **ok, both methods** | **ok, both methods** |
| OFF before BEGIN | OFF | documented order: aborts at RENAME (`error in trigger tr_post_sealed_insert: no such table: main.entries`). Rename-aside: **commits**, with postings / entry_tags / entry_attachments FKs pointing at `entries_old` and 4 postings triggers dangling, so every later posting write fails (`no such table: main.entries_old`). | documented order: ok. Rename-aside: **commits** with FKs pointing at `categories_old`. |
| ON | ON | documented order: **commits, every posting, tag link, receipt row and refund link deleted** (12→0, 3→0, 1→0, 1→0). The sealed-posting guard passes because its WHEN subquery is NULL once the entry row is gone. | **commits, every posting's category, every template's category and every parent link set to NULL** (5→0, 1→0, 1→0) |
| ON | OFF | rename-aside: **commits, everything deleted, plus dangling references** | same silent SET NULL |
| OFF *inside* the transaction | either | identical to ON: the pragma is a no-op inside a transaction | identical to ON |

With a `scheduled_splits` row on a category (an `ON DELETE RESTRICT` child), the
`categories` ON rows abort instead of committing. So whether the loss is silent
depends on what the file happens to contain. The runner's assert (§5.4) makes
"OFF inside the transaction" impossible.

### 6.4 Shape detection for files that carry the same stamp

Files stamped `FROZEN_VERSION` come in at least three shapes:
- web: narrow CHECKs, no iOS columns;
- iOS: wide;
- iOS before the 2026-11-24 repair: wide, but missing the two `pending_kind`
  triggers.

Older web files may also carry leftovers such as `accounts.opening_balance_base`
and the legacy `transactions` family. Every operation in §6.2 is therefore
gated on the file itself, never on its version:
- **Columns:** `PRAGMA table_info(<table>)` contains the name.
- **CHECK lists:** parse the stored `CREATE TABLE` text.

  ```
  checkList(table, col) = items of the first match of
      /CHECK\s*\(\s*<col>\s+IN\s*\(([^)]*)\)/i   in sqlite_master.sql,
  items = every '…' literal in the group
  ```

  `\bkind` cannot match inside `pending_kind`: `_` is a word character, so
  there is no word boundary. Measured on the web DDL, the iOS DDL and a
  rebuilt file, whose stored text begins `CREATE TABLE "entries"` with quotes,
  it gives the right lists (§12.3). This replaces iOS's substring test
  (`ddl.contains("'refund','interledger'")`, `Migrations.swift:409`). That test
  is right but tied to one formatting, after the plain `"interledger"` test it
  replaced passed vacuously (`:403-406`).
- **Objects:** by name in `sqlite_master`.

### 6.5 The shape check

`fingerprint(db)` contains:
- per table: the set of `(name, type, notnull, dflt_value, pk)` from
  `PRAGMA table_xinfo` (column *order* is ignored, because ALTER appends);
- the set of `PRAGMA foreign_key_list` rows `(from, table, to, on_delete)`;
- the set of CHECK clauses extracted with balanced parentheses and normalised
  (comments stripped, `"` removed, whitespace collapsed);
- per index and trigger: its normalised SQL with `IF NOT EXISTS` removed;
- the presence of `entries_fts`.

`entries_fts_*` shadow tables are ignored.

The rule is that every object in `fingerprint(fresh baseline)` must appear in
the file's fingerprint and be equal. The file may also hold extra objects
(`grdb_migrations`, and the legacy `transactions`, `transaction_attachments`
and `transactions_fts` with their indexes and triggers). It may also hold extra
columns in baseline tables, but only nullable or defaulted ones, such as
`accounts.opening_balance_base … NOT NULL DEFAULT 0` (`schema.ts:534`), or an
INSERT that names its columns would fail. Step `B` never drops anything. Extras
are reported in the step's result, and the era test (§6.7) lists them.

**Measured** (§12.3): a web-shaped database upgraded by this procedure has an
empty fingerprint difference from a fresh baseline database. A second run does
nothing. The procedure does nothing on an iOS-shaped database. On an iOS
database missing the two `pending_kind` triggers, it recreates exactly those
two.

### 6.6 Row counts checked before and after

Each must be equal. A column added in step 1 counts 0 before.

| count | why |
|---|---|
| every table in `CANONICAL_TABLES` (`queries/metadata.ts:47`) | nothing appears or disappears |
| `entries`, `postings`, `entry_tags`, `entry_attachments` | the cascade children of `entries` (§6.3, ON row) |
| `entries_fts` | equals `entries` when step 5 ran, else unchanged |
| `entries WHERE group_id IS NOT NULL` / `WHERE interledger_link_id IS NOT NULL` | the iOS-only links survive a rebuild |
| `entries WHERE refunded_entry_id IS NOT NULL` | the self-reference (lost in the ON run) |
| `postings WHERE category_id IS NOT NULL` | the SET NULL child of `categories` |
| `categories WHERE parent_id IS NOT NULL`, `scheduled_templates WHERE category_id IS NOT NULL`, `scheduled_splits` | the other children of `categories` |

### 6.7 Testing on every backup era

1. **A committed era corpus**, `contract/fixtures/eras/`, one database per
   shape that can still be opened (everything since the double-entry cutover):
   - **Web, nine eras**, one per `SCHEMA_VERSION` the web shipped:
     `2026-06-14`, `07-17`, `07-20`, `07-21`, `07-22`, `07-23`, `08-12T00`,
     `08-12T01` and `10-19` (from `git log -p -G"export const SCHEMA_VERSION"`).
     Each is produced by that commit's own web code: a scratch worktree, its
     own `open()`, the seed, then a scripted set of writes.
   - **iOS eras:** run the frozen GRDB list with `migrate(upTo:)` at each
     boundary where the shape changed. Run it on the `2026-06-14` web era and on
     a fresh database from the Phase 1.0 DDL (`bae65569`). Use the same writes,
     plus interledger pairs and a grid purchase.
   - **Known damaged variants:** an iOS file without the `pending_kind`
     triggers, a file with the per-ledger `counterparties` table (healed
     2026-07-23), a file missing `opening_balance_base` (healed 2026-06-05), and
     a file that still holds the legacy `transactions` tables.

   Each era is a fixture for step `B`'s tests on both engines. Each must pass
   the shape and count checks, keep the same audit result, and project the same
   before and after (web `projectState`, iOS `Projection`, new nullable fields
   aside).
2. **Copies of real backups**, one per year and month the owner has. The owner
   supplies `.finch` copies from the iCloud folder or Backups, kept outside the
   repo and never committed. They are run through both engines' step `B`, with
   the §6.6 counts recorded in the PR. This is the review extra for migrations
   in `CLAUDE.md`. The owner's live ledger is never touched.
3. A run of the corpus with each pragma setting deliberately wrong, in a scratch
   copy of the tree, to confirm that the count check catches the §6.3 losses.
   This is the mutation check.

### 6.8 When step `B` fails

The step rolls back, the file stays at its version, and the failure surfaces as
in §5.4. On iOS that is the existing "couldn't upgrade" state: a restore keeps a
copy first. On the web the open fails with the message. A shape mismatch names
the object.

---

## 7. The overwrite warning

### 7.1 The fields

These are added by a contract step in step 6 (`B+n`), which raises
`min_reader_version` (§7.6). They live in the database and are copied into the
manifest for display only:

| `db_metadata` column | meaning |
|---|---|
| `lineage TEXT` | JSON array, newest first, capped at 32: `[{"id": "<uuid v4>", "at": "<ISO export time>"}]`, the manual exports this file descends from |
| `change_count INTEGER` | user changes since the newest lineage entry. **NULL means "unknown"**: a file from before step 6 has a history nobody counted |

New manifest fields: `export_id` (`string|null`), `export_kind`
(`"manual" | "automatic" | "as-is"`), `lineage` and `change_count`.

`db_metadata` is already per-file and outside sync (`DownSync.swift:23`) and
outside the checksum (`checksum.ts:3`).

### 7.2 What increments `change_count`

The counter is incremented by each engine's **user-action dispatcher**, in the
same transaction as the action. A NULL plus 1 stays NULL, so an unknown history
stays unknown.
- **iOS:** `Apply.applyReturningId`, `applyReturningCount` and
  `applyAutoPostDue` (`Apply.swift:44-110`), with the exceptions below.
- **Web:** `applyMutation`, behind `/api/mutate` (`app/api/mutate/route.ts:33`)
  and the attachments route (`app/api/attachments/route.ts:82`).

**Not counted**, because any device can reproduce them, so counting them would
warn on every hand-off:
- `autoPostDueScheduled`, the budget rollover (`rollBudgetsIfDue`), the
  `pending_kind` refresh, and the automatic FX-rate update;
- migrations, seeding (a fresh database ends seeding at `change_count = 0`),
  and the export stamps themselves.

The list lives in `contract/ambient-actions.json`, so both engines read the same
one.

### 7.3 Exports, by kind

| kind | who | live file | the exported copy |
|---|---|---|---|
| manual | iOS `ExportButton` (`ExportButton.swift:36, 118`); web `/api/export` | new `id = uuid()`. `lineage = [{id, at}] + lineage` (capped), `change_count = 0`, in one write that doesn't count as a change | the same values. Manifest `export_id = id` |
| automatic | iOS `AutoBackupManager` (`AutoBackupManager.swift:120`), the local latest, the iCloud folder copy and `flush()`; web `autoBackupLocked`, including the import safety snapshot (`server.ts:406, 484`) | **untouched** | the live values as they are. Manifest `export_id = null` |
| as-is | kept-copy packs; refused live files (§2.3) | untouched | nothing stamped. Manifest omits `lineage` and `change_count` |

`store.buildPack()` and `exportPackBytesLocked()` gain a `kind` parameter. That
is the whole of "automatic backups stay out of the lineage".

### 7.4 The verdict

```
verdict(live, pack) -> OK | Warn(count?, since?)
  live: 'unopened' | { lineage, changes }      -- 'unopened' covers refused (§2.3) too
  pack: { kind, lineage, changes } read from the staged database (after its staged migration;
        missing columns there = unknown lineage)

  if live == 'unopened'                       -> OK      // the replace keeps a copy (UnopenedCopies / as-is snapshot)
  if live.lineage == [] and live.changes == 0 -> OK      // a fresh install: nothing to lose
  if live.changes == NULL                     -> Warn()  // history unknown
  head = live.lineage[0]?.id
  if head == nil                              -> Warn(count: live.changes)
  if pack.lineage unknown                     -> Warn()
  if pack.kind == manual:
     if head in pack.lineage.ids:  live.changes == 0 ? OK : Warn(count: live.changes, since: head.at)
     else                          -> Warn()           // not based on this device's latest data
  else:  // automatic or as-is with a readable lineage
     if pack.lineage[0]?.id == head and pack.changes != NULL:
        live.changes == pack.changes ? OK
          : live.changes > pack.changes ? Warn(count: live.changes - pack.changes, since: <pack exported_at>)
          : Warn()
     else -> Warn()
```

Worked examples (the phone is iOS, the desk is the web):

| case | phone before | pack | verdict |
|---|---|---|---|
| A. The phone exports X, the desk imports X, makes 5 edits and exports Y. The phone imports Y. | `[X]`, 0 | manual, `[Y, X]` | X ∈ lineage, 0 changes → **OK** |
| B. The same, but the phone made 3 edits after exporting X. | `[X]`, 3 | manual, `[Y, X]` | **Warn**: "3 changes made on this iPhone since 14 Jan aren't in this backup" |
| C. The phone restores its own automatic backup, taken at `[X]`, 1. | `[X]`, 4 | automatic, `[X]`, 1 | **Warn**: 3 changes since the backup |
| D. The phone imports an unrelated old pack W. | `[X]`, 0 | manual, `[W, V]` | **Warn**: not based on this device's latest data |
| E. A fresh install imports anything. | `[]`, 0 | any | **OK** |
| F. The first import after step 6, on an existing file. | `[]`, NULL | any | **Warn** (until the first export or import) |

A missing or false warning is the case to avoid, so every unknown resolves to a
warning. A lineage entry that has fallen off the 32-entry cap also warns.

### 7.5 Where it runs: before `flush()` or replace, on every path

The order on every import path becomes: parse → extract → **version check**
(§2) → staged migration → audit → **verdict** → *(UI: confirm when Warn; the
audit-failure offer)* → automatic safety backup → swap.

| path | today | change |
|---|---|---|
| iOS file import (`ImportButton.swift:44`) | `AutoBackupManager.flush()`, **then** `loadPack` | `stagePack` → verdict → confirm → `flush()` → `commitImport`. `loadPack` (`FinchStore+ImportExport.swift:24-48`) splits into the two phases, and `StagedPack` gains `verdict`. |
| iOS Backups restore (`BackupsVC.swift:471`, `SettingsBackupsView.swift:341`) | `flush()` then `loadPack` | same two phases |
| iOS Force import (`SettingsTab.swift:437-452`, `AboutSettingsVC.swift:215`) | `flush()` then `forceImportCurrentPack` | `PendingRejected` keeps the verdict from staging. The Force confirm shows the overwrite text too when it is Warn, and one confirmation covers both. |
| iOS kept-copy restore | `loadPack(sparingKeptCopy:)` | the same verdict. Usually `live == 'unopened'` → OK. When the live file is healthy, the kept copy's own lineage applies, and an unreadable one warns. |
| web `/api/import` (`.finch` and bare `.sqlite3`) | validate → audit → `autoBackupLocked` → swap | after the audit: on Warn without `confirmOverwrite=true`, return `409 { code: 'import.overwrite', count, since }` and delete the staging folder. The client asks, then re-posts with the flag. |
| web `/api/restore-backup` (`server.ts:544-557`) | `restoreBackup(name)` → the same locked import | the same two phases (`{ name, confirmOverwrite }`). A legacy `.sqlite3.bak` has no lineage, so it warns. |

### 7.6 The step-6 version bump

The lineage columns raise `min_reader_version`. An older build would read and
write the file fine but never count a change. Its edits would then be invisible
to the warning, which would silently stop protecting anything. Under D6 that
is a change older apps are *not* safe with.

---

## 8. `contract/` layout and the web's read support

### 8.1 Layout

```
contract/
  README.md               the rules of this document, short, for whoever changes the format
  versions.json           { frozen_version, baseline_version, baseline_sha256 }
  schema.sql              fresh databases only (§4.1)
  baseline.sql            frozen at step B, hash-pinned
  steps/<YYYYMMDDTHHMMSSZ>/  step.json, up.sql | README.md, fixture/ (§5.1)
  ambient-actions.json    actions that don't count as changes (§7.2)
  pack-format.md          the normative .finch description; IOS_MACOS_WIRE_FORMAT §4 points here
  fixtures/eras/          the backup-era corpus (§6.7)
  tools/generate.ts       writes the two generated files; --check for CI (§4.2)
```

The existing parity fixtures stay where they are, generated into the iOS test
folders by `frontend/scripts/export-fixtures.ts` and freshness-checked by #866.
They are *outputs* of the web oracle, not part of the format. See open
question 2. iOS tests read `contract/fixtures/` through `#filePath`, which works
because FinchCore tests run on the host.

### 8.2 Read support: what must handle interledger and grouped rows before `B` merges

Today the web can open iOS files and refuses to edit those rows (#872). But
several readers treat the rows differently from iOS, and the shared parity gate
can't see it: grouped rows are "deliberately outside the parity snapshot"
(`Schema.swift:411-415`). Each item below joins the parity gate, through new
scenarios in `export-fixtures.ts` with an interledger pair and a grid purchase,
so any later divergence turns red (D9):

1. **Projection,** `lib/db/queries/transactions.ts:95-102, 105-240`. Project
   `group_id` and `interledger_link_id`. iOS projects `groupId`
   (`Projection.swift:17, 83`). Add `'interledger'` to `Tx['kind']` (today the
   cast at `:66` admits a value the type doesn't have).
2. **`purchaseKey`,** `lib/select.ts:22`: today `t.entryId ?? t.id`, but iOS's
   is `groupId ?? entryId ?? id` (`Models.swift:112`). So the web counts a grid
   purchase once per card in `byPurchase`, merchant statistics and anomalies.
   This is **a real divergence today**.
3. **Selectors that switch on kind,** `lib/select.ts`: `kindOf` (`:59-60`, its
   return type lacks `'interledger'`), `monthlyCashflow` (`:469-485`), and the
   kind tests at `:318-321, 450, 475-482, 551, 637, 760, 890, 957, 999, 1076`.
   Both engines currently treat an interledger row the same way: cashflow
   counts it as income or expense, and spend excludes it
   (`TimeSeries.swift:115-129`). Parity holds, so the read-support build makes
   the type honest and adds fixtures. It does not change what these selectors
   compute; see open question 4.
4. **Audit,** `lib/db/core/entries.ts:921-955`. Port iOS's interledger shape
   rule (`Audit.swift:114, 138-143`): one account leg, no plain leg, exactly one
   interledger equity leg. Without it, the web's import gate passes a broken
   interledger entry that iOS then rejects.
5. **Ledger summaries and CSV:** `lib/db/queries/ledgers.ts:30` (counts are
   fine; add the fixture), and the kind column in `lib/csv.ts`.
6. **UI labels:** an interledger row reads "Transfer to/from <ledger>", using
   `interledger_link_id` to name the partner ledger, and a grouped row shows
   its group. This is the minimum, for the web UI that #865 unfroze.

### 8.3 The #872 locks once the web can read the rows

**They stay.** Read support is about reading correctly, and D8 lifts a lock
only when the web can *write* that kind with parity tests. Two simplifications
come with step `B`:
- Every file then has `group_id`, so `hasGroupId` (`locked-entries.ts:35-38`)
  and the two predicates (`:41-45`) lose their no-column branch.
- From `B` on, the schema *accepts* `kind = 'interledger'` and
  `system = 'interledger'` on web-made files too. The web's write path must
  keep refusing to *create* either: its writable `EntryKind` excludes
  `'interledger'`, under a test, until D8's conditions are met.

The ledger-delete and rebase refusals (`:74-103`, and #876 on iOS) are
unchanged.

---

## 9. What this design changes in existing docs (done by the builds, not here)

- `IOS_MACOS_WIRE_FORMAT.md` §4.2: `schema_version` "after the import's own
  upgrade" → "before any upgrade". New optional `min_reader_version` and the
  step-6 lineage fields. §4 moves to `contract/pack-format.md` (step 4).
- `frontend/lib/db/core/schema.ts:470-476`, the Versioning comment ("pre-release
  with no databases to preserve"). It no longer describes the project.

---

## 10. Open questions, with recommendations

1. **"Opens read-only" means protected and exportable, not displayed (§2.3).**
   A file refused under `min_reader_version` is one this build can't read
   correctly, so showing its ledger risks wrong figures. *Recommend:* confirm
   this reading. If the owner wants a refused file *viewable*, the clean way is
   a second field, `min_writer_version` (view when reader ≤ app < writer).
   That is a design change; add it later, as a step that raises the minimum.
2. **Where the parity fixtures live.** D2 lists "the parity fixtures" in
   `contract/`. Moving the generated ones means SwiftPM resources outside the
   `ios/` package root, which SwiftPM doesn't allow, or symlinks. *Recommend:*
   keep them generated in place until split day, and put the *format* fixtures
   (eras, steps) in `contract/fixtures/`, read through `#filePath`.
3. **"Proven safe for older apps by a fixture" (D6).** There is no mechanism
   yet to run an *older* release against a new file. *Recommend:* every step
   raises `min_reader_version` for now. Every device is the owner's, so a raise
   costs one update. Build the older-reader proof (a scratch worktree at the
   previous step's merge running its own reader) only when a step first needs
   it.
4. **Interledger rows in cashflow.** Both engines count an interledger half as
   income or expense in `monthlyCashflow`, though it is money moving between
   your own ledgers. *Recommend:* keep parity in step 5, and file a separate
   two-engine issue if the owner sees it as a bug.
5. **The value of `BASELINE_VERSION`.** *Recommend:* the UTC midnight of the day
   step 5's PR is opened, written into `versions.json` by that PR.
6. **First import after step 6 always warns (example F).** Pre-existing files
   have an uncounted history. *Recommend:* accept this. The alternative, a
   counter of 0, would be a false "safe".
7. **GRDB fails a frozen migration on any foreign key violation already in the
   file** (`GRDB/Migration/Migration.swift:98`), while the web counts only
   new ones. This is existing behaviour. *Recommend:* leave it. The era corpus
   (§6.7) will show whether any real backup trips it, and a frozen step can't
   be changed for it anyway.
8. **D4's "fixed baseline version":** this design reads it as `FROZEN_VERSION`
   stamped once after the frozen list, with `B` claimed only by step `B` (§3.2).
   *Recommend:* confirm. Stamping `B` from the frozen list would mark a
   half-migrated file as complete.
9. **Ordering of step 7 (translation copy).** It doesn't depend on the format
   work, and steps 3 and 6 add new user-visible text. *Recommend:* run it first
   or in parallel, so new iOS strings go straight into iOS's own catalog.
10. **Strictness of the shape check (§6.5).** It may reject a real backup with
    drift nobody knows of. *Recommend:* stay strict about baseline objects and
    lenient about extras. Run the era corpus and the real backups first, and
    resolve each failure with an explicit convergence operation in `B`, never by
    loosening the check.

---

## 11. Follow-up build issues (not filed; the orchestrator files them after review)

In order. Each must merge before the next, except where noted.

1. **Translation copy (step 7 of #861, recommended first; see open
   question 9).** Copy the 34 zh strings iOS takes from `frontend/messages/`
   into iOS's own list (`zh-manual.json` and the catalog). Remove the
   cross-dependency in `build-xcstrings.ts`. Each app owns its translations
   from then on. Independent of everything else.
2. **Version checks (step 3).**
   - `probe` and `admit` (§2.1) on both engines, run on every path in §2.2,
     before any pragma write.
   - The refused-live states (§2.3), the refused import (§2.4) and the new
     copy, with zh.
   - S3 never-lower stamping, S6 manifest copies, the optional manifest field
     and S7 tests.
   - Fixtures: a file at `FROZEN_VERSION`+1, an integer-era file and a
     malformed file.
   - Writes nothing new into files.
   - **Done = installed on iPhone, Mac and web, confirmed by the owner (§2.5).**
3. **`contract/` folder and stamping (step 4).**
   - `contract/` (§8.1): `schema.sql` = `baseline.sql` = today's iOS shape,
     comments unified, no PRAGMA.
   - `versions.json`, and the generator with `--check` in `guards`.
   - `Schema+Generated.swift` and `contract.generated.ts`, with hash tests.
   - A guard test: the web `SCHEMA` equals `contract/schema.sql` minus an
     explicit allowlist (the three columns and two CHECK widenings). This closes
     "no test compares the two DDLs".
   - The frozen iOS list: no per-step stamp, `FROZEN_VERSION` once,
     `BaselineSchema` in the two frozen bodies (§3.2.1-2).
   - The contract runner on both engines, with no steps yet, and its tests
     (§5.4).
   - `pack-format.md`.
   - Depends on 2 being merged; its installation is not needed.
4. **Web read support (part of step 5; can run in parallel with 3).** §8.2,
   items 1-6, with interledger and grid-purchase scenarios in
   `export-fixtures.ts` (deterministic, after #866). The locks stay (§8.3).
   Must merge before 5.
5. **Baseline upgrade (step 5).**
   - Paired step `B` (§6), with spec and fixture.
   - The era corpus, run on both engines (§6.7), and real backups via owner
     copies, counts in the PR.
   - Remove `applySchema` on existing files (§4.4).
   - The frozen-list gate (§3.2.3).
   - The web builds from the contract (the allowlist removed).
   - `min_reader_version` = B.
   - Locks simplified (§8.3).
   - **Gate: issue 2 installed everywhere (§2.5).** Depends on 3 and 4.
6. **Overwrite warning (step 6).**
   - Contract step `B+n` adding `lineage` and `change_count` (NULL for existing
     files), raising `min_reader_version` (§7.6).
   - The counter in both dispatchers and `ambient-actions.json` (§7.2).
   - Export kinds (§7.3), the verdict (§7.4) and the two-phase import on every
     path (§7.5), with the new copy.
   - Depends on 5.

---

## 12. Evidence: the scratch experiments

All of them ran in this session's own temporary folder, outside the worktree.
Runtimes: bun 1.3.10 with bun:sqlite on SQLite 3.51.0 (whose default
`legacy_alter_table` is 1), and node with better-sqlite3 on SQLite 3.53.1
(default 0). The DDL used is the web's `SCHEMA` as emitted by `bun -e` and iOS's
`Schema.ddl` cut from `Schema.swift`.

### 12.1 The rebuild matrix

The seed is a web-shaped database:
- 6 entries: expense, income, transfer, a refund pointing at a *later* entry,
  a pending entry, and an entry on a subcategory;
- 12 postings, 5 of them categorised;
- 3 entry tags and 1 receipt row;
- `group_id` on 2 entries and `interledger_link_id` on 1;
- a template and a split on a category, and a category with a parent.

`entries` and `categories` were rebuilt to the iOS DDL by both methods:
- *rename-aside,* iOS's `widenEntryKind`;
- *documented order,* create new, copy, drop, rename.

Each ran under `foreign_keys` ON, OFF before BEGIN, and OFF inside the
transaction, crossed with `legacy_alter_table` ON or OFF, on both runtimes.
Every run measured row counts before and after, `foreign_key_check`,
`integrity_check`, the targets of the `postings` FKs, any `sqlite_master` text
still naming `*_old`/`*_new`, and a probe that writes a new sealed entry and
then tries to add a posting to it.

The results were identical on both runtimes. They are summarised in §6.3. The
only combination that passes everywhere, both tables and both methods, with no
loss, no dangling text and a working probe, is **OFF before BEGIN with ON**.

### 12.2 Read-only export

A WAL database was left with an un-checkpointed `-wal` (a writer still open).
A read-only connection then ran `VACUUM INTO`. On both runtimes the copy held
all 3 rows, which shows the `-wal` was folded in, and `INSERT` and
`PRAGMA user_version = 5` both failed with "attempt to write a readonly
database".

### 12.3 Shape detection and convergence

On a web-shaped database, §6.2's procedure:
- reported its operations (3 column adds, both rebuilds, FTS, 10 indexes and 6
  triggers recreated);
- parsed the CHECK lists correctly before and after (the stored text after the
  rebuild begins `CREATE TABLE "entries"`);
- produced an **empty fingerprint difference** from a fresh iOS-DDL database;
- did nothing on a second run.

On an iOS-shaped database it did nothing. On an iOS database with the two
`pending_kind` triggers dropped, it recreated exactly those two.

### 12.4 Version comparison in SQLite

`MAX('2026-10-19T00:00:00Z','2027-01-10T00:00:00Z')` is the later value, but
`MAX('7','2026-10-19T00:00:00Z')` is `'7'` (§1.2), `MAX(NULL, x)` is NULL
(§3.1), and `NULL + 1` is NULL (§7.2).

### 12.5 Not run

No iOS or GRDB code was run. GRDB's handling of foreign keys was read from its
source (GRDB 7.11.0, `Migration.swift:28-110`): with `.deferred`, which is the
default, it runs `PRAGMA foreign_keys = OFF` before its transaction, then
`checkForeignKeys()` (every violation), then turns them back on. That matches
the "OFF before BEGIN" rows. iOS's existing rebuilds also set
`legacy_alter_table = ON` (`Migrations.swift:437`) or use the documented order
for `categories` (`:170-201`), so they are in the passing cells.
