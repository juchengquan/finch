# Contract and versions: the design (2026-12-15)

Issue #867, part of #861. It makes exact the decisions in
`plans/2026-12-14-web-resumes-contract-first.md` (cited below as "D1"–"D12").
It covers the version fields and checks, stamping, the `contract/` folder, the
migration format, the baseline upgrade, the overwrite warning, and the web's
read support. It changes no code.

Section 11 lists the build issues that follow from this design. Section 10 lists
what the owner still has to settle. Section 13 records the first adversarial
review and how each finding was resolved.

**In plain terms:**
- Every ledger file will say which finch it needs. A new-enough finch that is
  still too old for a file refuses it instead of guessing, and keeps it safe
  until you update.
- A finch from before this work can't be taught anything. It can't import the
  new backups, because they are marked with a format it already refuses. But if
  you go back to an old finch on the same device, it can still open that
  device's own ledger. §2.6 says exactly what happens then, and what the new
  finch does when it gets the ledger back.
- No new finch ever winds a file's version back. What to upgrade is decided by
  a field only the new finch writes, so an old finch winding the visible
  version back can't make anything run twice.
- Both apps build a brand-new ledger from one shared schema file.
- A web-made ledger is upgraded once, to the shape an iOS ledger already has.
  The upgrade runs under the one pragma setting measured not to lose postings,
  and it counts every row before it commits.
- An import warns you first when it would overwrite changes you haven't
  exported.

Line references are to `origin/feat/frontend` at `2b52347c`.

---

## 0. Decisions at a glance

| # | Item | Rule |
|---|---|---|
| 1 | What decides upgrades | `db_metadata.contract_version`, the last contract step applied. Only new builds write it. Steps run when `version > contract_version`, and the frozen lists run only when it is NULL. |
| 1 | Version fields | `db_metadata.min_reader_version` (new) is the floor every reader checks. `schema_version` (exists) becomes a **mirror** for old builds; nothing new decides anything from it. All three are ISO-8601 UTC strings, compared byte-wise. |
| 1 | Pack format | New builds write `pack_format_version: "2"` when the database's floor is above `FROZEN_VERSION`. Every installed old build already refuses `"2"`. |
| 1 | Files without the fields | No `contract_version`, so the frozen lists may run. The floor is the file's own `schema_version`. Files from before double-entry are recognised by shape, not by version. |
| 2 | The check | `probe` (read-only, with one recovery open on 776/264/14) then `admit`. It runs before any pragma write, checksum, migration or seed, on open and on every import path, in both engines. |
| 2 | Refused live file | Protected: never written or migrated, not shown, exportable as-is, replaceable after a copy is kept. Copies of a "needs a newer finch" file don't count toward the cap of 3. |
| 2 | Old builds | §2.6 states plainly what can't be prevented: an old install opening its own ledger. The new build detects that afterwards (`schema_version < contract_version`), re-runs nothing, re-checks the ledger, and treats its change history as unknown. |
| 3 | Stamping | `MAX(current, new)` on all three fields, written only by a completed step or a fresh file. The frozen iOS list stamps `FROZEN_VERSION` once, from step 3. |
| 4 | Schema text | `contract/schema.sql` builds fresh files only. `contract/baseline.sql` is frozen and hash-pinned. The Swift and TypeScript copies are generated, with a hash check. |
| 5 | Migration format | SQL by default. Paired Swift + TS steps must produce **byte-equal** dumps on every era fixture, with REALs dumped as host-side IEEE-754 bits. The runner swallows no errors and restores pragmas to their prior values. |
| 6 | Baseline upgrade | One paired step `B`: add columns → rebuild `entries` → rebuild `categories` → create what's missing → FTS → `pending_kind` repair → shape check → count check → stamp. `foreign_keys` OFF before BEGIN, `legacy_alter_table` ON. It refuses unknown columns in the two rebuilt tables. |
| 7 | Overwrite warning | `lineage` + `change_count` + `instance_id` (renewed on every import or restore). Ambient writes are marked where they are called, not by action name. |
| 8 | Read support | Projection, `purchaseKey`, every kind-switching reader (listed by grep, each with a fixture), and the interledger audit rule, all before `B` merges. The #872 locks stay. |

---

## 1. Version fields

### 1.1 Where they live

**In the database:** columns of `db_metadata`, the single-row table both engines
already keep (`Schema.swift:359-370`, mirrored in the web `SCHEMA`):

| column | exists today | written by | meaning |
|---|---|---|---|
| `schema_version TEXT NOT NULL` | yes | every build. **Old builds overwrite it** (§2.6). | A mirror of `contract_version` (from `B` on), kept so that old builds' own comparisons keep working. **Nothing new decides anything from it**, except detecting an old build (§2.1). |
| `contract_version TEXT` | **no, added by `B`** | new builds only, by a completed contract step | The last contract step applied. NULL or absent means none has been applied. **This decides what runs** (§3.2, §5.4). |
| `min_reader_version TEXT` | **no, added by `B`** | new builds only | The oldest `SCHEMA_VERSION` that can read and write this file correctly. |

Old builds can't damage the two new columns:
- Old web's `ensureMetadataRow` updates only `schema_version`, `app_version`
  and `updated_at` (`schema.ts:866`).
- Old iOS's upsert sets the same three (`Migrations.swift:386-389`).
- Old exports use `VACUUM INTO`, which copies the columns as they are.

**Measured:** today's web `open()` on a file stamped `B`/`B` leaves
`min_reader_version = B` and sets `schema_version = 2026-10-19T00:00:00Z`
(§12.5).

**In the pack manifest** (`pack.ts:43-64`, `Pack.swift:230-283`):

| field | rule |
|---|---|
| `pack_format_version` | `"2"` when the exported database's floor (§1.4) is above `FROZEN_VERSION`, otherwise `"1"`. The layout is identical; `"2"` exists to be refused by builds that can't check floors (§1.6). |
| `schema_version` | copied from the exported database's `contract_version` if it has one, otherwise its `schema_version` (§3.1, S6). `"unknown"` for an as-is export (§1.5). |
| `min_reader_version` | copied from the exported database. Omitted when there is none, and for as-is exports. |

Readers treat both version fields as optional (`decodeIfPresent` on iOS,
`?: string` on the web). **The database is authoritative.** The manifest copy is
only there for an early refusal, and when the two disagree, the stricter wins.

**Contract invariant:** `db_metadata` and its three version columns are never
renamed, retyped or dropped by any future step.

### 1.2 Format: timestamp strings

Every version is `YYYY-MM-DDTHH:MM:SSZ`, matching
`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$`, and is compared byte-wise. In SQLite
that is `MAX()` under BINARY collation.

Integers are out because old builds compare the existing field as a string
(`server.ts:353`, `schema.ts:887-891`). An integer would mis-order there, and
a mis-ordered file would be re-stamped. Timestamps sort without a registry, and
the generator (§4.2) refuses duplicates.

The `MAX()` traps (§12.4):
- `MAX(NULL, x)` is NULL, so every stamp wraps the column in `COALESCE(…, '')`.
- A non-ISO value would mis-order, so `probe` refuses it as `malformed`.

**There is no "integer era" in `db_metadata`.** The 2026-05-27/28 integer
versions were `PRAGMA user_version`, never this column; the round-1 review
checked. So files from before double-entry are recognised **by shape**
(`categories` has no `system` column). That is the web's existing
`assertCarryForwardable` test (`server.ts:53-66`), now applied by `probe` in both
engines.

### 1.3 The constants each engine carries

All of them are generated from `contract/versions.json` (§4.2).

| constant | value | meaning |
|---|---|---|
| `FROZEN_VERSION` | `2026-10-19T00:00:00Z` | The last version before the contract; every existing file carries it or less. The frozen iOS list stamps it, and so does the web's frozen list at its top. |
| `BASELINE_VERSION` | set when step `B` merges; the examples use `2027-01-10T00:00:00Z` | The first contract step. |
| `SCHEMA_VERSION` | the newest step's version (`FROZEN_VERSION` before step 5) | What this build stamps, and **its reader version**. |
| `MIN_READER_VERSION` | the maximum `min_reader_version` declared by any step | What a fresh file is stamped with. |

### 1.4 The floor, and files from before the fields

```
floor(file) = file.contract_version != NULL ? file.min_reader_version     // a contract file
                                            : file.schema_version          // any file from before B
```

Every file in existence today has no `contract_version` and a `schema_version`
at or below `FROZEN_VERSION`, so every checking build reads every existing file.
That includes iOS files with interledger rows, which the web keeps showing with
the #872 locks.

### 1.5 The kept-copy `"unknown"` manifest

`UnopenedCopies.pack` (`FinchStore+ImportExport.swift:458-480`) writes
`schema_version: "unknown"`. That stays.
- An as-is pack (a kept copy, or a refused live file, §2.3) omits
  `min_reader_version`. Readers treat an absent field, or `"unknown"` in either
  field, as no claim.
- **`pack_format_version` is computed from the database inside, when it can be
  read**: it opens read-only, `probe` runs, and the result is `"2"` when the
  floor is above `FROZEN_VERSION`. When the database can't be read even after
  the recovery open, it is `"2"` (fail-closed). An old build then refuses a
  copy of a file it couldn't handle anyway.
- Wire format §4.2's "after the import's own upgrade" becomes "**before** any
  upgrade". That edit is part of step 3.

A kept copy that is too new for this build is refused like any import: nothing
changes and the copy stays listed. After an update, the same restore works.

### 1.6 Pack format `"2"`

Every finch installed today refuses any `pack_format_version` other than `"1"`.
That refusal is in `Pack.swift:115-117` and `pack.ts:201-206`, with the message
*"Unsupported pack format version 2 (this app understands 1)"*.

New builds read `"1"` and `"2"` (`PACK_FORMAT_VERSIONS = ["1","2"]`). They
write `"2"` exactly when the database's floor is above `FROZEN_VERSION`, so:
- Before step 5, every pack stays `"1"`, and builds from before step 3 can
  still restore them.
- From step 5, every pack carries a floor of at least `B` and is `"2"`. **No
  build from before step 3 can import or restore a new backup, on any path.**

Two cases need no format bump:
- iOS imports only packs; `Pack.parse` requires a ZIP.
- On the web, a bare-`.sqlite3` import of a newer file is already refused by
  old builds' `schema_version > SCHEMA_VERSION` check (`server.ts:353`), as long
  as the mirror isn't lowered. New builds never write a lowered mirror.

---

## 2. The checks

### 2.1 `probe` and `admit`

```
probe(path, purpose: .live | .import) -> Probe
  if !exists(path):
     purpose == .live ? Fresh : Refuse(.noLedger)
  conn = try openReadOnly(path)       // no PRAGMA writes, no migration
         on SQLITE_READONLY_ROLLBACK (776), SQLITE_READONLY_RECOVERY (264) or SQLITE_CANTOPEN (14):
           recoveryOpen(path)         // §2.1.1
           conn = openReadOnly(path)  // a second failure is Malformed(.cannotOpen)
  if no table outside sqlite_%:
     purpose == .live ? Fresh : Refuse(.noLedger)          // an empty file is not a backup
  if table categories exists and has no column system:  -> PreDoubleEntry
  meta = SELECT * FROM db_metadata WHERE id = 1    (no table or no row: schema "", others NULL)
  s = meta.schema_version, c = meta.contract_version?, m = meta.min_reader_version?
  any of s (if not ""), c, m present and not ISO          -> Malformed(.unreadableVersion)
  c != NULL and m == NULL, or m != NULL and c == NULL      -> Malformed(.inconsistent)
  c != NULL and m > c                                      -> Malformed(.inconsistent)
  -> File(schema: s, contract: c, floor: c != NULL ? m : s,
          lowered: c != NULL and s < c)                   // an older build wrote this file (§2.6)

admit(probe, manifest?) -> Admit | Refuse(reason)
  Fresh                 -> Admit
  PreDoubleEntry        -> Refuse(.predatesDoubleEntry)    // the web's existing text, both engines
  Malformed             -> Refuse(.unreadableVersion)
  File(floor: f, …):
     f2 = max(f, manifest?.min_reader_version if ISO else "")
     f2 > SCHEMA_VERSION -> Refuse(.needsNewerApp(f2))
     else                -> Admit
```

`lowered` never refuses on its own. The floor still holds, because old builds
leave `min_reader_version` alone. `lowered` only triggers the steps in §2.6.

The case the coordinator raised, `min_reader_version > schema_version`, is
exactly `lowered` when `contract_version` is present. Without
`contract_version` it is `Malformed(.inconsistent)`: a new build writes all three
in one transaction, so only tampering can produce it.

#### 2.1.1 The recovery open

A crash during a write in rollback-journal mode leaves a hot journal, which a
read-only connection can't roll back. **Measured** (§12.1): a read-only probe
fails with `attempt to write a readonly database`, `SQLITE_READONLY_ROLLBACK`
776. After one read-write open, a single read and a close, the journal is gone,
and a read-only probe sees only the committed rows. GRDB's read-only
`DatabaseQueue` fails the same way, because it reads `sqlite_master` while
opening.

`recoveryOpen`:
- opens read-write with **no pragmas**: no `journal_mode`, no `foreign_keys`;
  on iOS, a GRDB `Configuration` with `foreignKeysEnabled = false` and nothing
  in `prepareDatabase`;
- runs `SELECT count(*) FROM sqlite_master`;
- closes.

It runs no migration and no finch SQL. The only change it can make to the file
is the rollback, or WAL recovery, that SQLite would make on any open. It runs at
most once per probe.

### 2.2 Where it runs: before anything else, everywhere

| path | today | the check goes |
|---|---|---|
| iOS launch, `FinchStore.bootstrap` (`FinchStore.swift:163-187`) | opens, runs `Migrations.runAll` | first. `.live` |
| iOS import, `FinchStore.stage` (`FinchStore+ImportExport.swift:59-79`), which serves file import, Backups restore, kept-copy restore and Force import | parse → extract → open+migrate | manifest pre-check after `Pack.parse`; `probe(.import)` after `Pack.extract`, before `runAll` |
| web open, `open()` (`server.ts:68-100`) | `applyPragmaBootstrap` → … → `migrate` | first, before `applyPragmaBootstrap` (whose `journal_mode = WAL` writes the header). `.live` |
| web import, bare `.sqlite3` and `.finch`, and `/api/restore-backup` (all via `validateImportBytes`, `server.ts:323-376`) | `applySchema` → maybe `migrate` → version compare (:353) → checksum (:366-371) | **`probe(.import)` → admit → checksum → staged migration → audit → verdict → snapshot → swap**. The checksum is verified on the file as exported, before any migration. Step `B`'s new columns change `SELECT *`, so a checksum taken after migration rejects every healthy file from before `B` (**measured by the review**, §12.5). The live file is then swapped to the **staged, already migrated** copy, as iOS does, so a failed migration never reaches the live file. |
| web `importPackBytesLocked` (`server.ts:440`) | `parsePack` | manifest pre-check right after `parsePack` |

### 2.3 A refused live file: protected and exportable, not displayed

A file is refused when this build can't promise to read it correctly, so its
ledger is not shown (open question 1).

**iOS:**
- `bootstrap` opens nothing read-write and doesn't migrate or seed.
- It sets `liveFileUnopened = true` and a new `liveFileRefusal: VersionRefusal?`.
  `dataError` becomes *"This ledger was saved by a newer version of finch.
  Update finch to open it. Nothing in it has been changed."* (new copy, step 3,
  with zh).
- The step-0 machinery then does the right thing: a restore or import keeps a
  copy first (`UnopenedCopies.keep`, `FinchStore+ImportExport.swift:147-151`).
  The scheduled backup writes nothing (`AutoBackupManager.swift:113`), and
  nothing has a `dbQueue`.
- **Copies of a "needs a newer finch" file are exempt from the cap of 3**
  (`UnopenedCopies.keepCount`, `:292`; pruning at `:371-375`). Such a file is
  the user's newest data, and no number of later restores may prune it away.
  The copy records why it was kept in a sidecar,
  `<name>.reason = "needs-newer-app"`, and pruning skips it. Deleting it from
  the Backups list stays possible. Open question 11 asks the owner to confirm,
  since this changes the owner's 2026-12-14 rule.
- **Still possible:** *Export a copy* (an as-is pack of the live file,
  `pack_format_version` from §1.5), *Restore*, *Import*, and the Backups list.
- **Not possible:** any write, ambient side effects, the widget refresh (it
  keeps its last snapshot, marked stale), and Spotlight.

**Web:**
- `getServerDb()` rejects with `LedgerRefused { floor, schemaVersion }` and
  caches the refusal.
- `/api/state` and `/api/db-info` return `409 { code: 'db.needsNewerApp', … }`,
  and `StoreHydration` renders the same notice.
- `/api/export` builds an as-is pack from a read-only connection with
  `VACUUM INTO`. Measured: this works on both drivers and folds an unflushed
  `-wal` (§12.2).
- `/api/import` and `/api/restore-backup` take an as-is safety snapshot the same
  way, then replace the file.
- `/api/mutate`, attachment writes, the auto-backup schedule and
  `rollBudgetsIfDue` return the same 409.

### 2.4 A refused import

Nothing changes, and the staged copy is deleted. The user sees *"This backup was
saved by a newer version of finch. Update finch to import it."*

When the reason is `.noLedger`, the user sees *"This file has no ledger in it."*
An empty or missing database inside a pack would otherwise be admitted as
`Fresh`, and an import would replace the ledger with nothing.

### 2.5 Rollout order

1. **Step 3 ships alone.** It writes nothing new into files. It adds `probe` and
   `admit` with the recovery open, the refusal states, never-lower stamping,
   the frozen list's stamp-once (§3.2.1), acceptance of pack format `"2"`, the
   checksum-before-migration order, and the optional manifest fields.
2. **It is installed** on the iPhone and the Mac and deployed on the web, and
   the owner confirms each. iOS shows `Reads up to 2026-10-19T00:00:00Z` in
   Settings › Database info, and the web shows it in `/api/db-info`.
3. **Gate:** no PR that makes any file carry a version or `contract_version`
   above `FROZEN_VERSION` merges before (2) is confirmed. The first such PR is
   step 5, and its issue carries the checkbox.
4. From then on, a lagging *checking* build refuses newer files (§2.3) and
   never damages them. A build from *before* step 3 is the case §2.6 covers.

### 2.6 What a build from before step 3 can still do, and what the user sees

No design inside the file can stop code that was written before the design
existed. The round-1 review measured this: today's web `open()` re-stamps a `B`
file to `2026-10-19T00:00:00Z` (§12.5).

The obvious guard is a trigger that only new builds can satisfy. It isn't
possible: bun:sqlite can't register SQL functions, and a main-schema trigger
can't see TEMP objects (§12.6). So this design states plainly what it can and
can't do.

**What it prevents:**
- **Every import and restore of a new backup into an old build.** Packs are
  `"2"` (§1.6), and a newer bare `.sqlite3` is refused by old web's own check.
  This covers the iCloud folder, Backups lists, the web's backup folder, and
  files sent between devices.
- **Re-running a step on a lowered file.** Nothing new reads `schema_version`
  to decide what to run (§3.2, §5.4).
- **New-but-older builds, step 3 onwards, writing a file they're too old for.**
  `admit` refuses them.

**What it can't prevent:** an old install opening **its own live ledger** after
a newer build upgraded it. That happens when:
- the web server is rolled back to an older commit, or an old worktree is
  started on the same `FINCH_DB_DIR`;
- an older TestFlight or dev build is installed over a newer one on the iPhone
  or Mac.

That old build then opens the ledger normally:
- **Old web:** `applySchema` (IF NOT EXISTS, so no-op on objects that exist),
  then `migrate()`, which re-stamps `schema_version` to `2026-10-19`, then
  normal use.
- **Old iOS:** GRDB runs any frozen identifier missing from `grdb_migrations`.
  See the tripwire below.

It shows the ledger with old code and lets you edit it. Its edits are not
counted (§7), and they follow old rules. Shape-only changes like `B` stay
compatible with old writers. A later step that adds a rule old writers can break
must also add an audit check for it (§5.3).

If, inside that old build, you restore an old backup, it replaces the ledger.
Builds from before #870 keep no copy. **Data entered after that backup is then
gone, and nothing in the file can prevent it.** The protection is procedural:
don't install a build older than the newest one that has opened the ledger. The
step-3 issue adds a line saying this to `ios/CLAUDE.md`'s TestFlight notes and
to `frontend/README.md`.

**The iOS tripwire, which makes an old iOS build's visit detectable:** whenever
new iOS opens a file with `contract_version` set, it runs
`DELETE FROM grdb_migrations WHERE identifier = 'baseline-2026-06-14'` (if the
table exists).
- Every iOS build ever shipped registers that identifier first, so an old iOS
  build re-runs it. It applies its old DDL `IF NOT EXISTS`, a no-op on objects
  that exist, then `ensureMetadataRow`, which lowers `schema_version`. The visit
  is then visible to `probe`.
- New iOS never runs the frozen list on such a file (§3.2.3), so the missing
  identifier is harmless to it.
- If a later step has dropped an index or column the old DDL names, the re-run
  fails and old iOS shows its "couldn't upgrade … update finch" message
  (#862's text, step 0). That is fail-closed.

Without the tripwire, an old iOS build on an iOS-made file runs nothing and
changes no stamp, so its edits would be invisible. The tripwire is engine-local
bookkeeping, not a change to shared data.

**What the new build does when the ledger comes back** (`probe` reports
`lowered`):
1. It admits on the floor as usual and runs **no** steps again, because
   `contract_version` is unchanged.
2. It restores the mirror: `schema_version = contract_version`.
3. It sets `change_count = NULL` (§7). Old edits weren't counted, so the next
   import warns.
4. It runs the full audit before first paint rather than in the background, and
   publishes the problems.
5. It tells the user. **What it says is a product decision**; see open
   question 12. The recommendation is a one-time notice: *"An older version of
   finch opened this ledger. finch has checked it: no problems found"*, or
   *"…: N problems — see Settings › Database"*.

---

## 3. Stamping

### 3.1 The rules

- **S1. A completed contract step** stamps, as the last statement in its
  transaction:

  ```sql
  UPDATE db_metadata
     SET contract_version   = MAX(COALESCE(contract_version, ''), :v),
         schema_version     = MAX(COALESCE(schema_version, ''), :v),        -- the mirror
         min_reader_version = MAX(COALESCE(min_reader_version, ''), :stepMinReader),
         app_version = :appVersion, updated_at = :now
   WHERE id = 1;
  ```

  `B` adds the two columns before this runs (§6.2, step 1).
- **S2. A fresh file** gets `schema_version = contract_version = SCHEMA_VERSION`
  and `min_reader_version = MIN_READER_VERSION`. Before step 5 the two columns
  don't exist yet, and only `schema_version = FROZEN_VERSION` is written.
- **S3. Nothing else writes these columns.** On an existing file,
  `ensureMetadataRow` updates only `app_version` and `updated_at`, and inserts
  the row (S2 values) only when it is missing. This fixes `schema.ts:855-870`
  (called at `:894`) and `Migrations.swift:381-391`, in step 3. The one
  exception is the mirror restore of §2.6, step 2.
- **S4. Each step declares its `min_reader_version`.** The default is its own
  version; see open question 3.
- **S5. The web's frozen list** (`MIGRATIONS`, keys at or below
  `FROZEN_VERSION`, `schema.ts:483-807`) keeps its per-version stamp
  (`schema.ts:927`), rewritten as
  `schema_version = MAX(COALESCE(schema_version,''), :v)`. **It writes only
  `schema_version`**: the other two columns don't exist on the files it runs on.
  It runs only when `contract_version` is NULL.
- **S6. An export copies the versions from the clone's `db_metadata`**, never
  from the app constant. Today the web uses `SCHEMA_VERSION` (`server.ts:842`)
  and iOS uses `Schema.version` (`FinchStore+ImportExport.swift:250`).
- **S7. Tests on each engine:**
  - Open a file stamped above `SCHEMA_VERSION` (with an admitting floor), write,
    export, and assert that all three columns and the manifest are unchanged.
  - Open a `lowered` file and assert that no step runs and the mirror is
    restored.

### 3.2 The frozen lists

**iOS** (17 registered GRDB migrations, `Migrations.swift:18-226`; 15 re-stamp
`Schema.version`):
1. **From step 3, no per-step stamp.** Each `ensureMetadataRow` call inside a
   frozen body is removed. After `migrator.migrate` returns, `runAll` stamps
   `schema_version = MAX(COALESCE(schema_version,''), FROZEN_VERSION)` once,
   inserting the row if missing.

   GRDB commits each migration on its own (`FinchStore.swift:178-180`), so a
   per-step stamp can mark a half-migrated file as `FROZEN_VERSION`. The web
   would then skip its own `2026-10-19` repair on that file (`schema.ts:490`),
   which is a hazard today.
2. **From step 4, frozen DDL.** `baseline-2026-06-14` (`:18-21`) and
   `widenEntryKind` (`:442`) use `BaselineSchema.apply`, generated from
   `contract/baseline.sql`.
3. **From step 5, the gate.** `runAll` calls `migrator.migrate` **only when
   `contract_version` is NULL**, so on a file at or past `B` the migrator is
   never even built. GRDB creates `grdb_migrations` even when nothing is due,
   so calling it "just in case" would write to the file. On a file at or past
   `B`, `runAll` instead does the tripwire delete (§2.6), then the contract
   runner (§5.4).

**Web:** `migrate()` runs the frozen `MIGRATIONS` only when `contract_version`
is NULL. It then stamps `MAX(…, FROZEN_VERSION)` once (from step 3), then runs
the contract runner.

**Review-backlog skip (noted, accepted).** The iOS-only `2026-11-02-review-backlog`
(`Migrations+ReviewBacklog.swift`) runs only through the frozen list. A file
that already has `contract_version` never clears it.

The one file that loses something: an iOS file from before #809 that goes
through the web's step `B` before iOS ever opens it on a #809 build. Its old,
settled rows then appear under "Needs review" on iOS. That is the same as any
web-made file today (the review-backlog doc comment), and it is rare. Accepted.

Why `FROZEN_VERSION` and not `B` (D4's "fixed baseline version"): only step `B`
claims `B`, after its shape check. The frozen list can stop partway, and a file
it leaves at `FROZEN_VERSION` is still converged by `B`. See open question 8.

### 3.3 Worked examples

`B = 2027-01-10T00:00:00Z`, `B+1 = 2027-02-01T00:00:00Z`,
`B+2 = 2027-03-01T00:00:00Z`. Each step declares `min_reader` = its own
version, except in 1b. The columns are written (schema / contract / floor).

**Example 1: a web file at B+1 opened by iOS at B+2; then an old web build sees
it.**

| step | schema / contract / floor | what happens |
|---|---|---|
| the web's file | B+1 / B+1 / B+1 | |
| `probe` on iOS (`SCHEMA_VERSION` B+2) | | floor B+1 ≤ B+2 → admit. `lowered` = (B+1 < B+1) = false |
| frozen list | | not built: `contract_version` is set |
| tripwire | | `grdb_migrations` is absent on a web file; nothing to delete |
| contract steps > B+1 | B+2 / B+2 / B+2 | step B+2 runs and stamps (S1) |
| exported | | manifest `pack_format_version "2"`, `schema_version` B+2, `min_reader_version` B+2 |
| imported on the web at B+1 | | `"2"` parses, floor B+2 > B+1 → **refused**, nothing changes |
| imported on a web build from before step 3 | | `parsePack`: *"Unsupported pack format version 2"* → **refused at parse** |

**Example 1b:** step B+2 declares `min_reader = B+1` (proven safe). After iOS:
B+2 / B+2 / B+1. The web at B+1 admits it. Its runner selects steps above
`contract_version` B+2: none. It writes nothing to the version columns (S3), so
the file stays B+2 / B+2 / B+1. **Nothing is lowered.**

**Example 2, the reverse: an iOS file at B+1 → the web at B+2 → an old iOS
build.** The web admits it (B+1 ≤ B+2). The frozen list is skipped. Step B+2
runs → B+2 / B+2 / B+2. The file's `grdb_migrations` rides along untouched; the
web never reads it. Back on iOS at B+1, the import is refused (floor B+2). An
old iOS build (before step 3) refuses the `"2"` pack at `Pack.parse`
(`Pack.swift:115-117`).

**Example 3: a file from before the contract (`2026-08-12T01:00:00Z`) → iOS at
B+2.**
1. `contract_version` absent, so the floor is `2026-08-12T01` → admit.
2. The frozen list runs. `grdb_migrations` is absent, so every frozen step runs,
   and `clearsReviewBacklog` is false.
3. The stamp-once → `FROZEN_VERSION` / NULL / NULL.
4. Step `B` adds the columns, converges (a no-op after the frozen steps),
   checks, and stamps → B / B / B.
5. Steps B+1 and B+2 → B+2 / B+2 / B+2.

The tripwire runs on the next open.

**Example 4, the blocker: the web is rolled back over its own live file.** The
live file is at B / B / B, and the owner starts a web build from before step 3
on the same data folder.
1. Old `open()`: `applySchema` is a no-op. `migrate` reads `cur = B` and skips
   everything ≤ B, then `ensureMetadataRow` writes **`2026-10-19` / B / B**.
   The owner sees the ledger normally and edits it.
2. The owner redeploys the new web. `probe`: floor B ≤ B+n → admit;
   `lowered` = (2026-10-19 < B) = **true**.
3. The runner selects steps above `contract_version` B: only the genuinely new
   ones. **Step `B` is not re-run.** (Keyed off `schema_version`, as in round 1,
   it would have been: the blocker.) The mirror is restored to the new
   `contract_version`, `change_count` becomes NULL, the audit runs, and the
   notice is shown (§2.6).

**Example 5: an older build installed over a newer one on the iPhone.** The
live iOS file is B / B / B, and the new build's tripwire has deleted
`baseline-2026-06-14`.
1. The older (pre-step-3) build launches. GRDB re-runs `baseline-2026-06-14`:
   its own old DDL `IF NOT EXISTS` is a no-op, then `ensureMetadataRow` writes
   **`2026-10-19` / B / B**.
2. The app works normally. Edits are not counted.
3. The user reinstalls the new build. `lowered` is true, and the rest is the
   same as Example 4, step 3.
4. **Not protected:** if, in step 1, the user restored an old backup, that
   build replaced the file. A pre-#870 build keeps no copy, and the edits since
   that backup are gone (§2.6).

---

## 4. Schema text

### 4.1 The files

- **`contract/schema.sql`** is the complete DDL for a brand-new file at
  `SCHEMA_VERSION`, used **only for fresh files**.
  - Every statement is `CREATE … IF NOT EXISTS`.
  - **No `PRAGMA` lines.** Today's DDL starts with `PRAGMA foreign_keys = ON;`
    (`Schema.swift:20`), which is a no-op inside a transaction (§12.1) and
    harmful outside one.
  - No backticks and no `"""#` (the generator refuses them).
  - Comments are allowed; SQLite stores them, so one source text gives both
    engines identical schema text. Today the two DDLs differ in five hunks; one
    is comment-only, and the other four also change comments.
- **`contract/baseline.sql`** is `schema.sql` as it stands when step `B` merges,
  and is **never edited afterwards**. Its sha256 is pinned in `versions.json`
  and tested by both engines. The frozen steps and step `B` build from it.
- Until step 5, `schema.sql` and `baseline.sql` both hold today's iOS (union)
  shape. The web keeps its own `SCHEMA` under a guard test (§11, step 4).

### 4.2 Generation and the hash check

`contract/tools/generate.ts` runs with bun from the repo root and uses only
`node:fs` and `node:crypto`. It writes two files:
- **`ios/FinchCore/Sources/FinchCore/Storage/Schema+Generated.swift`:**
  - the constants of §1.3, plus `Schema.ddl` and `Schema.ddlSHA256`;
  - `BaselineSchema.ddl` and `BaselineSchema.sha256`;
  - `ContractSteps.all`: each step's version, min reader, pragma flags, and
    either its SQL or its paired-step key.
- **`frontend/lib/db/core/contract.generated.ts`:** the same, with literals
  emitted through `JSON.stringify`.

Checks:
1. `bun contract/tools/generate.ts --check` fails on any difference. It runs in
   the PR `guards` job, beside #866's fixture-freshness check.
2. Each engine tests `sha256(Schema.ddl) == Schema.ddlSHA256` and
   `BaselineSchema.sha256 == <pin>`.
3. The generator refuses duplicate, non-ISO or non-increasing step versions, and
   any `min_reader` above the step's own version.
4. **Fresh equals upgraded:** each engine asserts
   `fingerprint(schema.sql) == fingerprint(baseline.sql + every step)` (§6.5).

### 4.3 How the web reads `contract/` under Next 16

The web imports the generated module inside `frontend/`, for three reasons:
- **Turbopack can't reach `contract/`.** *"Files outside of the project root
  are not resolved"* (`node_modules/next/dist/docs/01-app/03-api-reference/08-turbopack.md:92`),
  and the root is detected from `bun.lock` (`:96-102`), which puts it at
  `frontend/`. Widening `turbopack.root` would watch `ios/`, which the docs warn
  against (`:117`).
- **Reading the files at runtime needs config this repo doesn't have.**
  Runtime `fs` reads of `contract/` would need `outputFileTracingRoot` plus
  `outputFileTracingIncludes`
  (`…/05-config/01-next-config-js/output.md:82-91, 144-155`).
- **The generated module needs neither**, and works unchanged under `bun test`
  and `tsc`.

### 4.4 The fresh path, per engine

- **Web:** `isFresh` (`server.ts:71`) → `exec(SCHEMA)` → seed → S2. From step 5,
  `applySchema` no longer runs on existing files (`server.ts:86, 339`). Step `B`'s
  convergence (§6.2, step 4) takes over the one job it did.
- **iOS:** `probe` says `Fresh` → `Schema.apply` → S2. The frozen list is not
  built, because `contract_version` is set by S2. Before step 5, a fresh file
  still runs the frozen list, which is harmless while `schema.sql` equals
  `baseline.sql`.
- **An import is never `Fresh`** (§2.1).

---

## 5. Migration format

### 5.1 Layout of a step

```
contract/steps/20270110T000000Z/
  step.json
  up.sql                     # kind "sql"
  README.md                  # kind "paired": the spec both implementations follow
  fixture/before.sql         # required for paired; recommended for sql
  fixture/after.dump         # the canonical dump (§5.3)
```

```json
{ "version": "2027-01-10T00:00:00Z", "min_reader_version": "2027-01-10T00:00:00Z",
  "kind": "sql", "foreign_keys_off": false, "legacy_alter_table": false,
  "summary": "one line" }
```

Pragma needs are **declared**. Today the web infers them by running a regex over
the step's source (`turnsForeignKeysOff`, `schema.ts:900-901`).

### 5.2 Plain SQL steps

`up.sql` is executed as one multi-statement string. It may contain no `PRAGMA`,
and nothing that depends on the clock or chance (`date('now')`, `random()`). A
step that needs "today" is paired and takes `now`. The version gate makes it run
exactly once per file, and no error is swallowed.

### 5.3 Paired steps, and the proof that the two are equal

There are two implementations under one version:
- `frontend/lib/db/contract-steps/<version>.ts`:
  `(exec, { now }) => Promise<void>`
- `ios/FinchCore/Sources/FinchCore/Storage/ContractSteps/Step<version>.swift`:
  `run(_ db: Database, now: String) throws`

**The proof is byte-equal dumps across the two engines on every input.** The
inputs are `fixture/before.sql` plus, for a step that rewrites shape or data,
**every database in the era corpus** (§6.7). For each input:
1. The web runs its implementation with `now = "2027-01-01T00:00:00Z"` and
   writes `<input>.after.dump`, which is committed.
2. iOS runs its own and compares its dump byte for byte.
3. The web test also compares against the committed file.

So the two engines are equal transitively, and any drift in either turns red.

**The dump format is pinned in the host, not in SQL.** SQLite's own REAL-to-text
differs between versions: SQLite 3.51 renders `0.1` as
`0.10000000000000001` in both `quote()` and `printf('%!.17g')`, where 3.53
renders `0.1`. `printf('%.17g')` agrees across versions but is lossy:
`0.1+0.2` prints `0.3` (§12.7). So the dump is:

```
for table in sorted(every table except sqlite_% and entries_fts_% shadows):
  "T " + table
  for row in SELECT typeof(c1), c1, typeof(c2), c2, … FROM table ORDER BY <primary key, else every column>:
    "R " + join(" ", cell(type, value) for each column in name order)
cell: 'null'      -> "N"
      'integer'   -> "I" + decimal
      'real'      -> "F" + 16 lowercase hex digits of the IEEE-754 bit pattern   // JS: DataView.getBigUint64; Swift: Double.bitPattern
      'text'      -> "S" + JSON string of the UTF-8 text
      'blob'      -> "B" + lowercase hex
then "FP " + the shape fingerprint of §6.5, as sorted JSON.
```

JS and Swift give the same bits: `0.1` is `3fb999999999999a` in both.

Other rules for paired steps:
- **No `catch`** inside either implementation.
- **No one-engine repair of shared data (D3).** The iOS review-backlog step
  stays frozen history.
- **A step that adds a rule an older writer could break ships an audit check
  for it in both engines.** After an old build's visit (§2.6, step 4), the audit
  is what finds the breakage.

### 5.4 The contract runner, and how it reports errors

The same algorithm runs on both engines. On the web it is
`lib/db/core/contract-runner.ts`. On iOS it is `ContractRunner`, which runs
**entirely inside `dbQueue.writeWithoutTransaction`**: `dbQueue.write` wraps its
closure in a transaction, where `PRAGMA foreign_keys` is a no-op.

```
for step in ContractSteps.all where step.version > COALESCE(file.contract_version, ''), ascending:
  priorFK     = PRAGMA foreign_keys
  priorLegacy = PRAGMA legacy_alter_table            // defaults differ by build (bun on macOS: 1)
  if step.foreignKeysOff:
    exec "PRAGMA foreign_keys = OFF"                 // BEFORE BEGIN
    assert (PRAGMA foreign_keys) == 0                // fails loudly if a transaction is already open
  brokenBefore = step.foreignKeysOff ? count(PRAGMA foreign_key_check) : 0
  exec "BEGIN IMMEDIATE"
  try:
    if step.legacyAlterTable: exec "PRAGMA legacy_alter_table = ON"
    run step body                                    // no try/catch inside
    if step.foreignKeysOff and count(PRAGMA foreign_key_check) > brokenBefore:
      throw ContractStepError(version, "broke N foreign key references")
    stamp (S1)
    exec "COMMIT"
  catch e:
    exec "ROLLBACK"
    throw ContractStepError(version: step.version, sqliteCode, message: e.message)
  finally:
    exec "PRAGMA legacy_alter_table = \(priorLegacy)"   // restored, not forced OFF
    exec "PRAGMA foreign_keys = \(priorFK)"
```

- **Errors are never swallowed.** `isAlreadyAppliedError`
  (`schema.ts:815-841`) stays, but only for the frozen web list, and a test
  asserts that contract steps never pass through `runMigrationStmt`. The iOS
  frozen bodies' `duplicate column` catches stay frozen too.
- **The foreign key check counts only new breakage**, as the web does
  (`schema.ts:915`). GRDB's own check, used only by the frozen list, counts
  every violation (`GRDB/Migration/Migration.swift:98`); see open question 7.
- **What the user sees:**
  - On open: the existing "couldn't upgrade" path (`FinchStore.swift:174-186`;
    on the web `open()` rejects and the cache clears, `server.ts:123-124`), with
    the step version added.
  - On import: `PackError.migrationFailed("step <version>: …")`, or the web
    route's error. The live file is untouched, because the migration ran on the
    staged copy.
  - The file stays at its last completed step either way.

---

## 6. The baseline upgrade (step `B`)

### 6.1 What it is

Step `B` is the first contract step. It is paired, because it branches on the
file's shape. It brings any file to exactly the `baseline.sql` shape, which is
today's iOS shape:
- the `entries.group_id`, `entries.interledger_link_id` and
  `scheduled_templates.start_time` columns;
- `'interledger'` in both CHECKs;
- all six `entries` triggers;
- `db_metadata.contract_version` and `db_metadata.min_reader_version`.

It then proves the result and stamps B / B / B. It runs only on files where
`contract_version` is NULL, which is every file in existence today.

### 6.2 The exact order

Everything below runs inside the runner's transaction (§5.4). The step declares
`foreign_keys_off: true` and `legacy_alter_table: true`.

```
0.  before = counts(db)                                                  -- §6.6
    refuseUnknownColumns(entries); refuseUnknownColumns(categories)       -- §6.4: the rebuild copies
        -- baseline columns only, so an unknown column there would be silently dropped

1.  -- additive columns, each guarded by PRAGMA table_info, never by catching an error
    ALTER TABLE entries             ADD COLUMN group_id TEXT;
    ALTER TABLE entries             ADD COLUMN interledger_link_id TEXT;
    ALTER TABLE scheduled_templates ADD COLUMN start_time TEXT;
    ALTER TABLE db_metadata         ADD COLUMN contract_version TEXT;
    ALTER TABLE db_metadata         ADD COLUMN min_reader_version TEXT;

2.  -- entries, if checkList(entries, kind) lacks 'interledger' (§6.4)
    <baseline CREATE TABLE entries, with only the table name changed to entries_new>;
    INSERT INTO entries_new (<every baseline entries column>) SELECT <same> FROM entries;
    DROP TABLE entries;                       -- takes its indexes and its triggers with it
    ALTER TABLE entries_new RENAME TO entries;

3.  -- categories, if checkList(categories, system) lacks 'interledger'
    <baseline CREATE TABLE categories, renamed to categories_new>;
    INSERT INTO categories_new (<baseline columns>) SELECT <same> FROM categories;
    DROP TABLE categories;
    ALTER TABLE categories_new RENAME TO categories;

4.  -- converge: every baseline object absent from sqlite_master (by name) is created
    -- from its baseline statement. This brings back the indexes and triggers dropped
    -- in 2–3, plus anything an older file never got. It replaces applySchema-on-open.

5.  -- FTS, only if step 2 ran
    DELETE FROM entries_fts;
    INSERT INTO entries_fts (id, description, notes)
         SELECT id, COALESCE(description,''), COALESCE(notes,'') FROM entries;

6.  -- pending_kind consistency (iOS's 2026-11-24 repair, now shared)
    UPDATE entries SET pending_kind = NULL WHERE status <> 'pending' AND pending_kind IS NOT NULL;
    UPDATE entries SET pending_kind = CASE WHEN date > :today THEN 'upcoming' ELSE 'due' END
     WHERE status = 'pending' AND pending_kind IS NULL;               -- :today from `now`

7.  shapeCheck(db)                         -- §6.5
8.  countCheck(before, counts(db))         -- §6.6
    -- then the runner's foreign_key_check, and the stamp B / B / B
```

**Only the table name changes** in steps 2 and 3. The text replaced is
`CREATE TABLE entries (` and nothing else, so the self-references
`refunded_entry_id REFERENCES entries(id)` and
`parent_id REFERENCES categories(id)` stay as written. The `legacy_alter_table`
RENAME leaves them pointing at the final names. The round-1 review checked this
("selfref" variant, §12.5): a refund link survives and is SET NULL when its
target is deleted, and a parent link likewise.

**Why this order:**
- Columns go first, so the copy can name every baseline column.
- `entries` comes before `categories`, the same order as iOS's frozen steps.
  Under these pragmas neither rebuild depends on the other.
- Indexes and triggers come after the copy, so no clock-dependent trigger fires
  during it.
- The documented create–copy–drop–rename order beats iOS's rename-aside: run
  with `legacy_alter_table` OFF by mistake, it aborts at the RENAME instead of
  committing dangling references (§6.3).

### 6.3 The pragmas, and the evidence

The rule is `foreign_keys` OFF set before BEGIN, plus `legacy_alter_table` ON.
The matrix (§12.1, reproduced in round 1 on both runtimes and on web-shaped and
older iOS-shaped files):

| `foreign_keys` | `legacy_alter_table` | `entries` rebuild | `categories` rebuild (no RESTRICT child) |
|---|---|---|---|
| **OFF before BEGIN** | **ON** | **ok, both methods** | **ok, both methods** |
| OFF before BEGIN | OFF | documented order: aborts at RENAME (`error in trigger tr_post_sealed_insert: no such table: main.entries`). Rename-aside: **commits**; foreign keys point at `entries_old` and 4 posting triggers dangle, so every later posting write fails | documented order: ok. Rename-aside: **commits**, foreign keys point at `categories_old` |
| ON | ON | documented order: **commits with every posting, tag link, receipt and refund link deleted** (12→0, 3→0, 1→0, 1→0) | **commits with every posting category, template category and parent link set to NULL** |
| ON | OFF | rename-aside: **commits, everything deleted, references dangling** | same silent SET NULL |
| OFF *inside* the transaction | either | identical to ON | identical to ON |

The round-1 review also ran 30 behaviour probes on the result: triggers,
cascades, SET NULL, RESTRICT, the seal, currency, holdings, and the widened
CHECKs. After the passing combination, all 30 matched a fresh database.

### 6.4 Shape detection for files with the same stamp

Every operation is gated on the file, never on its version.

- **Columns:** `PRAGMA table_info`.
- **CHECK lists:** the stored DDL is parsed **with SQL comments stripped first**
  (`--…` to end of line, and `/*…*/`). A comment quoting a CHECK must not match.

  ```
  checkList(table, col) = items of the first match of
      /CHECK\s*\(\s*<col>\s+IN\s*\(([^)]*)\)/i   in stripComments(sqlite_master.sql)
  items = every '…' literal in the group
  ```
- **Objects:** by name.
- **`refuseUnknownColumns(t)`:** for `entries` and `categories`, every column in
  `table_info(t)` must be in the baseline column list or in the column-add list
  of step 1. Anything else aborts the step with
  `ContractStepError("unknown column entries.<name>")`, because the rebuild would
  otherwise drop it.

  The round-1 review ran a history check over every schema commit since the
  cutover. The only definitions in those two tables that differ from the
  baseline are the two CHECK lists, so no known file trips this.

### 6.5 The shape check

`fingerprint(db)` contains:
- per table: the set of `(name, type, notnull, dflt_value, pk)` from
  `table_xinfo`, with column order ignored;
- the set of `foreign_key_list` rows;
- the CHECK clauses, comment-stripped and normalised;
- per index and trigger: its normalised SQL;
- whether `entries_fts` exists. Its `entries_fts_*` shadow tables are ignored.

The rule is that every baseline object must be present and equal. Extra objects
(`grdb_migrations`, the legacy `transactions` family) and extra columns are
allowed **outside `entries` and `categories`**, but only nullable or defaulted
columns, such as `accounts.opening_balance_base … NOT NULL DEFAULT 0`
(`schema.ts:534`). Extras are reported in the step result; nothing is dropped.

**Measured** (§12.3): a web-shaped file upgraded this way has an empty
fingerprint difference from a fresh baseline file. A second run does nothing, it
does nothing on an iOS file, and it restores exactly the two missing triggers on
an older iOS file.

### 6.6 Row counts checked before and after

These must be equal. A column added in step 1 counts 0 before.

| count | why |
|---|---|
| every `CANONICAL_TABLES` table (`queries/metadata.ts:47`) | nothing appears or disappears |
| `entries`, `postings`, `entry_tags`, `entry_attachments` | the cascade children of `entries` |
| `entries_fts` | equals `entries` when step 5 ran, else unchanged |
| non-null `entries.group_id` / `entries.interledger_link_id` | the iOS-only links |
| non-null `entries.refunded_entry_id` | the self-reference |
| non-null `postings.category_id` | the SET NULL child of `categories` |
| non-null `categories.parent_id`, non-null `scheduled_templates.category_id`, `scheduled_splits` | the other children of `categories` |

### 6.7 Testing on every backup era

1. **The era corpus**, `contract/fixtures/eras/`, holds one file per shape that
   can still be opened:
   - **Nine web eras**, one per `SCHEMA_VERSION` shipped since the cutover
     (`2026-06-14`, `07-17`, `07-20`, `07-21`, `07-22`, `07-23`, `08-12T00`,
     `08-12T01`, `10-19`). Each is produced by that commit's own code: seed,
     then scripted writes.
   - **iOS eras**, from the frozen list run `upTo:` each boundary where the
     shape changed. Some start from the `2026-06-14` web era, others from the
     Phase 1.0 DDL (`bae65569`). They include interledger pairs and a grid
     purchase.
   - **Damaged variants:**
     - no `pending_kind` triggers;
     - a per-ledger `counterparties`;
     - no `opening_balance_base`;
     - leftover legacy `transactions` tables;
     - a hot rollback journal (§2.1.1);
     - a `lowered` file (§2.6).

   **Each era runs through the whole new open path**, not just step `B`:
   `probe`, recovery, admit, the frozen list, the contract runner and the
   audit. It runs once as a live file and once as an import on both engines,
   which gives the byte-equal dumps of §5.3. Each case must:
   - pass the shape and count checks;
   - keep its audit result;
   - project the same values before and after, new nullable fields aside.
2. **Copies of real backups**, one per year and month the owner has. The owner
   supplies them, they stay outside the repo, and both engines run them. The
   §6.6 counts go in the PR, as `CLAUDE.md`'s review extra for migrations asks.
   The live ledger is never touched.
3. **Timing.** Step `B` is timed on the **largest** real backup:
   - on the web server;
   - **on the iPhone** (a dev build on the owner's device, run on a copy inside
     the app's sandbox, with a time limit agreed in the step-5 issue);
   - on the Mac.

   `B` runs before first paint on launch, so a slow rebuild is a launch the
   user watches. If the iPhone run takes more than about 2 s, the step-5 issue
   must decide whether launch shows a progress view.
4. **The mutation check.** In a scratch copy of the tree, the corpus runs with
   each pragma setting deliberately wrong and with each guard removed. The
   count check, shape check and `refuseUnknownColumns` must each turn a test
   red.

### 6.8 When step `B` fails

The step rolls back and the file stays as it was. The failure surfaces as in
§5.4, and a shape mismatch names the object.

---

## 7. The overwrite warning

### 7.1 The fields

The fields are added by a contract step in step 6, which raises
`min_reader_version` (§7.6). They live in the database, and the manifest copies
them for display:

| `db_metadata` column | meaning |
|---|---|
| `lineage TEXT` | A JSON array, newest first, capped at 32: `[{"id": uuid, "at": ISO}]`. These are the manual exports this file descends from. |
| `change_count INTEGER` | User changes since the newest lineage entry. **NULL means unknown**: the file is from before step 6, or an old build has visited it (§2.6). |
| `instance_id TEXT` | This live file's own timeline. A new uuid on a fresh file and on **every import or restore** (set on the staged copy just before the swap). It is never changed by an export. |

The new manifest fields are `export_id`, `export_kind`
(`"manual" | "automatic" | "as-is"`), `lineage`, `change_count` and
`instance_id`. `db_metadata` is outside sync (`DownSync.swift:23`) and outside
the checksum (`checksum.ts:3`).

### 7.2 What counts as a user change: marked at the call site

The same action is sometimes the user and sometimes the machine.
`setExchangeRate` is sent both by the manual rate sheet
(`ManualRateSheet.swift:261`) and by the rate updater, through `applyBatch`
(`RateAutoUpdater.swift:100`). So the count can't be decided by action name.

- Each engine's dispatcher takes an **origin**:
  - iOS: `Apply.applyReturningId/Count(…, origin: .user | .ambient)`, threaded
    through `FinchStore.apply`, `applyReturningId` and `applyBatch`;
  - web: `applyMutation(exec, action, args, { origin })`.
- In the same transaction as the action, the dispatcher runs
  `UPDATE db_metadata SET change_count = change_count + 1 WHERE id = 1` when the
  origin is `.user`. NULL stays NULL.
- **The default is `.user`.** A forgotten marking produces a needless warning,
  which is safe. The opposite mistake would hide changes.
- Call sites that pass `.ambient`:
  - `RateAutoUpdater` (iOS), and the web's rate auto-update if it gains one;
  - `FinchStore.autoPostDueScheduled`, which uses `Apply.applyAutoPostDue`
    (`Apply.swift:101`). Its counting is fixed here: it is always ambient, even
    when a sheet triggers it (`ScheduledSheet.swift:295`), because any device
    reproduces it;
  - `rollBudgetsIfDue` and the `pending_kind` refresh;
  - seeding (`seedMinimalStarter`, `SimulatorDemoSeed`, web `seedDatabase`),
    migrations, and export stamping.
- A test on each engine drives each listed call site and asserts the counter
  didn't move, and drives one user path per action family and asserts it did.

### 7.3 Exports, by kind

| kind | who | live file | the exported copy |
|---|---|---|---|
| manual | iOS `ExportButton` (`ExportButton.swift:36, 118`), web `/api/export` | new `id`; `lineage = [{id, at}] + lineage` (capped); `change_count = 0`, in one write that doesn't count | the same values, plus its `instance_id`; manifest `export_id = id` |
| automatic | iOS `AutoBackupManager` (`:120`: the local latest, the iCloud folder, `flush()`); web `autoBackupLocked`, including the safety snapshot (`server.ts:406, 484`) | **untouched** | the live values as they are, including `instance_id`; `export_id = null` |
| as-is | kept copies; refused live files | untouched | nothing stamped |

### 7.4 The verdict

```
verdict(live, pack) -> OK | Warn(count?, since?)
  live: 'unopened' | { lineage, changes, instance }     -- 'unopened' covers a refused live file too
  pack: { lineage, changes, instance } from the staged database after its staged migration;
        missing columns there = unknown

  1. live == 'unopened'                                    -> OK   // a copy is kept on replace (§2.3)
  2. live.lineage == [] and live.changes == 0              -> OK   // fresh install
  3. live.changes == NULL or pack.lineage unknown          -> Warn()
  4. head = live.lineage[0]?.id                            // may be nil
  5. head != nil and head in pack.lineage and live.changes == 0
                                                           -> OK   // live IS head's state; the pack descends from it
  6. pack.instance == live.instance and pack.lineage[0]?.id == head and pack.changes != NULL:
       d = live.changes - pack.changes
       d == 0 -> OK;  d > 0 -> Warn(count: d, since: pack.exported_at);  d < 0 -> Warn()
  7. head != nil and head in pack.lineage                  -> Warn(count: live.changes, since: head.at)
  8.                                                       -> Warn()
```

Rule 6 is the only rule that compares counts, and only on **one timeline** (the
same `instance_id`). Counts from two devices that both started at the same
export can be equal by chance. Round 1's rule compared them anyway; that was
finding 4.

Worked examples (the phone is iOS, the desk is the web):

| case | live before | pack | verdict |
|---|---|---|---|
| A. The phone exports X; the desk imports X, makes 5 edits and exports Y; the phone imports Y. | phone `[X]`, 0, p1 | manual `[Y,X]`, 0, d1 | rule 5 → **OK** |
| B. The same, but the phone made 3 edits after X. | `[X]`, 3, p1 | manual `[Y,X]`, 0, d1 | rule 7 → **Warn(3, since X)** |
| C. The phone restores its own automatic backup, taken at `[X]`, 1. | `[X]`, 4, p1 | automatic `[X]`, 1, p1 | rule 6 → **Warn(3)** |
| **D. Round-1 review case:** the phone exports X (`[X]`, 0, p1). The desk imports X (`[X]`, 0, **d1**: renewed). Both edit: the phone 3, the desk 3. The phone's automatic copy (`[X]`, 3, p1) reaches the desk, which imports it. | desk `[X]`, 3, d1 | automatic `[X]`, 3, p1 | Rule 5: changes ≠ 0. Rule 6: p1 ≠ d1, not compared. Rule 7: X ∈ lineage → **Warn(3, since X)**. Round 1 returned OK here, and the desk's 3 edits were lost. |
| E. The phone imports an unrelated old pack W. | `[X]`, 0, p1 | manual `[W,V]` | rule 8 → **Warn** |
| F. A fresh install imports anything. | `[]`, 0 | any | rule 2 → **OK** |
| G. The first import after step 6, or after an old build's visit. | `[…]`, NULL | any | rule 3 → **Warn** |
| H. The desk, unchanged since importing X, imports the phone's automatic copy. | `[X]`, 0, d1 | automatic `[X]`, 3, p1 | rule 5 → **OK** (the desk is exactly X; the copy holds X plus 3 changes) |

### 7.5 Where it runs: before `flush()` or replace, on every path

The order is parse → extract → probe/admit → (web: checksum) → staged migration
→ audit → **verdict** → *(UI: confirm on Warn; the audit-failure offer)* →
automatic safety backup → **renew `instance_id` on the staged copy** → swap.

| path | change |
|---|---|
| iOS file import (`ImportButton.swift:44`: `flush()` then `loadPack`) | `stagePack` → verdict → confirm → `flush()` → `commitImport`. `loadPack` (`FinchStore+ImportExport.swift:24-48`) splits into those two phases. |
| iOS Backups restore (`BackupsVC.swift:471`, `SettingsBackupsView.swift:341`) | the same two phases |
| iOS Force import (`SettingsTab.swift:437-452`, `AboutSettingsVC.swift:215`) | `PendingRejected` keeps the verdict, and one confirmation covers both warnings |
| iOS kept-copy restore | usually `unopened` → OK; otherwise the copy's own lineage, and unreadable → Warn |
| web `/api/import`, `.finch` and bare `.sqlite3` | on Warn without `confirmOverwrite=true`: `409 { code: 'import.overwrite', count, since }`, and the staging folder is removed |
| web `/api/restore-backup` (`server.ts:544-557`) | the same, with `{ name, confirmOverwrite }`; a legacy `.sqlite3.bak` has no lineage, so it warns |

### 7.6 The step-6 version bump

The lineage columns raise `min_reader_version`. An older build would never
count a change, and the warning would silently stop protecting anything.

---

## 8. `contract/` layout and the web's read support

### 8.1 Layout

```
contract/
  README.md               the rules of this document, short
  versions.json           { frozen_version, baseline_version, baseline_sha256 }
  schema.sql              fresh files only
  baseline.sql            frozen at step B, hash-pinned
  steps/<YYYYMMDDTHHMMSSZ>/  step.json, up.sql | README.md, fixture/
  pack-format.md          the normative .finch description, including format "2"; WIRE_FORMAT §4 points here
  fixtures/eras/          the era corpus, plus each era's committed .after.dump
  tools/generate.ts       the generator; --check for CI
```

The ambient list is gone: ambient writes are marked at the call site (§7.2).
The generated parity fixtures stay where they are (open question 2). iOS tests
read `contract/fixtures/` through `#filePath`.

### 8.2 Read support: every reader that branches on kind, before `B` merges

Today, interledger halves and grid purchases sit outside the shared parity
snapshot (`Schema.swift:411-415`). So nothing would notice the web reading them
differently. The read-support build:

1. **Projection** (`lib/db/queries/transactions.ts:95-102, 105-240`): projects
   `group_id` and `interledger_link_id`, as iOS projects `groupId`
   (`Projection.swift:17, 83`), and adds `'interledger'` to `Tx['kind']` (cast
   at `:66`).
2. **`purchaseKey`** (`lib/select.ts:22`) uses `t.entryId ?? t.id`; iOS's
   (`Models.swift:112`) uses `groupId ?? entryId ?? id`. **This is a divergence
   today.**
3. **Every reader that branches on kind** joins the parity gate. Each site
   below gets an export-fixtures scenario with an interledger pair and a grid
   purchase, compared against iOS.

   The list comes from
   `grep -rnE "kindOf\(|isSpend\(|\.kind (===|!==|==|!=) |kind (=|!=|<>|IN) ?\(?'|'transfer'|'refund'|'adjustment'" frontend/lib`
   at `2b52347c`, keeping the readers and leaving out tests and write paths. The
   build re-runs the grep and adds any new site.

   | file | lines | readers |
   |---|---|---|
   | `lib/select.ts` | 59-60 (`kindOf`, its type lacks `'interledger'`), **64 (`isSpend`)**, 140, 190, 218, 276-280, 318-321, 372, 403, 450, 475-476, 551, 637, 760-767, 890-892, 957, 999, 1076, 1251-1259, **1419 (`selectTransfers`)**, **1617-1652 (`budgetProgress`)** | categorySpend, monthlySpending, dailySpending, netWorthByMonth/Explained, monthForecast, incomeCategoryFlow, monthlyCashflow, recentExpenses, findDuplicate, weeklyDigest, whatIfBaseline, merchantStats, anomalyScore, suggestCategory, accountForecast, selectTransfers, budgetProgress |
   | `lib/insights.ts` | 123, 162, 206, 242, 271 | insights |
   | `lib/budgets/rollover.ts` | 83 | rollover |
   | `lib/db/state.ts` | 53 | projected state |
   | `lib/db/queries/transfers.ts` | 16, 20, 106 | the transfers list (`kind = 'transfer'` only, so interledger halves are absent) |
   | `lib/db/queries/ledgers.ts` | 30 | the ledger switcher's counts |
   | `lib/db/queries/export.ts` | 27, 45 | the CSV/export kind column |
   | `lib/db/queries/categories.ts` | 12-13, 91-92, 210-211 | category usage counts |
   | `lib/rules/engine.ts` | 29, 31, 105 | rule matching on kind |
   | `lib/store/transactions/state.ts` | 42-43, 64 | client store filters |

   The iOS mirrors are `Selectors.swift:12-18, 108, 128, 157, 175, 522-525, 591-592, 629`,
   `TimeSeries.swift:84, 107, 122-123`, `Insights.swift:109-319`,
   `InsightRules.swift:116, 123`, `Forecast.swift:264-456`,
   `NetWorth.swift:116-117`, `WhatIf.swift:73-75`, `Projection.swift:20, 168`
   and `Projections+State.swift:188`.

   Where the engines **agree** today, as with `monthlyCashflow` and
   `budgetProgress`, the build keeps the behaviour and adds the fixture. Open
   question 4 asks whether that behaviour is right. Where they **disagree**, as
   with `purchaseKey` and possibly `selectTransfers`, which has an iOS
   counterpart in the Interledger domain, the build reports it rather than
   picking a winner (D9).
4. **Audit** (`lib/db/core/entries.ts:921-955`): the build ports iOS's
   interledger shape rule (`Audit.swift:114, 138-143`).
5. **UI labels:** "Transfer to/from <ledger>" (using `interledger_link_id`), and
   the group of a grouped row.

### 8.3 The #872 locks

**They stay.** Read support is about reading; D8 lifts a lock only when the web
can *write* that kind, with parity tests. From `B` on:
- `hasGroupId` (`locked-entries.ts:35-38`) and its predicates (`:41-45`) lose
  the branch for files without the column.
- The web's writable `EntryKind` keeps excluding `'interledger'`, under a test.
  The schema now accepts it on web files too.
- The ledger-delete and rebase refusals (`:74-103`, #876) are unchanged.

---

## 9. What this design changes in existing docs (done by the builds)

- `IOS_MACOS_WIRE_FORMAT.md` §4: format `"2"`, "before any upgrade", the new
  manifest fields. It moves to `contract/pack-format.md` in step 4.
- `frontend/lib/db/core/schema.ts:470-476`: the Versioning comment.
- `ios/CLAUDE.md` (TestFlight notes) and `frontend/README.md`: don't install or
  run a build older than the newest one that has opened the ledger (§2.6).

---

## 10. Open questions, with recommendations

*New or widened since round 1 are marked.*

1. **"Opens read-only" means protected and exportable, not displayed (§2.3).**
   *Recommend:* confirm. *(Widened)* Two consequences the owner should see:
   - **Old builds do display a too-new file.** A build from before step 3
     can't refuse (§2.6), so "not displayed" holds only for checking builds.
   - **A viewable mode would need a second field,** `min_writer_version`, added
     later as a step that raises the minimum.
2. **Where the parity fixtures live.** *Recommend:* keep the generated ones in
   place until split day. SwiftPM can't take resources from outside the `ios/`
   package root. The format fixtures go in `contract/fixtures/`.
3. **"Proven safe for older apps by a fixture" (D6).** *Recommend:* every step
   raises the floor for now.
4. *(Widened)* **How interledger rows count.**
   - Both engines count an interledger half as income or expense in
     `monthlyCashflow`.
   - Both count it as spending in `budgetProgress` when the budget matches its
     account (`select.ts:1649-1652`, `Selectors.swift:522-525`): a transfer to
     your other ledger then uses up a budget.
   - `selectTransfers` leaves it out of the web's Transfers list.

   *Recommend:* keep parity in step 5, and file one two-engine issue covering
   cashflow, budgets and the transfers list, for the owner to decide.
5. **`BASELINE_VERSION`.** *Recommend:* UTC midnight of the day step 5's PR is
   opened.
6. **The first import after step 6 always warns.** *Recommend:* accept.
7. *(Widened)* **GRDB fails a frozen migration on any foreign key violation
   already in the file** (`Migration.swift:98`), while the web counts only new
   ones. This now also covers the old-iOS tripwire re-run (§2.6): on such a
   file, the old build shows its "couldn't upgrade" message instead of opening.
   That is fail-closed, but the user can't open the ledger in the old build.
   *Recommend:* leave it. The era corpus shows whether any real backup trips it.
8. **D4's "fixed baseline version" is read as `FROZEN_VERSION`** stamped once
   (§3.2). *Recommend:* confirm.
9. **Step 7 (translation copy) ordering.** *Recommend:* first, or in parallel.
10. *(Widened)* **How strict the shape check is (§6.5).** *Recommend:* strict on
    baseline objects, strict on unknown columns in `entries` and `categories`
    (the rebuild would drop them), lenient on extras elsewhere. Real-backup
    failures get explicit convergence operations, never a looser check. The
    history check found only the two CHECK lists differing in those tables, so
    the strictness is expected to cost nothing on known files.
11. *(New)* **Kept copies of a "needs a newer finch" file are exempt from the
    cap of 3 (§2.3).** This changes the owner's 2026-12-14 rule for that one
    kind of copy, and those copies then pile up until deleted. *Recommend:*
    exempt them, since each is the user's newest data. The Backups list shows
    them with a "needs a newer finch" label, and they can still be deleted.
12. *(New, product)* **What the user sees after an old build visited the
    ledger (§2.6, step 5).** *Recommend:* a one-time notice after the audit
    finishes: *"An older version of finch opened this ledger. finch has checked
    it: no problems found"*, or *"…: N problems — see Settings › Database"*.
    The next import also warns (rule 3).

    The alternatives:
    - say nothing: the audit indicator alone;
    - refuse the file until the user confirms: safer, but it blocks the ledger
      over a visit that is usually harmless.
13. *(New, product)* **The procedural rule in §2.6** ("don't install an older
    build than the newest that has opened the ledger") is the only protection
    against an old build restoring over newer data. *Recommend:* accept it as a
    documented rule. A technical guard isn't possible (§12.6).
14. *(New)* **Step `B`'s launch time on the iPhone (§6.7, item 3).**
    *Recommend:* measure first. Add a progress view only if the largest real
    backup takes more than about 2 s.

---

## 11. Follow-up build issues (not filed; the orchestrator files them after review)

In order. Each merges before the next unless noted.

1. **Translation copy (step 7 of #861, recommended first, open question 9).**
   Copy the 34 zh strings into iOS's own list, and drop the cross-dependency in
   `build-xcstrings.ts`.
2. **Version checks (step 3).** Writes nothing new into files.
   - `probe` with the recovery open, missing-file handling and the shape test
     for pre-double-entry files; and `admit` (§2.1), on every path in §2.2.
   - **The web's checksum moves before any migration; web imports swap in the
     staged, migrated copy.**
   - Refused-live states and the cap exemption (§2.3); refused imports and
     `.noLedger` (§2.4).
   - S3 never-lower; **the frozen iOS list's stamp-once (§3.2.1)**; S6; S7.
   - **Readers accept pack format `"2"`**, and the optional manifest fields.
   - The `lowered` handling of §2.6 (it can't trigger until step 5, but it ships
     here so that every checking build has it).
   - The §9 doc lines; new copy with zh.
   - Fixtures:
     - a file at `FROZEN_VERSION`+1;
     - a pre-double-entry file;
     - a malformed file;
     - a hot journal;
     - an empty pack;
     - a `lowered` file.
   - **Done = installed on iPhone, Mac and web, confirmed by the owner (§2.5).**
3. **`contract/` folder and stamping (step 4).**
   - `contract/` (§8.1): `schema.sql` = `baseline.sql` = today's iOS shape, with
     comments unified and no PRAGMA; `versions.json`; the generator with
     `--check` in `guards`.
   - `Schema+Generated.swift` and `contract.generated.ts`, with hash tests.
   - The web-vs-contract DDL guard test, with an allowlist (the three columns
     and two CHECKs).
   - `BaselineSchema` in the two frozen bodies.
   - The contract runner on both engines (`writeWithoutTransaction`, prior-value
     pragma restore, no steps yet), with tests.
   - The pinned dump format (§5.3) and its cross-engine test harness;
     `pack-format.md`.
   - Depends on 2 merged.
4. **Web read support (part of step 5; in parallel with 3).** §8.2 items 1-5,
   with every listed site given a fixture. Divergences found go into a report
   for the owner, open question 4. Must merge before 5.
5. **Baseline upgrade (step 5).**
   - Paired step `B` (§6), with the two new `db_metadata` columns.
   - The era corpus through the whole open path on both engines, with
     byte-equal dumps (§5.3, §6.7), plus owner-supplied real backups.
   - The device timing (open question 14).
   - Remove `applySchema` on existing files.
   - The frozen-list gate keyed on `contract_version`, and the iOS tripwire.
   - **Writers emit pack format `"2"`.**
   - The web builds from the contract.
   - The locks simplified.
   - **Gate: issue 2 installed everywhere.** Depends on 3 and 4.
6. **Overwrite warning (step 6).**
   - Contract step `B+n` adding `lineage`, `change_count` and `instance_id`, and
     raising the floor.
   - Origin threading and call-site marking (§7.2).
   - Export kinds; the verdict (§7.4) with examples A–H as tests; the two-phase
     import on every path.
   - The `change_count = NULL` part of §2.6's `lowered` handling.
   - New copy with zh.
   - Depends on 5.

---

## 12. Evidence: the scratch experiments

Every experiment ran in a session temp folder outside the worktree. Runtimes:
- bun 1.3.10 with bun:sqlite, SQLite 3.51.0 (default `legacy_alter_table` 1);
- node with better-sqlite3, SQLite 3.53.1 (default 0);
- `/usr/bin/sqlite3` 3.51.0, Apple's build, the same family as iOS's system
  SQLite.

### 12.1 The rebuild matrix, and hot journals

**Rebuild:** the seed is a web-shaped file with:
- 6 entries, including a refund pointing at a later entry;
- 12 postings, 5 of them categorised;
- 3 tag links and 1 receipt;
- `group_id` and `interledger_link_id` values;
- a category with a template, a split and a child.

Both rebuild methods ran under every pragma combination on both runtimes, with
counts, `foreign_key_check`, `integrity_check`, foreign key targets, dangling
`*_old`/`*_new` text, and a probe that writes a sealed entry. The results are in
§6.3: only "OFF before BEGIN + ON" passes everywhere.

**Hot journal (round 2):**
- 20,000 committed rows; a child process with `cache_size = 5` and
  `cache_spill` on updates every row twice inside one transaction, then
  SIGKILLs itself. The 2.4 MB journal remains, and uncommitted bytes are in the
  main file.
- A read-only open fails: `attempt to write a readonly database`,
  `SQLITE_READONLY_ROLLBACK` 776.
- One read-write open, one read and a close remove the journal.
- A read-only probe then reads 20,000 rows and 0 uncommitted.
- Without the forced spill (the round-1 review's smaller runs reproduced here),
  the read-only probe succeeds. The failure depends on dirty pages reaching the
  file, which is exactly the crash case.

### 12.2 Read-only export

`VACUUM INTO` from a read-only connection, with an un-checkpointed `-wal`, gave a
full copy on both runtimes, and writes were refused.

### 12.3 Shape detection and convergence

A web-shaped file upgraded by §6.2:
- reported every operation it ran;
- parsed the CHECK lists before and after (the stored text becomes
  `CREATE TABLE "entries"`);
- ended with an **empty fingerprint difference** from a fresh baseline file;
- did nothing on a second run.

The same procedure did nothing on an iOS file, and on an iOS file without the
two `pending_kind` triggers it recreated exactly those two.

### 12.4 Version comparison in SQLite

`MAX('2026-10-19T00:00:00Z','2027-01-10T00:00:00Z')` is the later value.
`MAX('7','2026-…')` is `'7'`, which is why non-ISO values are `malformed`.
`MAX(NULL, x)` is NULL, and so is `NULL + 1`.

### 12.5 Reproduced from the round-1 review

All of these ran in our own temp folder from copies of the reviewer's scripts.
- **Old web lowers the mirror.** Today's `applySchema` plus `migrate()` on a
  file stamped `schema_version = min_reader_version = 2027-01-10T00:00:00Z`
  gives `schema_version = 2026-10-19T00:00:00Z` and
  `min_reader_version = 2027-01-10T00:00:00Z`. The new column survives; the
  mirror is lowered.
- **The checksum changes when `B`'s columns are added.** `computeChecksum` on a
  web file gave `adc72ae2…` before adding `group_id`, `interledger_link_id` and
  `start_time`, and `e49fbb84…` after. A checksum compared after the staged
  migration would reject every healthy file from before `B`.
- **Schema history.** The reviewer's history check (read-only) over every
  schema commit since the cutover finds that only `categories.system` and
  `entries.kind` differ from the baseline.
- **Behaviour after the rebuild**, from the reviewer's result files: 30
  trigger, foreign key and CHECK behaviours, including the "selfref" variant,
  match a fresh database after the passing combination.

### 12.6 Why the file can't guard itself against old builds

A trigger that refuses writes unless the connection proves it is a new build
needs some per-connection signal.
- **A SQL function:** bun:sqlite's `Database` has no API to register one (its
  prototype offers `run`, `prepare`, `query`, `transaction`, `exec`,
  `serialize`, `loadExtension`, `fileControl`, `close`). better-sqlite3 has
  `.function`.
- **A TEMP object:** on both runtimes, a main-schema trigger referencing a name
  that exists only as a TEMP view fails with `no such table: main.finch_writer`.
  Triggers resolve names in their own schema.

So a guard would break the web's bun test suite, or wouldn't work at all.
Rejected; §2.6 states the limit instead.

### 12.7 Pinning number formats for cross-engine dumps

The same 12 REALs through each SQLite build:
- **`quote()` and `printf('%!.17g')` differ between versions.** SQLite 3.51
  (bun and system) gives `0.10000000000000001` and
  `3.333333333333333148e-01`; 3.53 gives `0.1` and `0.33333333333333332`.
- **`printf('%.17g')` agrees across versions but loses digits:** `0.1+0.2`
  prints `0.3`.
- **Host-side IEEE-754 bit patterns are exact and identical** in JS and Swift:
  `0.1` is `3fb999999999999a` and `1/3` is `3fd5555555555555` in both.

Hence the §5.3 format.

### 12.8 Not run

No iOS or GRDB code was run. GRDB's foreign key handling (7.11.0,
`Migration.swift:28-110`: `.deferred` turns `foreign_keys` OFF before its
transaction and checks every violation at the end) and its creation of
`grdb_migrations` were read from source.

---

## 13. Review round 1 (adversarial): findings and resolutions

| # | finding | resolution |
|---|---|---|
| Blocker | Old builds lower `schema_version`, and the gate and runner keyed off it, so steps re-run | `contract_version`, written only by new builds, decides what runs (§1.1, §3.2, §5.4). `schema_version` becomes a mirror. `lowered` is detected and handled (§2.1, §2.6). Pack format `"2"` (§1.6). What can't be protected is stated plainly (§2.6), with open questions 12 and 13. The worked examples cover it (§3.3, Examples 1, 2, 4 and 5). |
| 2 | A read-only probe fails on a hot journal; a missing file; `Fresh` on import | One recovery open on 776/264/14 (§2.1.1), reproduced in §12.1. Missing → `Fresh` for the live file, `.noLedger` for an import (§2.1, §2.4). |
| 3 | The web checksum must be checked before staged migration | The order in §2.2. Web imports swap in the staged, migrated copy. |
| 4 | The overwrite verdict passes phone → desk → both edit → automatic copy | `instance_id`, renewed on import and restore; counts compared only on one timeline (§7.4 rule 6). Case D is worked, plus H. |
| 5 | Ambient writes can't be told apart by action name; `applyAutoPostDue` miscounted | An origin passed at the call site, defaulting to `.user`. `setExchangeRate` is marked per site. `applyAutoPostDue` is always ambient (§7.2). |
| 6 | No integer era in `db_metadata` | The class is dropped. Pre-double-entry files are detected by shape in both engines (§1.2, §2.1). |
| 7 | §8.2 misses `budgetProgress`, `selectTransfers`, `isSpend` | Added, with the full grep list and a fixture per site (§8.2). Open question 4 widened to budgets and transfers. |
| 8 | The paired proof needs byte-equal dumps with pinned numbers | Byte-equal dumps per era; REALs as host-side IEEE-754 bits, because `quote()` turned out version-dependent (§5.3, §12.7). |
| note | S5 wrote `min_reader_version` on files below `B` | S5 writes only `schema_version` (§3.1). |
| note | Move the stamp-once into step 3 | Done (§3.2.1, §11 item 2). |
| note | Restore `legacy_alter_table` to its prior value | The runner restores both pragmas to their prior values (§5.4). |
| note | `writeWithoutTransaction` on iOS | §5.4. |
| note | GRDB creates `grdb_migrations` even when nothing is due | The migrator isn't built when `contract_version` is set (§3.2.3). |
| note | Strip comments in `checkList` | §6.4. |
| note | Refuse unknown columns | `refuseUnknownColumns` for `entries` and `categories` (§6.2, step 0; §6.4). |
| note | Self-references | Stated in §6.2. |
| note | Exempt newer-file kept copies from the cap | §2.3, open question 11. |
| note | Time `B` on device | §6.7 item 3, open question 14. |
| note | The era corpus runs the whole new open path | §6.7 item 1. |
| note | The review-backlog skip | §3.2. |
| note | Update §11 | §11 reordered: step 3 gains the probe recovery, the checksum order, stamp-once, format-`"2"` reading and `lowered` handling. Step 4 gains the dump harness. Step 5 gains format-`"2"` writing, the tripwire and device timing. |
