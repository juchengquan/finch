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
| 2 | Old builds | §2.6 states plainly what can't be prevented: an old install opening its own ledger, and `"1"` packs that old builds make. Web visits are always detected (`schema_version < contract_version`). iOS visits are detected only under Option A of open question 13. On return, finch re-converges to the current schema, recomputes balances and audits, and runs pending steps only when the audit is clean. |
| 3 | Stamping | `MAX(current, new)` on all three fields, written only by a completed step or a fresh file. The frozen iOS list stamps `FROZEN_VERSION` once, from step 3. |
| 4 | Schema text | `contract/schema.sql` builds fresh files only. `contract/baseline.sql` is frozen and hash-pinned. The Swift and TypeScript copies are generated, with a hash check. |
| 5 | Migration format | SQL by default. Paired Swift + TS steps must produce **byte-equal** dumps on every era fixture: REALs as IEEE-754 bits, text as UTF-8 hex, integers read losslessly. The runner swallows no errors and restores pragmas to their prior values. |
| 6 | Baseline upgrade | One paired step `B`: add columns → rebuild `entries` → rebuild `categories` → create what's missing → FTS → `pending_kind` repair → shape check → count check → stamp. `foreign_keys` OFF before BEGIN, `legacy_alter_table` ON. It refuses unknown columns in the two rebuilt tables. |
| 7 | Overwrite warning | A never-reset count per timeline (`instance_id`, renewed on every import or restore), plus `lineage`: how much of every other timeline the file contains. No NULLs and no cap. A one-time `history_unknown` flag is set on files from before step 6, and a lowered return ends its timeline at a `2^53` sentinel. The verdict is OK when the pack holds at least as much of every timeline as the live file. Ambient writes are marked at the call site; only handlers that changed rows count. |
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
at or below `FROZEN_VERSION`, so **every checking build admits every existing
file**. That includes iOS files with interledger rows, which the web keeps
showing with the #872 locks.

Admitting a file isn't the same as opening it. One group of existing files
can't be opened today by any build: web ledgers that still have the per-ledger
`counterparties` table (§3.2, "The bug item 4 fixes"). The claim that every
checking build **opens** every existing file depends on that fix, which ships
in step 3 on both engines: iOS frozen-step edit 4 and the web's move of
`applySchema` after the frozen list.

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
write `"2"` when the database's floor is above `FROZEN_VERSION`, **and for every
database `probe` doesn't admit**: `needsNewerApp`, `PreDoubleEntry`,
`Malformed`, or unreadable after the recovery open. So:
- Before step 5, every pack of an admitted file stays `"1"`, and builds from
  before step 3 can still restore them.
- From step 5, every pack **written by a new build** carries a floor of at
  least `B` and is `"2"`. An old build refuses all of them: new exports,
  automatic backups, the iCloud folder copy, the web's backup folder, and new
  builds' kept-copy exports.

**Packs that still reach old builds as `"1"`**, which §2.6 counts among what
can't be prevented:
- **A kept copy packed by an old build:** `UnopenedCopies.pack` in a build
  from before step 3 always writes `"1"`.
- **An old build's own export of a file it has lowered** (§2.6): a `"1"` pack
  with the old `schema_version`. Another old build imports it without
  complaint. This is how a file a new build upgraded can spread between old
  builds.

A new build importing either kind reads the database's own columns, so the
floor still holds.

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
          freshVisit: c != NULL and s < c,                 // an older build wrote this file since (§2.6)
          lowered:    freshVisit or meta.lowered_pending == 1)   // …or a recovery from one isn't finished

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

It runs no migration and no finch SQL. It runs at most once per probe.

**It does change the file**, in the ways SQLite changes a file on any open and
close, and nothing else:
- it rolls back a hot journal;
- it recovers a WAL;
- **when it is the last connection to close, it checkpoints the `-wal` into
  the main file.** better-sqlite3 then deletes the `-wal` and `-shm`; bun
  truncates the `-wal` to 0 bytes (§12.9).

Each of these leaves only committed content. The step-3 tests assert that the
committed row set is the same before and after a recovery open.

**Busy.** Every probe, recovery and staging connection sets
`PRAGMA busy_timeout = 5000`, or GRDB's `Configuration.busyMode = .timeout(5)`.
The connection that holds the lock may be the iOS widget, share extension or
App Intents process, or another web request.
- `SQLITE_BUSY` after the timeout is **not** `Malformed`. The probe reports
  `Busy`.
- On launch, iOS shows its existing "Couldn't open the finch database" state and
  retries on the next foreground.
- An import is refused with *"finch is busy with this ledger. Try again in a
  moment."*, and nothing changes.

### 2.2 Where it runs: before anything else, everywhere

| path | today | the check goes |
|---|---|---|
| iOS launch, `FinchStore.bootstrap` (`FinchStore.swift:163-187`) | opens, runs `Migrations.runAll` | first. `.live` |
| iOS import, `FinchStore.stage` (`FinchStore+ImportExport.swift:59-79`), which serves file import, Backups restore, kept-copy restore and Force import | parse → extract → open+migrate | manifest pre-check after `Pack.parse`; `probe(.import)` after `Pack.extract`, before `runAll` |
| web open, `open()` (`server.ts:68-100`) | `applyPragmaBootstrap` → … → `applySchema` → `migrate` | first, before `applyPragmaBootstrap` (whose `journal_mode = WAL` writes the header). `.live`. From step 3, `applySchema` also moves after the frozen `migrate` (§3.2, round-9 fix) |
| web import, bare `.sqlite3` and `.finch`, and `/api/restore-backup` (all via `validateImportBytes`, `server.ts:323-376`) | `applySchema` → maybe `migrate` → version compare (:353) → checksum (:366-371) | **`probe(.import)` → admit → checksum → staged migration → audit → verdict → snapshot → swap**. The checksum is verified on the file as exported, before any migration. Step `B`'s new columns change `SELECT *`, so a checksum taken after migration rejects every healthy file from before `B` (**measured by the review**, §12.5). The live file is then swapped to the **staged, already migrated** copy, following §2.2.1. |
| web `importPackBytesLocked` (`server.ts:440`) | `parsePack` | manifest pre-check right after `parsePack` |

#### 2.2.1 The web's staged swap

Today the web validates a throwaway copy, deletes it (`server.ts:376`),
audits *another* copy written from the original bytes
(`assertImportAuditClean`, `server.ts:282-310`, with its own connection), and
then swaps in the **original bytes** (`:414`, `:501`). Under this design
the file swapped in must be the one that was migrated, audited and judged. So:

1. **One staged file.** The uploaded bytes are written to
   `<staging>/finch.sqlite3` and kept until the swap, or until a refusal
   deletes the staging folder. `validateImportBytes` and
   `assertImportAuditClean` take the staged path, not bytes, and open
   connections on it. Neither deletes it.
2. Probe, admit and checksum, then the contract runner, the audit and the
   verdict (§7.4), **all on that file**.
3. **Before the swap**:
   - run `PRAGMA wal_checkpoint(TRUNCATE)` on the last open connection;
   - **close every connection to the staged file**, including the probe, the
     audit and the runner;
   - assert that `<staged>-wal` is absent or 0 bytes, and that there is no
     `-journal`.

   **Measured** (§12.9): with a second connection still open, the rows live
   only in the `-wal`, and a copy of the main file alone has `no such table`.
4. **Copy everything onto the live volume first, then rename.**
   `os.tmpdir()` and `FINCH_DB_DIR` may be on different volumes, where
   `rename` fails (`EXDEV`). In this order:
   1. **Copy the staged attachments** to `${dir}/attachments.incoming`, in the
      live directory, before anything live is touched, and **fsync each copied
      receipt file** and the folder. A copy that fails here leaves the live
      ledger and its receipts as they were.
   2. **Copy the staged database** to `${full}.incoming` and fsync it.
   3. **Write the completion marker** `${dir}/finch.swap` (`{"started": ISO}`),
      fsync it and the directory.
   4. Set the live `-wal` and `-journal` aside as `${full}-wal.swap` and
      `${full}-journal.swap`, delete the live `-shm`, then
      `rename(${full}.incoming, ${full})`. This is atomic, because both names
      are on one volume. The sidecars are set aside, not deleted: a refused
      live file was never opened, so it was never checkpointed, and its
      newest rows may be only in its `-wal` (round-2 review of #894).
   5. Move the live `attachments` to `attachments.old`, then
      `rename(attachments.incoming, attachments)`. This is also on one volume,
      replacing today's cross-volume rename at `server.ts:510`.
   6. **fsync the live directory**, so both renames survive a power cut. Then
      delete the set-aside sidecars and `attachments.old`, **then** the
      marker, and fsync again. The
      marker goes last, so a crash during cleanup leaves it for `open()` to
      finish.

   **At the start of every swap**, before step 1, while holding the write lock
   and with no marker present, any leftover `${full}.incoming`,
   `attachments.incoming`, `attachments.old` and set-aside `*.swap` sidecars
   are removed. They can only be
   from a swap that crashed before writing its marker, which never touched
   anything live.

   **A crash between the renames** would leave the new ledger with the old
   receipts. So `open()` checks for `finch.swap` **before** `probe`, and settles
   it:
   - **`${full}.incoming` still exists:** the database rename never happened.
     *Roll back*: first put the set-aside `-wal.swap` and `-journal.swap` back
     beside the live file (first, because once `${full}.incoming` is gone a
     second crash would settle as a finish), then delete `${full}.incoming`
     and `attachments.incoming`. Put `attachments.old` back **only when there
     is no live `attachments`**. If both exist, the live one is the pre-swap
     folder, and `.old` is removed.
   - **`${full}.incoming` is gone:** the new database is live. *Finish*: if
     `attachments.incoming` exists, move a live `attachments` to
     `attachments.old` (unless `.old` already exists, in which case the live
     folder was already moved and none remains), then rename
     `attachments.incoming` into place. The set-aside sidecars belong to the
     old file and are deleted.

     As built (#894): if `attachments.incoming`, `.old` **and** a live
     `attachments` all exist, which no swap leaves, nothing is touched and the
     live file is refused (409, `error.ledgerRefused.interruptedImport`). It
     stays exportable, and an import or restore replaces it after keeping a
     `.kept.` copy that holds the receipts of all three folders.

   Either way it then deletes the set-aside sidecars, `attachments.old`, then
   the marker, and fsyncs.

   **Every crash point**, with what `open()` does:

   | crashed after | state | outcome |
   |---|---|---|
   | items 1–2, before the marker | `.incoming` files, no marker | ignored by `open()`; removed by the next swap's start |
   | 3, marker written | marker, DB `.incoming`, `attachments.incoming` | roll back: both `.incoming` removed; live untouched |
   | 4, sidecars set aside | the same, live `-wal`/`-journal` renamed to `*.swap`, `-shm` gone | roll back, putting the `*.swap` sidecars back. Deleting them would **not** be safe: `closeLiveDb` checkpoints an open ledger, but a refused one was never opened, so its rows can be only in its `-wal` (round-2 review of #894) |
   | 4, DB renamed | marker, no DB `.incoming`, live `attachments`, `attachments.incoming` | finish: live receipts to `.old`, incoming in, cleanup |
   | 5, live receipts moved to `.old` | no live `attachments` | finish: incoming renamed in, cleanup |
   | 5, incoming renamed in | `.old` present | finish: cleanup only |
   | 6, `.old` deleted | marker only | finish: delete the marker |

   Each outcome is safe to repeat after a second crash.

   iOS's `atomicSwap` (`FinchStore+ImportExport.swift:139-190`) has the same gap
   today, between its database move and its attachments move. That is out of
   scope here, and should be its own issue.
5. **One connection per process, really.** Under Next dev, a module reload
   creates a second copy of `server.ts` with its own `_db`, `_swap` and
   `_writeChain`. Two copies mean two live connections, and §2.2.1 item 3's "close
   every connection" can't be true. These three move onto `globalThis` under
   `Symbol.for('finch.db.*')` keys, as `SHUTDOWN_FLAG` already does
   (`server.ts:208-212`).

#### 2.2.2 Sidecars include `-journal`

Every list of SQLite sidecars gains `-journal` beside `-wal` and `-shm`:
- iOS: `atomicSwap` (`FinchStore+ImportExport.swift:158`),
  `UnopenedCopies.sidecars` (`:293`) and `Pack.dbSidecarSuffixes`
  (`Pack.swift:25`);
- web: `removeSidecars` (`server.ts:34-37`).

A stale `-journal` left beside a swapped-in file **may** be taken for a hot
journal of the new file, and nothing ties a rollback journal to the database it
came from. What SQLite then does depends on the journal's header and on the new
file's size. It can range from ignoring the journal to writing the old file's
pages into the new one. The swap removes it rather than relying on any of
that. Kept copies copy a `-journal` like the other sidecars, so
the copy can still be recovered. Wire format §4.1's sidecar list gains it too.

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
  keeps its last snapshot, marked stale), and Spotlight. The one exception is
  a ledger held after a lowered return, which has already had the recovery's
  re-converge and re-derive written to it (§2.6.2, step 5).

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
- **That snapshot, and the copy "Upgrade anyway" keeps (§2.6.2), are exempt
  from `pruneBackups`** (`server.ts:647-652`), which today deletes every
  backup past the retention count, newest first, whatever it is. They are
  written as `finch-<stamp>.kept.finch.bak`. `listBackups` still lists them,
  labelled, so they can be restored or deleted by hand. **Both
  `pruneBackups` and the backup throttle** (`server.ts:695-699`, which compares
  the newest backup's age with the frequency) **ignore any name containing
  `.kept.`**. So a kept copy never uses up a retention slot, and never delays
  the next scheduled backup by looking like a fresh one. Open question 11 covers
  both engines.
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
- **Every import and restore, into an old build, of a backup a new build
  wrote.** Those packs are `"2"` (§1.6), and a newer bare `.sqlite3` is refused
  by old web's own check. This covers new exports, the iCloud folder, Backups
  lists, the web's backup folder, and new builds' kept-copy exports. **It does
  not cover** a kept copy packed by an old build, or an old build's export of a
  file it lowered. Both are `"1"` (§1.6).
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
- **Old web:** `applySchema` (its old DDL `IF NOT EXISTS`), then `migrate()`,
  which re-stamps `schema_version` to `2026-10-19`, then normal use. **Every
  visit by an old web build is detectable.**
- **Old iOS:** GRDB runs every frozen identifier missing from
  `grdb_migrations`, and creates that table if it is absent (§12.8). What that
  means depends on the bookkeeping new iOS leaves behind, which is the owner's
  choice in §2.6.1.

It shows the ledger with old code and lets you edit it. Its edits are not
counted (§7), and they follow old rules. Shape-only changes like `B` stay
compatible with old writers. A later step that adds a rule old writers can break
must also add an audit check for it (§5.3).

An old build's own DDL (`applySchema` on the web; a re-run
`baseline-2026-06-14` on iOS) can **bring back** objects a later step renamed or
dropped. **Measured** (§12.10): with `tr_post_balance` renamed to
`tr_post_balance_v2` by a later step, an old build's DDL recreates
`tr_post_balance` beside it, and a −10 posting moves the balance by −20. While
the old build runs, it shows such balances wrong. When the ledger comes back,
the lowered recovery below (steps 1–3) removes the resurrected objects and
recomputes the balances.

If, inside that old build, you restore an old backup, it replaces the ledger.
Builds from before #870 keep no copy. **Data entered after that backup is then
gone, and nothing in the file can prevent it.** The protection is procedural:
don't install a build older than the newest one that has opened the ledger. The
step-3 issue adds a line saying this to `ios/CLAUDE.md`'s TestFlight notes and
to `frontend/README.md` (open question 15).

#### 2.6.1 iOS bookkeeping for old builds: two options (owner decision, open question 13)

**Shared by both options:**
- Whenever new iOS opens a file with `contract_version` set, it makes sure
  `grdb_migrations` exists (`CREATE TABLE IF NOT EXISTS grdb_migrations
  (identifier TEXT NOT NULL PRIMARY KEY)`, GRDB's own DDL,
  `DatabaseMigrator.swift:615`).
- It fills that table with the frozen identifiers (`INSERT OR IGNORE`).
- Without this, an old iOS build on a **web-made or freshly created** file
  would run **all 17** frozen steps: old DDL, data repairs and re-stamps. That
  is the case round 1's Example 5 missed.
- GRDB tolerates identifiers it doesn't know (it reads "all ids, even unknown
  ones", `DatabaseMigrator.swift:627`). So a table filled by a newer build
  doesn't trouble an older one, as long as the older build doesn't set
  `eraseDatabaseOnSchemaChange`. FinchStore never sets it.
- New iOS never runs the frozen list on such a file (§3.2.3), so what the table
  holds doesn't matter to new iOS.

**Option A: a tripwire, so that visits can be seen.**
- New iOS fills **every frozen id except `baseline-2026-06-14`**. Every iOS
  build ever shipped registers that id first.
- An old iOS build therefore re-runs exactly one step. Its old DDL runs
  `IF NOT EXISTS` (resurrection, handled on return), then `ensureMetadataRow`
  lowers `schema_version`, and `probe` sees the visit.
- **Safeguard 1:** new iOS **skips the tripwire, filling the baseline id too,
  when `PRAGMA foreign_key_check` isn't empty.** GRDB's deferred check counts
  every violation (`Migration.swift:98`), so on such a file the old build's
  re-run would always fail.
- **Safeguard 2:** each contract step declares `old_ddl_safe: true|false`. A
  test applies the `Schema.ddl` of **every iOS build that can still be
  installed**, inside a rolled-back transaction, to a file at that step's
  shape, and must pass for `true`. From the first step that is `false`, new iOS
  **disarms the tripwire for good**, filling the baseline id.
  - **The list of installable builds is owner-kept:**
    `contract/installable-ios-builds.json`, one entry per build (commit,
    version, how installable: TestFlight until a date, or "dev checkout").
    The owner adds a build when it ships and removes it when it can no longer
    be installed.
  - **Without that list the safeguard disarms at `B` itself.** Testing *every*
    `Schema.ddl` in history fails on `B`'s shape: the round-3 review measured
    two DDLs from before 2026-07-20 failing on it, so Option A would never
    arm.
- **The cost.** If the re-run fails anyway, the old build shows its failed-
  upgrade message:
  - Builds with #869 (merged 2026-12-14) say *"finch couldn't upgrade your data
    (…). Don't delete the app, because that erases your data. Restore a backup
    … or update finch."*
  - **Every build before 2026-12-14 says *"Database migration failed: …. Restore
    a backup or reinstall."*** (the text #869 replaced). **Reinstalling deletes
    the app's data folder, which is where the ledger is. Following that advice
    erases the ledger.**

  The safeguards remove the two known ways the re-run fails. An unknown way
  would still show that text.

**Option B: no tripwire; visits by old iOS builds can't be seen.**
- New iOS fills **every frozen id**, so an old iOS build runs nothing. No DDL is
  re-run, so nothing is resurrected, no failure can be forced, and no "reinstall"
  message appears.
- **The cost:**
  - The visit leaves no trace, so `probe` never reports `lowered` for it.
  - Edits the old iOS build made are not counted, so a later import can say
    "OK" and overwrite them (§7.4).
  - The audit is not re-run on return.
- Old *web* visits stay detectable either way.

**Building either:** the code is the same apart from one line, the set inserted
(all ids, or all but the baseline id), plus Option A's two safeguards. Both use
the same lowered recovery below.

#### 2.6.2 What the new build does when the ledger comes back (`lowered`)

`probe` reports `lowered`: either a **fresh visit** (`schema_version <
contract_version`, an old build has lowered the mirror since a new build last
handled the file), or an **unfinished recovery** (`lowered_pending = 1`, a
column of `db_metadata` added by step `B`, §6.2 step 1). The ledger is admitted
on its floor as usual. Then, in this order:

0. **Acknowledge a fresh visit, once.** Only when `freshVisit` is true, and
   only when this build knows the shape (`contract_version ≤ SCHEMA_VERSION`;
   otherwise see "the skip case" below), in one transaction:
   - **end the timeline** (§7.1): the current `instance_id` goes into
     `lineage` at the sentinel `2^53`, and a new `instance_id` starts at
     `change_count = 0`, because the old build's edits weren't counted.
     **Only once step 6's columns exist** (`instance_id`, `lineage`). Between
     `B` and step 6, step 0 only restores the mirror and sets the flag, and the
     step that adds those columns starts every file with `history_unknown =
     1` anyway (§7.1), which covers a visit that happened before it;
   - **restore the mirror**: `schema_version = contract_version`;
   - set **`lowered_pending = 1`**.

   After this, `freshVisit` is false, so no later launch ends the timeline
   again for the same visit. A *new* visit by an old build lowers the mirror
   again, which makes `freshVisit` true again, and that visit gets its own
   ending. This is why the marker is a flag beside a restored mirror rather
   than a column holding the `schema_version` seen: every old build writes the
   same `2026-10-19T00:00:00Z`, so a second visit would look like the first.

   A later import is OK only if the pack holds the ended timeline at the
   sentinel, which means it was made from this file after the visit.
   Otherwise it warns, without a count. Nothing unknown spreads to other files
   (§7.1).

1. **Re-converge to the shape at the file's own `contract_version`**, inside
   one runner-style transaction (FK off before BEGIN, prior pragmas restored).
   Objects named `sqlite_%` (`sqlite_sequence`, `sqlite_stat*`, automatic
   indexes, whose `sql` is NULL) and the `entries_fts_*` shadow tables are
   **never touched or reported**.

   **Why the file's own version, not this build's.** Steps above
   `contract_version` haven't run yet; they run in step 5. Comparing against
   this build's `schema.sql` would demand their columns and indexes now. The
   round-5 review found that round 3–4's wording did exactly that: an index on
   a column a waiting step adds fails with `no such column`, the missing column
   counts as a remaining difference, and the open aborts every time an upgrade
   is waiting. Example 4 hit this.

   **`shapeAt(v)`** is the schema a file has after the contract steps up to and
   including `v`: `baseline.sql`, then every step with `version ≤ v`. Each
   engine builds it from code it already ships:
   - open an **in-memory** database, with the same pragmas the runner uses;
   - apply `BaselineSchema.ddl` (generated, §4.2);
   - run the contract runner over `ContractSteps.all` up to `v`, with the
     fixed harness `now` and `instanceId` (§5.3). The steps run on empty
     tables, so this takes milliseconds;
   - read `sqlite_master` for the objects and their SQL, and compute
     `fingerprint` (§6.5).

   The result is cached per version for the life of the process. The
   generator emits **`CONTRACT_SHAPE_SHA256[v]` for every step version**: the
   sha256 of the canonical fingerprint, serialised as in the §5.3 dump. Each
   engine has a test that builds `shapeAt(v)` itself for every `v` and compares
   it with that constant. This proves the two engines agree on every
   intermediate shape, not only on the newest one, which §4.2's fresh-equals-
   upgraded check already covers.

   **The skip case: `contract_version` is above this build's
   `SCHEMA_VERSION`.** A newer build left a floor this build meets (as in
   Example 1b), so this build can't construct the shape. It **writes nothing
   and holds the ledger** as in §2.3: not shown, exportable as-is,
   replaceable after a copy is kept, with the message for a too-new ledger
   (*"…Update finch to open it."*). It runs no step of this recovery: no
   acknowledgement, no re-converge, no re-derive, no audit write, no timeline
   ending. A brought-back trigger stays in the file but can't fire, because
   nothing writes the file. Every launch finds the same state and holds again
   without writing. The first build that knows the shape does the whole
   recovery, step 0 included, exactly once. This replaces round 5's version,
   which re-derived and re-ended the timeline on every launch.

   Then, against `shapeAt(contract_version)`:
   - Compute `shapeCheck` against `fingerprint(shapeAt(contract_version))`.
   - **Drop every trigger and index that isn't in that shape and isn't a
     known extra** (§6.5's list, which includes every index and trigger on a
     known-extra table). Without that exception the recovery would remove the
     legacy `transactions` family's indexes from a file that was never
     visited, and §5.1.1's no-op check would fail on the corpus's own legacy
     era file (round 7).
   - **Drop and recreate every trigger and index whose name is in that shape
     but whose normalised SQL differs** (§6.5's normalisation). An old
     build's `CREATE … IF NOT EXISTS` never replaces an object with the same
     name, so a mismatch means something else wrote it. Recreating it can lose
     no data, and is safer than aborting the open.
   - **Never drop a table.** A table that isn't in that shape and isn't a
     known extra (§6.5) counts as *brought back*. If it is **non-empty**,
     it is reported as an audit problem: `brought-back-table`, with the name and
     row count. It is data an old build wrote that this build will never read.
     An empty one is listed in the recovery result only.
   - Create every object of that shape that is missing, from its SQL in
     `shapeAt(contract_version)`.
   - Any remaining difference, which can only be in a table (an unknown column
     in a rebuilt table, a changed column type), aborts the open, as a failed
     step does (§5.4). A column that a *waiting* step adds is not a difference,
     because the comparison is with the file's own version.

   *This is not a contradiction of §6.5's "nothing is dropped".* That rule is
   about step `B`, which converges a file nobody has damaged and must keep
   everything. This recovery may remove only what can't hold data (triggers and
   indexes), and only what the file's own shape doesn't define. That is how a
   resurrected `tr_post_balance` is removed (§12.10).
2. **Re-derive what old code may have left wrong.** These are the same
   statements both engines already run, with no new data rules:
   - cached balances:

     ```sql
     UPDATE accounts SET current_balance = ROUND(COALESCE((
       SELECT SUM(p.amount) FROM postings p JOIN entries e ON e.id = p.entry_id
        WHERE p.account_id = accounts.id AND e.status = 'confirmed'), 0), 2);
     ```

     This is the audit's own derived value (`entries.ts:965`);
   - **the full-text index**, rebuilt as step `B` does (§6.2, step 5);
   - **the `pending_kind` repair**, step `B`'s step 6, with `:today` from `now`.

   Old code can write `entries` while a renamed or missing trigger isn't firing,
   which leaves `entries_fts` and `pending_kind` stale. Both engines run these,
   and the dump tests (§5.3) prove them equal, so this is not a one-engine
   repair.

   These statements run **before** the waiting steps, so they must be valid at
   every shape from `B` on. Today they use only columns that exist at `B`. A
   later step that renames or removes one of them must also give the
   re-derive a version-gated form, under the same paired-step fixture rules.
3. **Run the full audit**, before first paint.
4. **Compare with the last recorded audit.**
   - Audits are recorded in **`db_metadata.last_audit`**, a JSON column added
     by step `B` (§6.2, step 1):
     `{"at": ISO, "contract_version": …, "keys": [sorted problem keys]}`,
     written as canonical JSON (keys sorted, no whitespace).
   - A problem key is `code + ":" + (entryId ?? detail)`. `keys` is built
     from the **full** problem list, never from a truncated one: the web's
     `getCachedAudit` keeps only the first 50 for display
     (`AUDIT_MAX_PROBLEMS`, `server.ts:172, 183`), so it records from
     `auditLedger`'s whole result before truncating.
   - **New problems** are those whose key isn't in `last_audit.keys`. A file
     with no `last_audit` treats every problem as old: it predates the record,
     so nothing can be shown to be new.
   - **When it is written.** Every full audit a new build runs writes it
     **except an audit that holds the ledger** (step 5). The writers are:
     - the background launch audit (`runAuditInBackground`,
       `FinchStore.swift:244-253`) and the web's `getCachedAudit`
       (`server.ts:176`), but never while the ledger is held;
     - this recovery, **only when it doesn't hold**;
     - the staged audit of every import, written on the staged copy before the
       swap, Force import included. A force-imported file's known problems are
       therefore on record;
     - "Upgrade anyway" (step 5).

     A holding launch that recorded its own new problems would make them old
     by the next launch, which would then upgrade without asking. That was
     round 4's finding 1.
   - Writing `last_audit` is never counted as a change (§7.2).
5. **Pending steps** (`step.version > contract_version`):
   - **With no new problems, they run**, and then the mirror is restored
     (`schema_version = contract_version`).
   - **With no steps pending** (the usual case, such as returning to the same
     build), the ledger opens normally, with any problems listed.
   - **With new problems and steps pending**, the ledger is **held** as in §2.3
     (protected, exportable, replaceable, not shown), with the new problems
     listed. The held screen also offers **"Upgrade anyway"**:
     - it **first keeps a copy** of the file (an `UnopenedCopies` kept copy on
       iOS, exempt from the cap like a newer-file copy, §2.3; an as-is backup
       on the web);
     - it records the current audit as `last_audit`, so those problems are no
       longer new;
     - then it runs the pending steps.

     If a step then fails, the file stays at its last completed step, and the
     usual "couldn't upgrade" path applies (§5.4), with the copy kept. Old
     problems alone never hold a ledger. A ledger force-imported with known
     problems is not stranded.

     **A held ledger stays held on every launch** until the user chooses
     "Upgrade anyway", or replaces it, or an update fixes the cause. Each
     launch sees `lowered_pending = 1`, re-runs steps 1–4 (never step 0) and
     finds the same new problems, because nothing recorded them.

     **The one exception to §2.3's "never written".** A held ledger has
     already had step 0 written to it once, and steps 1–2 (the re-converge and
     re-derive) on each launch. Those writes only end the timeline, restore
     the mirror, remove objects the file's own shape doesn't define and
     recompute derived values, and they run before the hold is decided.
     Nothing else writes a held ledger: no `last_audit`, no user write, no
     ambient write, no step. A ledger held in **the skip case** isn't written
     at all.
   - **`lowered_pending` returns to 0** when the recovery finishes without a
     hold: after the waiting steps run, when none are waiting, or after
     "Upgrade anyway". It is set back to 0 in the same transaction as the last
     write of the recovery.
6. *(Ending the timeline moved to step 0 in round 6, so it runs once per
   visit.)*
7. **The user is told** once, when `lowered_pending` returns to 0 after a
   fresh visit (Q12 cases a–b); a held ledger shows the held screen instead
   (Q12 case c, and case d for the skip case). What it says is a product
   decision: open question 12.

#### 2.6.3 A lowered file arriving as an import

A pack made by an old build from a file it lowered (§1.6) is admitted by a new
build like any other. Its staged copy can carry what the old build brought
back. Without recovery, a brought-back trigger would reach the live ledger
through the import. So on **both engines, an import whose staged copy probes as
`lowered`** runs, on the staged copy, in this order:
1. **re-converge and re-derive**: §2.6.2 steps 1–2, against
   `shapeAt(contract_version)` of the *pack*. This is the case round 5 found
   aborting: an old build's export of a file at `B`, imported into a build at
   `B+n` with steps still to run;
2. **the waiting steps**, as on any import (§5.4);
3. **one audit**, which both **gates the import** (§7.5) and is **written as
   the staged copy's `last_audit`** (§2.6.2, step 4). A brought-back table or
   any problem left is shown exactly as any audit failure is, with Force import
   on iOS.

The staged copy then gets `schema_version = contract_version` and
`lowered_pending = 0`, in the same write that renews its `instance_id`
(§7.1). It goes live fully recovered.

**The skip case on import:** if the pack's `contract_version` is above this
build's `SCHEMA_VERSION`, this build can't recover it, so **the import is
refused** before any step, like a too-new pack (§2.4): *"This backup was saved
by a newer version of finch. Update finch to import it."* (the existing step-3
copy). Nothing changes, and the staged copy is deleted.
- **No hold and no notice.** The user is choosing to replace the ledger, and
  the audit gate already asks. The import's audit doesn't compare with an old
  `last_audit`: the gate shows every problem, old or new.
- **No timeline ending.** The import gives the staged copy a new
  `instance_id` anyway (§7.1). The pack's own `vec` goes into `lineage` as it
  is. The old build's edits on that pack were uncounted, but they are *in* the
  pack, and nothing of the live file is hidden by them, so the verdict stays
  right.
- On iOS, `FinchStore.stage` → `runAll` uses this **import variant**, never
  the live one (`runAll(on:purpose: .import)`). The live variant's hold and
  notice would mean nothing on a staged file.

Steps 1–4 are shared code, with fixtures in the era corpus:
- a lowered file carrying a resurrected trigger and stale FTS;
- one with a non-empty brought-back table;
- one with a pending step plus a new problem;
- one with a pending step plus only old problems, which must still be held on a
  second launch if its problems are new (round 4);
- a lowered file imported as a pack, on both engines.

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
   `B`, `runAll` instead fills `grdb_migrations` per the option the owner
   chooses (§2.6.1), runs the lowered recovery if `probe` reported it
   (§2.6.2), then runs the contract runner (§5.4).
4. **From step 3, `2026-07-23-counterparties-global` sets
   `legacy_alter_table = ON` around its rename**
   (`Migrations.swift:63-86`), as `widenEntryKind` already does around its
   own rename (`Migrations.swift:437, 454`). Unlike `widenEntryKind`, which
   forces it OFF afterwards, it reads the prior value first and restores it
   (§5.4's rule).
   This fixes an existing bug (round 9, below).
   - The GRDB identifier doesn't change. Files that already passed the step
     are recorded as applied and never run it again, so this edit can't
     touch them.
   - It ships in step 3 together with the web fix, so both engines open these
     files from the same release.

   Items 1–4 are the **only** edits the frozen iOS bodies ever get.

**The bug item 4 fixes (round 9).** A web ledger that still has the per-ledger
`counterparties` table (created before 2026-07-20, and not opened by a web
build between 07-23 and 08-12) can't be opened today, on either engine:
- **iOS** (importing it, as a web-made file it has no `grdb_migrations`):
  1. `baseline-2026-06-14` runs `Schema.apply`, today's DDL, which creates the
     two `pending_kind` triggers on `entries`. The column they name doesn't
     exist yet; it arrives with `2026-08-12-pending-kind`, later in the list.
  2. `2026-07-23-counterparties-global` then renames `counterparties_new`
     with `legacy_alter_table` OFF.
  3. The rename re-parses every trigger, and fails with `error in trigger
     tr_entry_pending_kind_insert: no such column: NEW.pending_kind`.
- **Web:** the same sequence, with `applySchema` (`server.ts:86`) in the first
  role and the frozen `2026-07-23` entry (`schema.ts:728-749`, rename at `:744`,
  under the `legacy_alter_table = OFF` pinned by `driver.ts:123`) in the
  second. It fails on every launch.

**Web:** from step 3, on an existing file, `open()` runs
probe → admit → **frozen `MIGRATIONS`** → **`applySchema`** → stamp-once, and
`validateImportBytes` does the same on the staged copy.
- **`applySchema` moves after the frozen list instead of before it.** The
  frozen entries then run against the file's own shape, as they did when they
  were written, so no trigger names a column that doesn't exist yet when the
  2026-07-23 rename re-parses. This is the web half of the round-9 fix.
- **Why it moves rather than being removed in step 3.** Until step `B` exists,
  `applySchema` is the only thing that creates objects added to the schema
  without a migration (the "baseline shipped several shape changes without a
  version bump" note at `schema.ts:809-812`). Run after the frozen list,
  every column those objects name exists. Step 5 then removes it on existing
  files, and `B`'s convergence (§6.2, step 4) takes over.
- **Fresh files are unchanged:** `isFresh` (`server.ts:71`) → `exec(SCHEMA)` →
  seed → S2 (§4.4). A fresh file never runs the frozen list.

`migrate()` runs the frozen `MIGRATIONS` only when `contract_version` is NULL.
It then stamps `MAX(…, FROZEN_VERSION)` once (from step 3), then runs the
contract runner.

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
| iOS bookkeeping (§2.6.1) | | `grdb_migrations` is created and filled: every frozen id (Option B), or all but the baseline id (Option A) |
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

On this same open, the bookkeeping of §2.6.1 fills `grdb_migrations` after step 5 (the table exists from step 2), so an old iOS build no longer re-runs all 17 steps on this file.

**Example 4, the blocker: the web is rolled back over its own live file.** The
live file is at B / B / B, and the owner starts a web build from before step 3
on the same data folder.
1. Old `open()`: `applySchema` is a no-op. `migrate` reads `cur = B` and skips
   everything ≤ B, then `ensureMetadataRow` writes **`2026-10-19` / B / B**.
   The owner sees the ledger normally and edits it.
2. The owner redeploys the new web. `probe`: floor B ≤ B+n → admit;
   `freshVisit` = (2026-10-19 < B) = **true**, so `lowered`.
3. Step 0, in one transaction: the timeline is ended (its `instance_id` goes
   into `lineage` at `2^53`, and a new one starts at 0), the mirror is restored
   to B, and `lowered_pending = 1`.
4. The lowered recovery (§2.6.2) runs:
   - re-convergence against `shapeAt(B)` drops anything the old web's
     `applySchema` resurrected;
   - balances, FTS and `pending_kind` are re-derived;
   - the audit runs.
5. If the audit finds no new problems (§2.6.2, step 4), the runner runs the
   steps above `contract_version` B, which are only the genuinely new ones.
   **Step `B` is not re-run.** Keyed off `schema_version`, as in round 1, it
   would have been: that was the blocker. `lowered_pending` returns to 0, and
   the notice is shown (open question 12).
6. If there are new problems and steps are waiting, the ledger is held
   (§2.6.2, step 5). Each later launch sees `lowered_pending = 1` and
   `freshVisit` false, so it repeats steps 4–5 but **never** step 3: the
   timeline is ended exactly once for this visit.

**Example 4b, the skip case.** The live web file is at B+2 / B+2 / B+1. A
build at B+2 wrote it, declaring `min_reader = B+1` as in Example 1b. A
pre-step-3 web build is started on it and lowers it to `2026-10-19` / B+2 /
B+1. Then a web build at **B+1** is deployed.
1. `probe`: floor B+1 ≤ B+1 → admit; `freshVisit` is true, but
   `contract_version` B+2 is above this build's B+1, so this build can't
   construct `shapeAt(B+2)`.
2. It writes nothing and holds the ledger with the too-new message (Q12 case
   d). Every launch does the same, and writes nothing.
3. The owner deploys B+2. It does steps 0–5 once, from the untouched file.

**Walked again with a waiting step (round 5).** Suppose the redeployed web is
at `B+1`, and step `B+1` adds `entries.foo` and `idx_entry_foo ON entries(foo)`.
- **Round 3–4's rule** re-converged against this build's `schema.sql`. It
  tried to create `idx_entry_foo` while `foo` didn't exist yet: `no such
  column: foo`. The column counted as a remaining difference, and the open
  aborted, at every launch, until the user restored a backup.
- **Now:**
  1. `probe`: B / B, floor B ≤ B+1 → admit; `lowered`.
  2. Re-converge against `shapeAt(B)`, the baseline shape, which `entries`
     already matches. `foo` isn't expected yet. Anything the old web's
     `applySchema` brought back that isn't in `shapeAt(B)` is dropped (for
     triggers and indexes) or reported (for non-empty tables).
  3. Re-derive balances, FTS and `pending_kind`.
  4. Audit and compare with `last_audit`. With no new problems, step `B+1`
     runs: `foo` and `idx_entry_foo` are created, and the stamps become
     B+1 / B+1 / B+1.
  5. End the timeline, and show the notice.

**Example 5: an older build installed over a newer one on the iPhone.** The
live file is B+1 / B+1 / B+1. It may be an iOS-made file, a web-made file the
iPhone imported, or a fresh one. In every case new iOS has created and filled
`grdb_migrations` (§2.6.1); before round 2, a web-made or fresh file had no
table, and an old build would have re-run all 17 frozen steps.

*Option A (tripwire), foreign_key_check empty, step B+1 `old_ddl_safe`:*
1. The pre-step-3 build launches. GRDB finds only `baseline-2026-06-14`
   missing and re-runs it.
   - Its old DDL `IF NOT EXISTS` brings back anything B+1 renamed (§12.10).
   - Then `ensureMetadataRow` writes **`2026-10-19` / B+1 / B+1**.
2. The app works normally. Edits are not counted, and while it runs, a
   resurrected trigger can show wrong balances.
3. The user reinstalls the new build. `probe` reports `lowered`, and the
   lowered recovery runs (§2.6.2): re-converge against `shapeAt(B+1)`, which
   drops resurrected triggers, then balances recomputed, audit, then any
   waiting steps. The timeline is ended at the `2^53` sentinel, and the user
   gets the notice.
4. *If the re-run had failed* (a cause the safeguards didn't foresee), a build
   from before 2026-12-14 would have said **"Restore a backup or reinstall"**,
   and reinstalling erases the ledger (open question 13).

*Option B (no tripwire):*
1. The old build finds every id present and runs nothing. The stamps stay
   B+1 / B+1 / B+1.
2. The app works normally. Edits are not counted.
3. The user reinstalls the new build. `probe` sees nothing (`lowered` is false),
   so nothing is re-checked, and a later import's verdict can't see the old
   build's edits.

*Both options:* if, in step 1, the user restored an old backup, that build
replaced the file. A pre-#870 build keeps no copy, and the edits since that
backup are gone (§2.6).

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

`contract/tools/generate.ts` runs with bun from the repo root. To emit the
schema text and step list it needs only `node:fs` and `node:crypto`. To emit
`CONTRACT_SHAPE_SHA256` (check 5) it also imports `bun:sqlite`, the web's
contract runner (`frontend/lib/db/core/contract-runner.ts`) and the TypeScript
paired steps (`frontend/lib/db/contract-steps/`).

**The generator builds the step list from `contract/steps/` directly**
(`step.json`, `up.sql`, and the paired step's TypeScript module by its key) and
passes that list to the runner. It never imports `contract.generated.ts`, the
file it is writing, so a stale or half-written output can't feed its own
regeneration.

It writes two files:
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
5. **Every intermediate shape.** The generator emits
   `CONTRACT_SHAPE_SHA256[v]` for every step version `v`. It computes them by
   building `shapeAt(v)` (§2.6.2) through the web's runner in an in-memory
   database under bun, using the step list it built from `contract/steps/`.
   Each engine's test builds `shapeAt(v)` with its own code and compares.
   `--check` fails when a step changes and the constants aren't regenerated.
   This check covers empty builds only; real files are covered by §5.1.1.

**After split day,** `contract/` can't regenerate on its own. Check 5 imports
the web's runner and paired steps from `frontend/`, which `finch-ios`'s copy of
`contract/` won't have. So:
- the generator runs only in `finch`;
- the sync script carries the generated `Schema+Generated.swift` to
  `finch-ios` along with `contract/`;
- `finch-ios` runs only the hash tests (checks 2 and 5's comparison), never
  the generator. Its CI fails on a manifest mismatch, as the decision doc
  already says.

The split-day plan should record this.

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

- **Web:** `isFresh` (`server.ts:71`) → `exec(SCHEMA)` → seed → S2. On an
  existing file, `applySchema` (`server.ts:86, 339`) **moves to after the frozen
  list in step 3** (§3.2, the round-9 fix), and **from step 5 no longer runs at
  all**. Step `B`'s convergence (§6.2, step 4) takes over the one job it did.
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

### 5.1.1 The rule every step follows: its resulting shape depends only on its version

**After step `v` runs, a file's shape is `shapeAt(v)`, whatever its data and
whatever shape it started from** (within the extras §6.5 allows). This holds
for SQL and paired steps alike. A step may branch on data or on the starting
shape, as `B` does, but every branch must end at the same shape.

This is what lets the lowered recovery (§2.6.2, step 1) trust `shapeAt(v)`,
built in memory on empty tables, as the shape of a real file at `v`.
`CONTRACT_SHAPE_SHA256` (§4.2, check 5) can't prove it: that check only shows
the two engines agree on the *empty* build. A paired step that took one branch
on empty tables and another on real ones would pass it.

**Enforced by the era corpus, after every step** (§6.7). For every era file
and on both engines:
- each engine's frozen list brings the era to its **raw post-frozen state**
  `R`, which is the first point where every column the re-derive uses exists.
  `pending_kind` only arrives at `2026-08-12T01`, and the round-8 review
  measured the re-derive failing on 6 of the 9 web eras before then;
- **`B` and every later step run on `R` as it is**, damage included, with
  their byte-equal dumps (§5.3), shape check and count check (§6.6). So `B`'s
  own repairs (FTS, `pending_kind`, triggers) are what get tested on the
  damaged inputs, not a re-derive that ran first;
- a **re-derived copy** `D` = `R` plus §2.6.2 step 2 is taken once, at the same
  point, and the steps also run on `D`. `D` is used **only for check 3**. Any
  cached drift the era carries (the `balance-drift` audit fixture, real
  backups) is gone from `D`, and check 3 needs a file with nothing left to
  recover.

After **each** step `v` (not only after the last):
1. on `R`: `fingerprint(file)` must equal `fingerprint(shapeAt(v))`, with §6.5's
   known extras and extra columns allowed. This is the §6.5 check, applied at
   every step instead of only after `B`. Equivalently, §2.6.2's re-converge
   against `shapeAt(v)` must be a no-op on the file. The two statements are
   equivalent because both use the same known-extras list;
2. on a copy of `R`, **the re-derive statements** (§2.6.2, step 2:
   balances, FTS, `pending_kind`) must run without error. Their dump must be
   byte-equal across the engines (§5.3). This covers the live recovery
   (§2.6.2), which re-derives before the waiting steps at the file's own
   version, and the import recovery (§2.6.3), at every version a lowered pack
   can carry.

   **Where the results are kept.** The full per-era, per-version dumps aren't
   committed; they would be eras × steps × two post-frozen states files.
   Instead `contract/fixtures/eras/manifest.json` records, for each
   `(era, post-frozen engine, version)`, the sha256 of the dump after the step
   and the sha256 after the re-derive. The web harness writes it. Both engines
   recompute and compare against it, and a mismatch prints the first
   differing dump line, regenerated locally. Only each era's final
   `.after.dump` (§5.3) is committed in full;
3. on a copy of `D`, §2.6.2 steps 1–2 together must leave the dump unchanged.
   A file that hasn't been visited, and has nothing left to re-derive, has
   nothing to recover. A step that introduces drift a re-derive would correct
   fails here.

A step that fails any of these at any era doesn't merge.

### 5.2 Plain SQL steps

`up.sql` is executed as one multi-statement string. It may contain no `PRAGMA`,
and nothing that depends on the clock or chance (`date('now')`, `random()`). A
step that needs "today" is paired and takes `now`. The version gate makes it run
exactly once per file, and no error is swallowed.

### 5.3 Paired steps, and the proof that the two are equal

There are two implementations under one version:
- `frontend/lib/db/contract-steps/<version>.ts`:
  `(exec, { now, instanceId }) => Promise<void>`
- `ios/FinchCore/Sources/FinchCore/Storage/ContractSteps/Step<version>.swift`:
  `run(_ db: Database, now: String, instanceId: String) throws`

Everything a step could take from the clock or from chance comes in as a
parameter: `now` (and `:today` derived from it) and any new `instance_id`. A
step never calls `date('now')`, `datetime('now')`, `random()` or a UUID
generator. The contract runner (§5.4) passes the real values; the harness
passes fixed ones.

**The proof is byte-equal dumps across the two engines on every input.** The
inputs are `fixture/before.sql` plus, for a step that rewrites shape or data,
**every database in the era corpus** (§6.7).

**Where the comparison starts: after each engine's frozen list.** The frozen
lists are not the same on both engines, and aren't meant to be. iOS's
review-backlog step is accepted one-engine history (§3.2), and GRDB's
bookkeeping is iOS-only. So, for each input:
1. each engine brings the input to `contract_version = NULL`,
   `schema_version = FROZEN_VERSION` with **its own** frozen list;
2. **from there**, each engine runs the contract runner with
   `now = "2027-01-01T00:00:00Z"` and `instanceId = "00000000-0000-4000-8000-000000000001"`;
3. the web writes `<input>.after.dump`, which is committed. iOS compares its
   dump against it byte for byte, and so does the web test.

So the two engines are equal transitively on everything the contract steps
do, and any drift in either turns red. The frozen lists keep their own
existing tests. Era fixtures whose frozen-list results differ between engines
(an iOS-opened file with unreviewed rows, for instance) are kept, but compared
**from each engine's own post-frozen state**: the harness saves both
post-frozen databases and runs both engines' steps on *both*. Each pair must be
byte-equal.

**The iOS post-frozen databases are committed, and only Swift can make
them.** They are generated by FinchCore's frozen GRDB list, under
`contract/fixtures/eras/<era>.ios-post-frozen.sqlite3`, by a macOS-only
`swift run` tool. PR checks are ubuntu-only, so the web side reads the
committed copies there, and their freshness check (regenerate, then diff)
runs **only in the post-merge macOS suite** and in `ci-local.sh`. A stale copy
is therefore caught after merge, not on the PR. That is acceptable because the
frozen list never changes: only adding an era makes a new one.

**What is dumped: the shared data only.**
- every table in `CANONICAL_TABLES` (`queries/metadata.ts:47`), plus
  `entries_fts` read through its own table (`SELECT id, description, notes`);
- from `db_metadata`, **only** `contract_version`, `schema_version`,
  `min_reader_version`, `lowered_pending` and `last_audit`, and from step 6 on
  `instance_id`, `change_count`, `lineage` and `history_unknown`.

Never dumped: `db_metadata.app_version`, `created_at`, `updated_at`,
`exported_*`, `row_counts`, `checksum`; `grdb_migrations`; legacy tables;
`sqlite_%`; FTS shadow tables. These are engine-local or clock-dependent by
design.

**JSON columns are canonical.** Every JSON value an engine writes into a
shared column (`lineage`, `last_audit`, and any later one) is written as
canonical JSON: object keys sorted by UTF-16 code unit, no whitespace,
integers without exponent or fraction, `/` not escaped. Swift uses
`JSONEncoder` with `.sortedKeys` and `.withoutEscapingSlashes`, and JS a small
sort-then-`JSON.stringify` helper, with a shared test vector. `last_audit.at`
comes from `now`.

**The era corpus dates its pending rows far from any test day.** A pending
row's `pending_kind` depends on `:today`. Every pending row in the corpus is
dated before 2000 (`due`) or after 2090 (`upcoming`). Whatever day the tests
run on, and whether `:today` comes from `now` or a trigger's `date('now')`,
the value is the same.

**The dump format is pinned in the host, not in SQL.** SQLite's own REAL-to-text
differs between versions: SQLite 3.51 renders `0.1` as
`0.10000000000000001` in both `quote()` and `printf('%!.17g')`, where 3.53
renders `0.1`. `printf('%.17g')` agrees across versions but is lossy:
`0.1+0.2` prints `0.3` (§12.7). So the dump is:

```
for table in sorted(the dumped tables above; db_metadata restricted to its listed columns):
  "T " + table
  for row in SELECT typeof(c1), c1, typeof(c2), c2, … FROM table ORDER BY <primary key, else every column>:
    "R " + join(" ", cell(type, value) for each column in name order)
cell: 'null'      -> "N"
      'integer'   -> "I" + decimal of the full 64-bit value, read losslessly:
                     better-sqlite3 .safeIntegers(true), bun:sqlite { safeIntegers: true } (BigInt), Swift Int64
      'real'      -> "F" + 16 lowercase hex digits of the IEEE-754 bit pattern   // JS: DataView.getBigUint64; Swift: Double.bitPattern
      'text'      -> "S" + lowercase hex(col), taken in SQL: SELECT … lower(hex(c)) …   // the stored UTF-8 bytes; no host string decoding, no JSON
      'blob'      -> "B" + lowercase hex
table and column names are ASCII identifiers and are written as they are.
then "FP " + the shape fingerprint of §6.5, with every string in it hex-encoded the same way.
```

Two round-2 measurements (§12.11) fixed this format:
- **JSON is out.** Swift's `JSONEncoder` writes `attachments/2026/a.jpg` as
  `"attachments\/2026\/a.jpg"`; JS's `JSON.stringify` doesn't escape `/`. Hex
  of the UTF-8 bytes has one spelling.
- **Plain JS numbers are out.** `Number('9007199254740993')` is
  `9007199254740992`: JS loses integers above 2^53. With `safeIntegers`, bun
  returns a `bigint` `9007199254740993`. The values the shared tables hold
  (`sort_order`, `byte_size`, counters) are small today, but the dump must not
  depend on that.

JS and Swift give the same REAL bits: `0.1` is `3fb999999999999a` in both, and
`-0.0` is `8000000000000000`.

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
- `db_metadata.contract_version`, `db_metadata.min_reader_version`,
  `db_metadata.last_audit` (§2.6.2, step 4) and `db_metadata.lowered_pending`
  (§2.6.2, step 0).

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
    ALTER TABLE db_metadata         ADD COLUMN last_audit TEXT;       -- written after the step's own audit
    ALTER TABLE db_metadata         ADD COLUMN lowered_pending INTEGER NOT NULL DEFAULT 0;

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

**This check runs after every contract step, not only after `B`** (§5.1.1):
after step `v`, the comparison is with `fingerprint(shapeAt(v))`, and the era
corpus enforces it on both engines. For `B` itself, `shapeAt(B)` is the
baseline.

The rule is that every object of the expected shape must be present and equal.
The only other objects allowed are the **known extras**, and extra columns.

**The known extras**, named once here and used by §2.6.2 and §5.1.1, live in
`contract/known-extras.json`:
- the tables `grdb_migrations`, `transactions`, `transaction_attachments` and
  `transactions_fts` (with its `transactions_fts_*` shadow tables);
- **these indexes and triggers on them, by name**. This is every one any
  version of the web schema ever created on those tables (collected from the
  history of `schema.ts` and `entries-schema.ts`):
  - indexes on `transactions`: `idx_txn_account_date`,
    `idx_txn_account_status`, `idx_txn_category`, `idx_txn_counterparty`,
    `idx_txn_dedup`, `idx_txn_ledger_date`, `idx_txn_pending`,
    `idx_txn_refunded`, `idx_txn_source_template`, `idx_txn_transfer_group`;
  - indexes on `transaction_attachments`: `idx_attach_ledger`,
    `idx_attach_txn`;
  - triggers on `transactions`: `tr_snapshot_balance`, `tr_txn_fts_delete`,
    `tr_txn_fts_insert`, `tr_txn_fts_update`, `tr_update_account_balance`,
    `tr_update_ledger_summary`, `tr_update_ledger_summary_status`.

An index or trigger on a legacy table that **isn't** on this list is not an
extra. The shape check reports it, and re-converge drops it like any other
unknown object, instead of sparing it because of the table it sits on. The
round-8 review measured that no build since the cutover creates any such
object.

**Older legacy tables.** The same history has pre-double-entry tables beyond
these four: `goals`, `subscriptions`, `transaction_splits`, `transaction_tags`,
`transfer_groups`, `recurring_templates`, `recurring_splits`,
`scheduled_items`, `ledger_summaries`, `account_balance_snapshots`,
`net_worth_snapshots` and `sync_log`. A file created before the 2026-06-13
migration and carried forward by it could still hold some of them. They are
**not** on the list yet. If the era corpus or a real backup has one, it is
added here by name with its objects, as open question 10 says, rather than by
widening the rule. Round 9 measured against the old builds themselves that no
ledger today's finch accepts can hold them: the cutover never converted a real
file, and `probe` refuses pre-double-entry files by shape. So they stay off
the list.

They are left over from before the double-entry cutover, or are GRDB's
bookkeeping. Nothing reads them, and nothing removes them.

Extra columns are allowed **outside `entries` and `categories`**, but only
nullable or defaulted ones, such as
`accounts.opening_balance_base … NOT NULL DEFAULT 0` (`schema.ts:534`).

Extras are reported in the step result; nothing is dropped.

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
     - a per-ledger `counterparties`: a **2026-06-14-era web file with
       per-ledger merchants**, opened as a live file and imported on both
       engines. It fails today (§3.2, round-9 bug) and must open after step 3;
     - no `opening_balance_base`;
     - leftover legacy `transactions` tables;
     - a hot rollback journal (§2.1.1);
     - a `lowered` file (§2.6).

   **Each era runs through the whole new open path**, not just step `B`:
   `probe`, recovery, admit, the frozen list, the contract runner and the
   audit. It runs once as a live file and once as an import on both engines.
   The byte-equal dumps of §5.3 compare only the part after each engine's
   frozen list. Each case must:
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

### 7.1 The model: a never-reset count per timeline

Round 1 reset a counter on each manual export, and round 2 showed that an
ordinary round trip then warned every time. Round 2's model counted per
timeline, but let "unknown" (NULL) spread through `lineage` and capped it at
256 entries. Round 3 measured both: with NULL, it warned on 6 of 6 rounds;
with the cap full, it warned from round trip 129 on (§12.12).

The model now is:
- **A count per timeline, never reset.** A *timeline* is one live file between
  two replacements. It is identified by `instance_id`, which is new on a fresh
  file, on every import or restore (set on the staged copy just before the
  swap), and when a timeline is ended (below). An export never changes it.
- **Nothing is ever unknown inside the vector.** There is no NULL count
  anywhere, so nothing unknown can travel to another file.
- **No cap.** The lineage grows by at most one entry per import of a file that
  had edits. 400 daily round trips with edits on both sides give 800 entries,
  **34 KB** of JSON with real UUIDs (§12.12). The round-4 review puts ten years
  of daily round trips at about 300 KB, in one `db_metadata` row. No eviction
  is designed. Evicting safely would need each entry's date stored now, and the
  size doesn't justify that.

The fields are added by a contract step in step 6, which raises
`min_reader_version` (§7.6). They live in `db_metadata`, and the manifest copies
them for display:

| column | meaning |
|---|---|
| `instance_id TEXT NOT NULL` | this file's timeline |
| `change_count INTEGER NOT NULL DEFAULT 0` | user changes on **this** timeline, from 0, never reset |
| `lineage TEXT NOT NULL DEFAULT '{}'` | JSON object `{ "<instance_id>": <count>, … }` holding, for **other** timelines, how many of their changes this file contains. Count-0 entries are omitted. A count of **`2^53`** (the *sentinel*) means "that timeline ended, and this file holds all of it". |
| `history_unknown INTEGER NOT NULL DEFAULT 0` | **1 only on a file that existed before step 6.** It is consulted only when *this* file is the live side of a verdict, and it disappears when the file is replaced by an import. It is never copied into `vec`, and never read from a pack. |

`vec(file)` is `lineage` plus `{ instance_id: change_count }` when that count
isn't 0. That is what the file contains.

**The step-6 contract step**, on an existing file: new `instance_id`,
`change_count = 0`, `lineage = {}`, `history_unknown = 1`. Its history from
before step 6 can't be known, so the file's **own next import** warns, once.
Its exports carry an ordinary `vec` and poison nothing. A fresh file gets the
same, but with `history_unknown = 0`.

**Ending a timeline** happens once per old-build visit (§2.6.2, step 0):
`lineage[instance_id] = 2^53`, then a new `instance_id` with
`change_count = 0`. The old build's edits sit inside the ended timeline, and
only a pack made from this file *after* the return holds that timeline at the
sentinel.

**Export (any kind):** the pack's database is the live file's clone, so it
carries `vec`. **Every export leaves the live file untouched**, so "automatic
backups stay out of the lineage" holds by construction. `export_kind` is for
display only.

**Import or restore of pack P:**
1. the verdict (§7.4) runs;
2. on confirm, the staged copy gets a new `instance_id`, `change_count = 0`,
   `lineage = vec(P)` and `history_unknown = 0`;
3. the swap.

**Known limitation: two files on one timeline.** If a data folder is
duplicated outside finch, two files can carry the same `instance_id` and
diverge. The ways this happens:
- an OS-level restore of a device backup (iCloud or Finder backup of the
  iPhone, a Time Machine restore on the Mac);
- a copied `FINCH_DB_DIR`;
- a restored VM or container snapshot;
- a second web server on a copy of the data.

Rule 7 then compares their counts as if they were one history, and can say OK
where edits would be lost. A cheap, partial mitigation for the build to
consider:
- store a host stamp beside `instance_id` (iOS: the app's data-container path
  plus `identifierForVendor`; web: hostname plus `FINCH_DB_DIR`);
- on open, if it differs, end the timeline at its *current* count (not the
  sentinel: the copy does hold everything up to now) and start a new one.

That covers copied folders and moved servers. It does not cover an OS restore
onto the same device, or a VM snapshot restore on the same host, which look
identical from inside the file. Documented, not solved.

**The sentinel widens it.** If one of two copies sharing a timeline has a
lowered return, it records that shared timeline at `2^53`, which claims *all*
of it. A pack from that copy then reads as holding the other copy's divergent
edits on the shared timeline too, and rule 7 says OK.

`db_metadata` is outside sync (`DownSync.swift:23`) and outside the checksum
(`checksum.ts:3`).

### 7.2 What counts as a user change

**Marked at the call site, never by action name.** On iOS, `setExchangeRate`
is sent by both the manual rate sheet (`ManualRateSheet.swift:261`) and the
rate updater (`RateAutoUpdater.swift:100`, through `applyBatch`). On the web,
`generateDueScheduled` is sent by the client on **every page load**
(`components/store-hydration.tsx:53`).

- **Each engine's dispatcher takes an origin:**
  - iOS: `Apply.applyReturningId/Count(…, origin: .user | .ambient)`, threaded
    through `FinchStore.apply`, `applyReturningId` and `applyBatch`;
  - web: `applyMutation(exec, action, args, { origin })`.
- **How the origin crosses `/api/mutate`:**
  - The request body gains an optional `origin: 'ambient'`; absent means user.
  - The client's `mutate()` takes an optional `{ origin }`, and
    `store-hydration.tsx:53` passes `{ origin: 'ambient' }`.
  - The route (`app/api/mutate/route.ts:33`) passes it to `applyMutation`.
  - The server accepts `'ambient'` only for actions in
    `AMBIENT_CAPABLE = ['generateDueScheduled']`. The web has no rate updater,
    so `setExchangeRate` isn't on it. Anything else is a `400`.
- **Only actions that changed rows count, measured around the handler
  alone.** The dispatcher reads `total_changes()` (iOS:
  `db.totalChangesCount`) immediately before and after **the action handler
  itself**. That is inside the transaction, but **outside** `rollBudgetsIfDue`
  and `bumpUpdated`, which `withWrite` runs in the same transaction
  (`server.ts:574-588`). It adds 1 to `change_count` only when the origin is
  user and the difference is at least 1.
  - `total_changes()` also counts an UPDATE that writes identical values, and
    rows changed by triggers. Both only ever **over**count, so the worst case is
    a needless warning, never a missed one.
  - A handler that returns early, or touches nothing, doesn't count.
- **The default is user.** A forgotten marking gives a needless warning, which
  is safe.
- **Preference writes count as user changes.** Examples are
  `setDisplayCurrency`, `setMobileTabIds` and `setBackupFrequency`
  (`App.swift:11-16`, `_args.ts:224-226`), which write `app_state` keys the
  pack carries. They are user actions, and losing them in an import is a real,
  if small, loss. The cost of counting them is an occasional warning about a
  changed setting. Open question 16 asks the owner to confirm.
- **Ambient call sites:**
  - iOS `RateAutoUpdater`;
  - `FinchStore.autoPostDueScheduled` and `Apply.applyAutoPostDue`, always
    ambient (any device reproduces it), including when a sheet triggers it
    (`ScheduledSheet.swift:295`);
  - web `generateDueScheduled` on hydration;
  - `rollBudgetsIfDue` and the `pending_kind` refresh;
  - seeding (`seedMinimalStarter`, `SimulatorDemoSeed`, web `seedDatabase`);
  - migrations, the lowered recovery, `last_audit` writes and export stamping.
- **Not counted, and out of scope:** CloudKit replay (`DownSync.ingest`,
  `DownSync.swift:60`) writes rows directly and bypasses the dispatcher. Sync
  is hidden (#863), and #861 records that it must carry a protocol version
  before it returns. Counting replayed rows belongs to that work.
- **Tests:** each engine drives every ambient call site and asserts no change;
  drives a user no-op and asserts no change; drives one user write per action
  family and asserts exactly +1, with a rollover due in the same request.

### 7.3 Exports, by kind

| kind | who | live file | the exported copy |
|---|---|---|---|
| manual | iOS `ExportButton` (`ExportButton.swift:36, 118`); web `/api/export` | untouched | `vec`, `instance_id`; manifest `export_id = uuid()`, `export_kind = "manual"` |
| automatic | iOS `AutoBackupManager` (`:120`: the local latest, the iCloud folder, `flush()`); web `autoBackupLocked`, including the safety snapshot (`server.ts:406, 484`) | untouched | the same; `export_kind = "automatic"` |
| as-is | kept copies; files that aren't admitted | untouched | nothing stamped; whatever the database holds |

### 7.4 The verdict

```
SENTINEL = 2^53
verdict(live, pack) -> OK | Warn(count?)
  live: 'unopened' | file      -- 'unopened' covers a refused or held live file too
  pack: the staged database, after its staged migration. A pack from before step 6
        has no columns: P = {} (it holds nothing this model can vouch for)

  1. live == 'unopened'                     -> OK      // a copy is kept on replace (§2.3)
  2. live.history_unknown == 1              -> Warn()  // once: this file's history before step 6
  3. L = vec(live); P = vec(pack)
  4. L == {}                                -> OK      // nothing on this file a pack could lack
  5. any (k, n) in L with n == SENTINEL and (P[k] ?? 0) < SENTINEL
                                            -> Warn()  // an ended timeline the pack doesn't fully hold
  6. missing = Σ over (k, n) in L: max(0, n - (P[k] ?? 0))
  7. missing == 0 -> OK  else  Warn(count: missing)
```

The pack is safe exactly when it holds at least as much of every timeline as
the live file does. The count is the number of changes that would be lost.

**Every example below was run in a simulation of exactly these rules** (§12.12,
22 of 22 pass). The phone is iOS, the desk is the web, `{…}` is `vec`, `S` is
the sentinel, and instances get new ids on every import.

| case | steps | verdict on the last import |
|---|---|---|
| A | The phone `{}` exports X. The desk imports X, makes 5 edits `{d2:5}` and exports Y. The phone imports Y. | phone `{}` → rule 4 → **OK** |
| B | As A, but the phone made 3 edits after X: `{p1:3}`. | 3 − 0 → **Warn(3)** |
| C | The phone `{p1:1}` takes an automatic backup, makes 3 more edits `{p1:4}`, and restores the backup. | 4 − 1 → **Warn(3)** |
| D | The phone exports X. The desk imports it. Both make 3 edits: phone `{p1:3}`, desk `{d2:3}`. The desk imports the phone's automatic copy `{p1:3}`. | `d2`: 3 − 0 → **Warn(3)** |
| E | The phone `{p1:2}` imports an unrelated pack `{o1:9}`. | **Warn(2)** |
| F | A fresh install `{}` imports anything. | rule 4 → **OK** |
| **G** | Both files existed before step 6 (`history_unknown = 1`). Six rounds of: the phone makes 3 edits, the desk imports the phone's export, the desk makes 2 edits, the phone imports the desk's export. | **Round 1: Warn(), Warn()** (rule 2, once per file); **rounds 2–6: OK, OK**. Round 2's model: Warn on all 12 imports |
| G′ | The phone existed before step 6; the desk is fresh. The phone makes 4 edits; the desk imports its export, makes an edit; the phone imports the desk's export, twice. | the desk: **OK** (no poison travels); the phone, first time: **Warn()**; the phone, second time: **OK** |
| H | The desk imported X `{p1:7}`. Since then, the desk has made no edits, and the phone has made 3 more `{p1:10}`. The desk imports the phone's automatic copy. | 7 − 10 < 0 → **OK** |
| I | The desk `{d1:6}` exports V. The phone imports V and makes 4 edits `{d1:6, p2:4}`. The desk imports the phone's automatic copy (**OK**) and exports Y. The phone imports Y. | **OK**. Round 1's rules gave Warn(4) |
| I′ | As I, but the phone made 2 more edits before importing Y. | **Warn(2)** |
| **J1** | The phone `{p1:5}` exports to the desk. An old build visits the phone, and the lowered return ends `p1` → `{p1:S, p3:0}`. The phone imports the pre-visit pack `{p1:5}`. | rule 5 → **Warn()** (the old build's edits, count unknown) |
| J2 | Same visit. The desk, unchanged since the pre-visit pack, imports the phone's post-visit export `{p1:S}`. | desk `{p1:5}` ≤ `{p1:S}` → **OK** |
| J3 | Then the desk makes 2 edits and the phone imports its export `{p1:S, d:2}`. | rule 5 passes (S ≥ S) → **OK** |
| J4 | Five more round trips with an edit on each side. | **OK, OK** every time (the sentinel is carried, never re-triggered) |
| K | A changed file `{p1:2}` imports a pack from before step 6 (`P = {}`). | **Warn(2)** |
| cap | 400 daily round trips, an edit on each side each time. | **0 non-OK verdicts**; 800 entries, 34 KB. Round 2's capped model: first spurious Warn at round trip 129 |

### 7.5 Where it runs: before `flush()` or replace, on every path

The order, on the staged copy, is:

parse → extract → probe/admit → (web: checksum) → staged frozen list → *(if
`lowered`: re-converge and re-derive, §2.6.3)* → waiting contract steps →
**one audit** (the gate; written as `last_audit`) → **verdict** → *(UI: confirm
on Warn; the audit-failure offer)* → automatic safety backup → **renew
`instance_id` on the staged copy** → swap.

The audit and the verdict both read the staged copy *after* every step, so the
user is asked about the file that will actually go live.

| path | change |
|---|---|
| iOS file import (`ImportButton.swift:44`: `flush()` then `loadPack`) | `stagePack` → verdict → confirm → `flush()` → `commitImport`. `loadPack` (`FinchStore+ImportExport.swift:24-48`) splits into those two phases. |
| iOS Backups restore (`BackupsVC.swift:471`, `SettingsBackupsView.swift:341`) | the same two phases |
| iOS Force import (`SettingsTab.swift:437-452`, `AboutSettingsVC.swift:215`) | `PendingRejected` keeps the verdict, and one confirmation covers both warnings |
| iOS kept-copy restore | usually `unopened` → OK; otherwise the copy's own `vec`, and unreadable → Warn |
| web `/api/import`, `.finch` and bare `.sqlite3` | on Warn without `confirmOverwrite=true`: `409 { code: 'import.overwrite', count }`, and the staging folder is removed |
| web `/api/restore-backup` (`server.ts:544-557`) | the same, with `{ name, confirmOverwrite }`; a legacy `.sqlite3.bak` has no lineage, so it warns |

### 7.6 The step-6 version bump

The step that adds `instance_id`, `change_count` and `lineage` raises
`min_reader_version`. An older build would never count a change, and would
neither renew `instance_id` nor carry the lineage forward on import, so the
warning would silently stop protecting anything.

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

*Marked when new or widened in round 1 (R1) or round 2 (R2).* Questions 12 and
13 go to the owner now.

1. *(R1, R2)* **"Opens read-only" means protected and exportable, not
   displayed (§2.3).** *Recommend:* confirm, and **amend D6's wording in the
   decision doc** (`plans/2026-12-14-web-resumes-contract-first.md`, Versions §6)
   from "opens it read-only" to "keeps it unchanged, not shown, and exportable".
   That amendment is not made here: it waits for the owner.

   Two consequences the owner should see:
   - **Old builds do display a too-new file.** A build from before step 3
     can't refuse (§2.6), so "not displayed" holds only for checking builds.
   - **A viewable mode would need a second field,** `min_writer_version`, added
     later as a step that raises the minimum.
2. **Where the parity fixtures live.** *Recommend:* keep the generated ones in
   place until split day. SwiftPM can't take resources from outside the `ios/`
   package root. The format fixtures go in `contract/fixtures/`.
3. **"Proven safe for older apps by a fixture" (D6).** *Recommend:* every step
   raises the floor for now.
4. *(R1)* **How interledger rows count.**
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
6. *(R3)* **The first import into each file that existed before step 6 warns,
   once** (`history_unknown`, §7.1). After that the file is replaced, and its
   successor carries an ordinary lineage. *Recommend:* accept. Round 2's NULL
   made this warning permanent; that is fixed.
7. *(R1, R2)* **GRDB fails a frozen migration on any foreign key violation
   already in the file** (`Migration.swift:98`), while the web counts only new
   ones.
   - **What it does to a file from before `B`:** iOS can't upgrade it, and
     shows "couldn't upgrade".
   - **The workaround for that file: open it on the web first.** Import it on
     the web, which runs step `B` and counts only new breakage, export it, and
     import that on iOS. The file then has `contract_version`, so iOS skips the
     frozen list entirely (§3.2.3). The step-3 issue puts this into the
     "couldn't upgrade" help text.
   - **Option A's tripwire skips itself** on such files (§2.6.1, safeguard 1).

   *Recommend:* leave GRDB's behaviour as it is. The era corpus shows whether
   any real backup trips it.
8. **D4's "fixed baseline version" is read as `FROZEN_VERSION`** stamped once
   (§3.2). *Recommend:* confirm.
9. **Step 7 (translation copy) ordering.** *Recommend:* first, or in parallel.
10. *(R1)* **How strict the shape check is (§6.5).** *Recommend:* strict on
    baseline objects, strict on unknown columns in `entries` and `categories`
    (the rebuild would drop them), lenient on extras elsewhere. Real-backup
    failures get explicit convergence operations, never a looser check. The
    history check found only the two CHECK lists differing in those tables. The
    lowered recovery (§2.6.2) drops extra *triggers and indexes*, but never
    tables. *(R8)* The known-extras list names its objects one by one (§6.5).
    If a real backup carries an older pre-double-entry table (`goals`,
    `subscriptions` and the like), that table and its objects are added to the
    list by name, rather than by widening the rule.
11. *(R1, R4)* **Safety copies are exempt from automatic pruning, on both
    engines.** These are the copies finch keeps of a ledger it couldn't open
    because it needs a newer finch, and the copy "Upgrade anyway" keeps before
    it upgrades (§2.6.2).
    - On iOS they are exempt from the kept-copy cap of 3
      (`UnopenedCopies.keepCount`). This changes the owner's 2026-12-14 rule for
      those copies.
    - On the web they are exempt from `pruneBackups`'s retention count
      (`server.ts:647-652`), which today would delete them like any automatic
      backup.

    *Recommend:* exempt them, since each may hold the user's newest data. They
    are labelled in each Backups list and can still be deleted by hand.
12. *(R1, R2, product: for the owner)* **What you see when finch gets back a
    ledger that an older version of finch opened in the meantime.**

    This happens when an older finch, from before the version checks, opens a
    ledger that a newer finch already upgraded. The web case is a server rolled
    back to old code. The iPhone/Mac case is an older build installed over a
    newer one, and finch only notices it there under Option A of question 13.
    On its return, finch first re-checks the ledger: it removes anything the old
    version brought back, recomputes account balances and runs the full
    integrity check. Then:
    - **(a) The check is clean.** The ledger opens. *Recommend:* a one-time
      notice: *"An older version of finch opened this ledger. finch has checked
      it and found no problems."*
    - **(b) The check finds problems, and nothing is waiting to be upgraded.**
      The ledger opens. *Recommend:* a one-time notice: *"An older version of
      finch opened this ledger. finch found N problems: see Settings ›
      Database."*
    - **(c) The check finds problems that weren't there at finch's last
      check, and an upgrade is waiting.** finch records every check it makes
      in the ledger, so it can tell problems the older version introduced from
      problems the ledger already had. Problems already on record, such as
      those of a ledger brought in with Force import, **never hold the ledger
      back**: the upgrade runs, and they stay listed in Settings › Database.
      For new problems, finch won't upgrade without asking, and its screens
      expect the upgraded shape.

      *Recommend:* hold the ledger as for a too-new file: not shown,
      exportable, replaceable after a copy is kept. Offer **"Upgrade anyway"**,
      which keeps a copy of the ledger first and then upgrades. The message:
      *"An older version of finch changed this ledger, and finch found N new
      problems. Upgrade anyway (finch keeps a copy first), restore a backup, or
      export a copy to keep it."*
    - **(d) The ledger was last upgraded by a finch newer than this one** (rare:
      it needs three versions in play). This finch can't check it, because it
      doesn't know the newer layout. *Recommend:* show the same "Update finch
      to open it" screen as for a too-new ledger (question 1), change nothing,
      and leave the check to the newer finch.

    In cases (a)–(c), an import of a pack made before the return asks before
    overwriting, because changes made in the older version weren't counted.

    Alternatives the owner may prefer:
    - for (a) and (b), say nothing and leave only the problem count in
      Settings; or ask for confirmation before the ledger opens;
    - for (c), open it anyway at the old shape (risky: the screens expect the
      new shape).
13. *(R2, product: for the owner)* **Should finch notice when an older iPhone or
    Mac build has opened the ledger?** (§2.6.1)

    If an older finch, from before the version checks, is installed over a newer
    one on the iPhone or Mac, it opens the ledger and lets you edit it. An older
    *web* finch always leaves a trace finch can see. On iOS, finch only sees the
    visit if it arranges it in advance. Both options are fully specified and
    differ by one line plus two safeguards, so either can be built.
    - **Option A: a tripwire; visits are visible.**
      - *How:* finch leaves one of its first setup steps marked "not done".
        Every older iOS build re-runs that step, which leaves a trace.
      - *Gains:* back in the new finch, the ledger is re-checked (question 12):
        anything the old version brought back is removed and balances are
        recomputed. A later import asks before overwriting the edits made in
        the old version.
      - *Costs:*
        - While you use the old version, balances can show wrong if a later
          upgrade renamed something the old version relies on. Measured: one
          −10 posting moved a balance by −20. finch fixes it on return.
        - If the re-run step fails for a reason the safeguards don't foresee,
          the old version shows its upgrade-failed message. **Every finch built
          before 14 December 2026 says *"Database migration failed: … Restore a
          backup or reinstall."* Reinstalling deletes the app's data, and with
          it the ledger.** Builds from 14 December say "Don't delete the app"
          instead.
        - Two safeguards remove the two known ways the step fails: the tripwire
          is skipped when the ledger already has broken links, and it is
          switched off for good once an upgrade would make the old step fail.
        - **The second safeguard needs a list, kept by the owner, of the
          iPhone/Mac builds that can still be installed** (TestFlight builds
          until they expire, plus any old checkout the owner might build). The
          safeguard checks only those builds. Checked against every build in
          history, it switches the tripwire off at the very first upgrade,
          because two builds from before 20 July 2026 fail on it, and Option A
          would never take effect. Keeping the list current is a standing
          chore for the owner.
    - **Option B: no tripwire; iOS visits are invisible.**
      - *How:* finch marks every setup step done, so an older iOS build runs
        nothing.
      - *Gains:* nothing is brought back, no failure can be forced, and no
        "reinstall" message can appear.
      - *Costs:* the visit leaves no trace. Back in the new finch, the ledger
        isn't re-checked, and a later import can overwrite the edits made in the
        older version **without asking**.

    *Recommend:* **Option B now.** The harm it allows is lost edits after a
    rare downgrade, and only when an import follows. The harm Option A risks is
    the whole ledger, if the user follows the old message's advice to reinstall.

    Revisit Option A once no build from before 14 December 2026 can be
    installed. TestFlight builds expire 90 days after upload, so for TestFlight
    that is about mid-March 2027. A dev build from an old checkout can still be
    installed at any time, which is why question 15's rule stays either way.
14. *(R1)* **Step `B`'s launch time on the iPhone (§6.7, item 3).**
    *Recommend:* measure first. Add a progress view only if the largest real
    backup takes more than about 2 s.
15. *(R1, renumbered from 13)* **The procedural rule in §2.6** ("don't install
    or run a build older than the newest one that has opened the ledger") is the
    only protection against an old build restoring an old backup over newer
    data. *Recommend:* accept it as a documented rule. A technical guard isn't
    possible (§12.6).
16. *(R4, minor)* **Do preference changes count as changes for the overwrite
    warning?** Examples are display currency, tab order and backup frequency
    (§7.2). *Recommend:* yes. Losing them in an import is a small real loss,
    and counting them costs at most a warning about a changed setting.
17. *(R9, for the owner)* **Do you have a web ledger, or web backups, from
    before 23 July 2026?** If a web ledger was created before 20 July 2026 and
    no web build opened it between 23 July and 12 August, it still has the
    old, per-ledger merchant list. Such ledgers can't be opened today, by
    either app (§3.2).
    - **What you'd see today:**
      - **On the web**, with such a ledger as the live file, the page never
        loads its data, on every launch. The server's error says *"error in
        trigger tr_entry_pending_kind_insert: no such column:
        NEW.pending_kind"*. Nothing in the file is lost: the failed step
        rolls back. But the file isn't opened.
      - **Importing such a backup**, on the web or on iOS, fails with an
        upgrade error. The current ledger is left as it was.
    - **What you'll see after step 3:** the ledger opens. On iOS, the backup
      imports. Both apps upgrade it the same way, and the merchant list
      becomes the shared one.

    *Recommend:* tell us whether any such ledger or backup exists, and where.
    If one does, a copy of it joins the real-backup run (§6.7, item 2), so the
    fix is tested on your actual file before step 3 ships. Either way, the fix
    ships in step 3 on both engines.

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
   - **The round-9 fix, on both engines in this one release:** the web runs
     `applySchema` after the frozen `MIGRATIONS` instead of before, on open and
     on import; iOS's `2026-07-23-counterparties-global` sets
     `legacy_alter_table = ON` around its rename, with the prior value restored
     (§3.2, edit 4). Fixture: a 2026-06-14-era web file with per-ledger
     merchants, opened live and imported on both engines; it must fail before
     the fix and open after it (§6.7). See open question 17.
   - Refused-live states and the cap exemption (§2.3); refused imports and
     `.noLedger` (§2.4).
   - S3 never-lower; **the frozen iOS list's stamp-once (§3.2.1)**; S6; S7.
   - **Readers accept pack format `"2"`**, and the optional manifest fields.
   - **The web's staged swap (§2.2.1)** and `-journal` in every sidecar list
     (§2.2.2).
   - The probe's `busy_timeout` and `Busy` state (§2.1.1).
   - As-is exports of files that aren't admitted write pack format `"2"` (§1.6).
   - The §9 doc lines; new copy with zh.
   - Fixtures:
     - a file at `FROZEN_VERSION`+1;
     - a pre-double-entry file;
     - a malformed file;
     - a hot journal;
     - an empty pack;
     - a staged file whose rows are only in its `-wal`;
     - a stale `-journal` beside the live file.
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
   - The pinned dump format (§5.3) and its cross-engine test harness: shared
     tables plus the listed `db_metadata` columns only, compared from each
     engine's post-frozen state, with `now` and `instanceId` injected,
     canonical JSON, and pending rows dated outside 2000–2090;
     `pack-format.md`.
   - The Swift tool that writes the committed iOS post-frozen era databases.
     **Their freshness check runs only post-merge on macOS** (and in
     `ci-local.sh`), since PR checks are ubuntu-only (§5.3).
   - `shapeAt(v)` on both engines, and `CONTRACT_SHAPE_SHA256[v]` with its
     tests (§4.2, check 5). The generator builds its step list from
     `contract/steps/` and never reads its own output.
   - **The per-step shape harness (§5.1.1)**: for every era file, each
     engine's frozen list gives the raw state `R`, and one re-derived copy `D`
     is taken there. Every step runs on both. After every step:
     - on `R`, the fingerprint equals `shapeAt(v)` with known extras allowed,
       with dumps, shape and count checks;
     - on a copy of `R`, the re-derive SQL runs and dumps byte-equal;
     - on `D`, recovery is a no-op.

     The hashes go in `contract/fixtures/eras/manifest.json`. It ships here
     with no steps to run yet, so step 5 only adds `B`.
   - A note in the split-day plan: the generator runs only in `finch`, and
     `Schema+Generated.swift` is synced (§4.2).
   - Depends on 2 merged.
4. **Web read support (part of step 5; in parallel with 3).** §8.2 items 1-5,
   with every listed site given a fixture. Divergences found go into a report
   for the owner, open question 4. Must merge before 5.
5. **Baseline upgrade (step 5).**
   - Paired step `B` (§6), with the two new `db_metadata` columns.
   - The era corpus through the whole open path on both engines, with
     byte-equal dumps from each engine's post-frozen state (§5.3, §6.7), plus
     owner-supplied real backups.
   - **`B` passes the per-step shape harness (§5.1.1)** on every era: after
     `B`, each file matches `shapeAt(B)`, the re-derive SQL runs, and the
     recovery is a no-op. Every later step's issue carries the same
     requirement.
   - `lowered_pending` and step 0 (§2.6.2); the skip-case hold, and refusal on
     import (§2.6.3); fixtures for a second visit after a held recovery
     (ended twice, once per visit) and for Example 4b.
   - The device timing (open question 14).
   - Remove `applySchema` on existing files.
   - The frozen-list gate keyed on `contract_version`.
   - The iOS bookkeeping per the owner's answer to open question 13 (§2.6.1):
     Option A with both safeguards, `old_ddl_safe` per step and the owner-kept
     `contract/installable-ios-builds.json`; or Option B.
   - **The lowered recovery (§2.6.2)**:
     - re-converge to `shapeAt(contract_version)` (never this build's newest
       schema), dropping extra triggers and indexes, recreating name-matched
       ones whose SQL differs, excluding `sqlite_%`, and reporting non-empty
       brought-back tables; skipped when `contract_version` is above this
       build;
     - re-derive balances, FTS and `pending_kind`;
     - audit from the full problem list, and compare with `last_audit`;
     - hold only on new problems, writing `last_audit` only when not holding,
       with "Upgrade anyway";
     - the import variant (§2.6.3) on the staged copy, on both engines, used
       by iOS `stage`: re-converge and re-derive, then the waiting steps, then
       one audit that gates the import and becomes `last_audit`;
     - fixtures that put a waiting step above the lowered file's version,
       both live and imported (the round-5 case);
     - the notice of open question 12.

     The fixtures are §2.6.2's list. Nothing can be lowered before `B` exists,
     so this ships here.
   - The `.kept.` safety copies, ignored by `pruneBackups` and by the backup
     throttle (§2.3).
   - The web swap's completion marker, the clean-up at the start of every
     swap, and the receipt fsyncs (§2.2.1), with a test per crash point in its
     table. Whether the
     web marker ships with step 3 is the builder's choice, since it doesn't
     depend on `B`.
   - **Writers emit pack format `"2"`.**
   - The web builds from the contract.
   - The locks simplified.
   - **Gate: issue 2 installed everywhere.** Depends on 3 and 4.
6. **Overwrite warning (step 6).**
   - Contract step `B+n` adding `instance_id`, the never-reset `change_count`
     and `lineage` (§7.1), and raising the floor.
   - Origin threading, including the `/api/mutate` `origin` field with
     `AMBIENT_CAPABLE`; call-site marking; counting only actions that changed
     rows (§7.2).
   - The verdict (§7.4) with examples A–I′ as tests on both engines; the
     two-phase import on every path; `instance_id` renewed on the staged copy.
   - `history_unknown` on existing files; ending the timeline at the sentinel
     once per old-build visit (§2.6.2, step 0); no lineage cap.
   - Examples A–K and the 400-round-trip case (§7.4) as tests on both
     engines.
   - Whether to build the host-stamp mitigation for shared timelines (§7.1),
     decided in the issue.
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

No iOS or GRDB code was run. The following were read from GRDB 7.11.0's
source:
- **Foreign keys** (`Migration.swift:28-110`): `.deferred` turns
  `foreign_keys` OFF before its transaction and checks every violation at the
  end.
- **`grdb_migrations`** (`DatabaseMigrator.swift:615`): it is created on every
  `migrate` call, even when nothing is due.
- **Unknown identifiers are tolerated** (`:627`, "All ids, even unknown ones").
  Only `hasSchemaChanges` treats them as a change, and that matters only with
  `eraseDatabaseOnSchemaChange`, which FinchStore never sets.

Builds from before step 3 may pin older GRDB versions. The step-5 issue checks
these two behaviours against every GRDB version in `ios/Package.resolved`'s
history.

### 12.9 Round 2: what the web's swap copies

From the reviewer's script, rerun in our own temp folder: a WAL file has 500
rows written, and a second connection is still open when the writer closes.
- **The rows sit only in the `-wal`** (2,080,632 bytes). A copy of the main
  file alone fails with `no such table: t`, on both runtimes.
- **After the last connection closes**, a copy of the main file sees all 500
  rows.
- **What is left behind differs:** bun leaves a 0-byte `-wal` and the `-shm`;
  better-sqlite3 removes both.

So §2.2.1's assertion is "absent or 0 bytes", after `wal_checkpoint(TRUNCATE)`
and after closing every connection.

### 12.10 Round 2: an old build's DDL brings a renamed trigger back

From the reviewer's script, rerun in our own temp folder: a later step renames
`tr_post_balance` to `tr_post_balance_v2`, and one −10 posting gives a balance
of −10. Then the old DDL runs (`CREATE … IF NOT EXISTS`, as an old build's
`baseline-2026-06-14` or `applySchema` would). Afterwards:
- both `tr_post_balance_v2` and `tr_post_balance` exist;
- a second −10 posting gives **−30, where −20 is correct.**

Hence §2.6.2's re-convergence (drop the triggers and indexes that aren't in the
current schema) and the balance recompute.

### 12.11 Round 2: what breaks a JSON dump

- **Escaping:** Swift's `JSONEncoder` encodes `["attachments/2026/a.jpg"]` as
  `["attachments\/2026\/a.jpg"]`, and JS's `JSON.stringify` doesn't escape `/`.
- **Large integers:** JS `Number('9007199254740993')` is `9007199254740992`.
  bun:sqlite with `{ safeIntegers: true }` returns the `bigint`
  `9007199254740993`.
- **Negative zero:** `-0.0` has the bits `8000000000000000`, so the bit dump
  keeps the sign.

### 12.12 The overwrite model, simulated (rounds 2 and 3)

**Round 2's model** (`de95d663`), as the reviewer implemented it literally
(`vecsim.py`) and rerun here:
- two files from before step 6, six ordinary round trips: **Warn on all 12
  imports**, because the NULL `change_count` spreads through `lineage`;
- a clean start, one edit on each side per round trip: the **first spurious
  Warn is at round trip 129**, once both lineages hit the 256-entry cap.

**This revision's model** (§7.1, §7.4) is in a new script built on the
reviewer's: no NULL, no cap, `history_unknown`, the sentinel. It ran every
example in §7.4, **22 of 22 pass**:
- A, B, C, D, E, F, H, I (both imports), I′ and K;
- G: Warn, Warn in round 1, then OK, OK for rounds 2–6;
- G′ in three steps;
- J1–J4, the lowered return;
- 400 round trips with **0 non-OK verdicts**, ending at 800 lineage entries,
  34,400 bytes of JSON with real UUIDs.

The simulation caught one gap on its first run: J1 gave `Warn(2^53−5)`
instead of an uncounted warning. Rule 5 was added to the verdict for it.

### 12.13 Round 3: old DDL against `B`'s shape (the reviewer's measurement)

The reviewer applied each historical iOS `Schema.ddl` to a file at `B`'s shape
(`oldddl.ts`), and two from before 2026-07-20 fail. That is why Option A's
second safeguard needs the owner-kept list of installable builds (§2.6.1). The
script writes inside the reviewer's folder, so it wasn't rerun here.

---

## 13. Adversarial reviews: findings and resolutions

### Round 1

| # | finding | resolution |
|---|---|---|
| Blocker | Old builds lower `schema_version`, and the gate and runner keyed off it, so steps re-run | `contract_version`, written only by new builds, decides what runs (§1.1, §3.2, §5.4). `schema_version` becomes a mirror. `lowered` is detected and handled (§2.1, §2.6). Pack format `"2"` (§1.6). What can't be protected is stated plainly (§2.6), with open questions 12 and 13. The worked examples cover it (§3.3, Examples 1, 2, 4 and 5). |
| 2 | A read-only probe fails on a hot journal; a missing file; `Fresh` on import | One recovery open on 776/264/14 (§2.1.1), reproduced in §12.1. Missing → `Fresh` for the live file, `.noLedger` for an import (§2.1, §2.4). |
| 3 | The web checksum must be checked before staged migration | The order in §2.2. Web imports swap in the staged, migrated copy. |
| 4 | The overwrite verdict passes phone → desk → both edit → automatic copy | `instance_id`, renewed on import and restore. Case D is worked, plus H. *(Round 2 replaced the counting rule; see its finding 5.)* |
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

### Round 2

No blocker. The reviewer confirmed that old builds can't touch
`contract_version` (every write to `db_metadata` names its columns), and that
pack format `"2"` is refused at parse on every old pack path.

| # | finding | resolution |
|---|---|---|
| 1 | The tripwire. A re-run baseline brings back renamed objects (a duplicate `tr_post_balance` double-counts, §12.10). Builds from before #862/#869 say "reinstall". Existing FK violations force a failure. Example 5 missed web-made and fresh files. | Lowered recovery: `shapeCheck` against the **current** schema, drop extra triggers and indexes (never tables), create missing objects, recompute balances (§2.6.2). iOS always creates and fills `grdb_migrations` (§2.6.1). The keep-vs-drop choice goes to the owner as open question 13, with both options specified: A (all ids but the baseline, skipped when `foreign_key_check` isn't empty, disarmed by the first step that isn't `old_ddl_safe`) and B (all ids). The "reinstall" consequence is spelled out, with the exact text from before 2026-12-14 (`8c0f358b`). §2.6 no longer claims every failure shows #862's text. Example 5 is rewritten for both options. |
| 2 | The lowered recovery must re-converge and audit before running pending steps | The order in §2.6.2: re-converge → recompute → audit → pending steps only when clean, otherwise held. Examples 4 and 5 follow it. |
| 3 | The web staged swap: checkpoint, every connection closed, no `-wal`, keep the staged file, audit and decide on it, copy across volumes | §2.2.1, measured in §12.9 (bun leaves a 0-byte `-wal`, so the assertion is "absent or empty"). |
| 4 | `generateDueScheduled` on every web page load counts as a user change | Marked ambient at `store-hydration.tsx:53`. The origin crosses `/api/mutate` in the body, accepted only for `AMBIENT_CAPABLE` actions. Only actions that changed rows (`total_changes()`) count (§7.2). |
| 5 | A round trip warns every time | A never-reset count per instance, with `lineage` carrying how much of every other timeline the file contains. The verdict checks that the pack contains at least as much of every timeline (§7.1, §7.4). A–I′ are re-walked and simulated (§12.12). |
| 6 | The byte-equal dump: Swift escapes `/`, and JS loses integers above 2^53 | Text as UTF-8 hex, integers read losslessly (`safeIntegers` or BigInt; Int64 in Swift), REALs as bits (§5.3, §12.11). |
| note | "On any path" was overstated | §1.6 and §2.6 list the `"1"` packs that still reach old builds: kept copies packed by an old build, and old builds' exports of a lowered file. |
| note | The recovery open checkpoints; `SQLITE_BUSY` | Both stated, with `busy_timeout` 5 s and a `Busy` probe state (§2.1.1). |
| note | `-journal` in the sidecar lists | §2.2.2, every list on both engines. |
| note | Every class that isn't admitted exports as `"2"` | §1.6. |
| note | CloudKit replay goes uncounted | Noted in §7.2. The coordinator records it on #861. |
| note | Restore the round-1 additions to Q1 and Q7 | Q1: amend D6's wording, once the owner confirms. Q7: open the stuck file on the web first. |

### Round 3

No blocker. Option B holds: only GRDB 7.11.0 was ever pinned, with the same 17
ids. The balance recompute is identical on both engines, the dump format works,
and the swap order is sound.

| # | finding | resolution |
|---|---|---|
| 1 | NULL poisons the lineage; it warned on 6 of 6 rounds | No NULL anywhere. An existing file starts a fresh timeline at 0, with a one-time `history_unknown` flag read only by its own next verdict. A lowered return ends the timeline at the `2^53` sentinel, with rule 5 for an ended timeline the pack doesn't hold (§7.1, §7.4, §2.6.2 step 6). Every example is re-walked, G included, and simulated: 22 of 22 pass (§12.12). |
| 2 | The 256-entry cap: 272 of 272 round trips warn once it is full | The cap is dropped. 400 round trips give 0 spurious warnings and 34 KB of lineage. Age eviction with a recorded cut-off is noted as the future fix, if size ever matters. |
| 3 | "Held" strands data | Hold only on problems new since `db_metadata.last_audit`, which is recorded by every new-build audit and by the staged audit of every import, Force import included. "Upgrade anyway" keeps a copy first (§2.6.2 steps 4–5). Q12(c) is updated. |
| 4 | Option A's second safeguard disarms at `B` | It checks only an owner-kept list of installable builds, `contract/installable-ios-builds.json` (§2.6.1). The line is added to Q13. It is moot under Option B. |
| 5 | Re-converge gaps | It also rebuilds FTS and re-runs `pending_kind`. A non-empty brought-back table is reported as an audit problem. `sqlite_%` objects and FTS shadows are excluded. The difference from §6.5's "nothing is dropped" is explained (§2.6.2 step 1). |
| note | Shared timelines (OS restore, copied folders, VM snapshots) | Documented as a limitation in §7.1, with the host-stamp mitigation and what it doesn't cover. |
| note | `total_changes()` overcounts | Measured around the handler alone, outside `rollBudgetsIfDue` and `bumpUpdated`. Overcounting is the safe direction (§7.2). |
| note | The web ambient allowlist | `setExchangeRate` is dropped: `AMBIENT_CAPABLE = ['generateDueScheduled']`. |
| note | The swap | Attachments are copied onto the live volume before the DB rename, the directory is fsynced after the renames, and `_db`, `_swap` and `_writeChain` move to `globalThis` (§2.2.1, items 4–5). |
| note | The text dump | Text comes from SQL `hex(col)` (§5.3). |
| note | §2.2.2's claim | Softened: the outcome is undefined, so the swap removes the journal. |

### Round 4

No blocker. The overwrite model held in every case the reviewer simulated
independently (`vecsim4.py`): two lowered returns, a pre-visit restore,
ping-pong and case G. The `2^53` sentinel is exact. Growth is about 300 KB
after ten years of daily round trips.

| # | finding | resolution |
|---|---|---|
| 1 | A held ledger is held for one launch only | `last_audit` is written only when the audit doesn't hold. A held ledger stays held on every launch until "Upgrade anyway", a replacement or an update. The re-converge and re-derive writes are stated as the one exception to §2.3's "never written" (§2.6.2 steps 4–5, §2.3). |
| 2 | The byte-equal dump can't match as specified | Only shared tables plus the listed `db_metadata` columns are dumped, never `app_version` or `grdb_migrations`. The comparison starts from each engine's post-frozen state, cross-applied. `now` and `instanceId` are passed in, JSON columns are canonical, and the corpus's pending rows are dated before 2000 or after 2090 (§5.3). |
| 3 | A web import of a lowered pack skips the recovery | §2.6.3: on both engines, an import whose staged copy probes as `lowered` runs §2.6.2 steps 1–3 on the staged copy, feeding the audit gate, with no hold and no notice. The timeline isn't ended, because the import renews `instance_id`. iOS `stage` uses this import variant. |
| 4 | The web's safety copies get pruned | Named `*.kept.finch.bak` and skipped by `pruneBackups` (§2.3). Open question 11 now covers both engines. |
| note | `last_audit` from the full list | Built from `auditLedger`'s whole result, never `getCachedAudit`'s first 50 (§2.6.2 step 4). |
| note | The age-eviction fallback | Dropped. About 300 KB in ten years doesn't justify storing a date per entry (§7.1). |
| note | The sentinel widens the shared-timeline limitation | One paragraph in §7.1. |
| note | A crash between the web renames | A completion marker `finch.swap` that `open()` settles before `probe` (roll back, or finish), plus fsync of each receipt file. iOS `atomicSwap`'s same gap is noted as out of scope (§2.2.1). |
| note | Preference writes | They count as user changes. Open question 16 (minor) asks the owner to confirm (§7.2). |
| note | Name-matched objects with different SQL | Dropped and recreated by the re-converge, instead of aborting (§2.6.2 step 1). |
| note | Q12 wording | "Upgrade anyway (risky)" removed from the alternatives, and "the next import asks" is now "an import of a pack made before the return asks". Q13 and Q15 are unchanged. |

### Round 5

The round-4 fixes are confirmed: `.kept.finch.bak` stays listed and
restorable, the `finch.swap` rules cover every crash point in a swap, and
cross-applying both engines' steps to both post-frozen states is sound. One
older finding was missed in rounds 3–4.

| # | finding | resolution |
|---|---|---|
| 1 | The lowered recovery aborts whenever an upgrade is waiting: it re-converged against this build's schema before the waiting steps had run | Re-converge against `shapeAt(contract_version)`, which is `baseline.sql` plus the steps up to the file's own version. Each engine builds it in memory from the `BaselineSchema` and `ContractSteps` it already ships. The generator emits `CONTRACT_SHAPE_SHA256[v]` per version, with a test on each engine (§4.2 check 5). When `contract_version` is above the build, the re-converge is skipped and `lowered` is left for a newer build. The re-derive statements must stay valid at every shape from `B`. §2.6.2, §2.6.3 and Example 4 are updated, and Example 4 is walked again with a waiting step. |
| 2 | The order in §2.6.3 | Re-converge and re-derive → waiting steps → one audit that both gates the import and is written as `last_audit`. §7.5's order is rewritten to match. |
| note | The backup throttle and `pruneBackups` | Both ignore `.kept.` names (§2.3). |
| note | `finch.swap` clean-up | `attachments.old` is deleted before the marker. Leftover `.incoming`/`.old` items are cleared at the start of each swap. The rollback restores `.old` only when the live `attachments` is absent. A crash-point table covers every step (§2.2.1). |
| note | The iOS post-frozen state | Committed, produced by a Swift tool, with its freshness check post-merge on macOS only (§5.3, §11 step 4). |
| note | Example 4 step 4 | "Change count becomes unknown" is replaced by the `2^53` sentinel ending (Example 4, step 5). |

Q12, Q13 and Q15 are unchanged. Finding 1 changes when the recovery succeeds,
not what the user sees.

### Round 6

No blocker. Both round-5 findings are fixed, and the crash-point table is
correct row by row. Two findings came out of the `shapeAt` fix.

| # | finding | resolution |
|---|---|---|
| 1 | The in-memory `shapeAt(v)` can differ from real upgraded files when a paired step branches on data or shape | A new rule (§5.1.1): a step's resulting shape depends only on its version. It is enforced by the era corpus after **every** step on both engines: the fingerprint equals `shapeAt(v)` with extras allowed, the re-derive SQL runs and dumps byte-equal, and recovery is a no-op. §6.5 now applies after every step. The harness ships in step 4, `B` must pass it in step 5, and every later step's issue carries it (§11). |
| 2 | The skip case reran steps 2, 3 and 6 on every launch, added a sentinel entry each time, and left a brought-back trigger live | The skip case now holds the ledger and writes nothing, until a build that knows the shape does the whole recovery once. On import it refuses, with the existing too-new message. "Already ended" is tested by a new step 0: on a fresh visit (`schema_version < contract_version`) it ends the timeline, restores the mirror and sets `db_metadata.lowered_pending = 1`, once. Later launches see only `lowered_pending` and never end the timeline again. A new visit lowers the mirror again and gets its own ending. A `lowered_handled = <schema_version seen>` marker can't tell a second visit from the first, because every old build writes the same `2026-10-19`. Example 4 is rewritten, and Example 4b is added. **Q12 gains case (d)**, because the skip case now shows the too-new screen. |
| note | §4.2's dependency claim | Corrected: check 5 imports `bun:sqlite`, the web runner and the paired steps. |
| note | The generator's step list | Built from `contract/steps/` directly, never from `contract.generated.ts`. |
| note | Split day | `contract/` can't regenerate in `finch-ios`. The generator runs only in `finch`, `Schema+Generated.swift` is synced, and `finch-ios` runs only the hash tests (§4.2). |

### Round 7

Nearly clean. Step 0, `lowered_pending` and the deviation from
`lowered_handled` are agreed.

| # | finding | resolution |
|---|---|---|
| 1 | Re-converge drops the legacy `transactions` family's indexes and triggers, so §5.1.1's "recovery is a no-op" fails on the legacy era file | The known extras are named once, in §6.5 and `contract/known-extras.json`: the four legacy/GRDB tables **plus every index and trigger on them**. Re-converge spares them (§2.6.2 step 1), and §5.1.1 check 1 uses the same list, so its "equivalently" holds. |
| note | Step 0 before step 6 | Step 0 ends the timeline only once `instance_id` and `lineage` exist. Before step 6 it only restores the mirror and sets the flag, and step 6's `history_unknown = 1` covers an earlier visit. |
| note | Where the per-era, per-version dumps live | Hashes go in `contract/fixtures/eras/manifest.json`, keyed by era, post-frozen engine and version. Only each era's final `.after.dump` is committed in full. |
| note | Drifted balances vs check 3 | The harness re-derives each era once at its starting version before taking the per-step states. A fixture whose drift is the point keeps an un-derived copy for the audit tests. |

### Round 8

| # | finding | resolution |
|---|---|---|
| 1 | §5.1.1's pre-step re-derive fails on 6 of 9 web eras (`no such column: pending_kind`) and hides `B` from damaged inputs | The re-derive no longer runs at the starting version. `B` and later steps run on the raw post-frozen state `R`, with their dumps, shape and count checks. A re-derived copy `D` is taken at that point and used only for check 3. The separate un-derived drift copy is dropped. §11's step-4 issue is updated to match. |
| optional | The known extras name tables, not objects | §6.5 and `contract/known-extras.json` now name the 12 indexes and 7 triggers from history, so an unlisted object on a legacy table is reported and dropped. Pre-double-entry tables beyond the four are noted, to be added by name if a real file has them. |

### Round 9

Both round-8 fixes are confirmed. The 12 older legacy tables stay off the
known-extras list: measured against old builds, no ledger today's finch accepts
can hold them. §6.5 records why.

| # | finding | resolution |
|---|---|---|
| 1 | An existing bug: web ledgers with per-ledger `counterparties` fail to open (`no such column: NEW.pending_kind`), on the web and when iOS imports them | Web, in step 3: on an existing file, `applySchema` moves **after** the frozen list. It isn't removed outright, because until `B` exists it is the only thing that creates objects added without a migration. Step 5 removes it, as planned. Fresh files are unchanged (§3.2, §4.4, §2.2). iOS, also in step 3: a fourth permitted frozen-step edit, `legacy_alter_table = ON` around the `counterparties-global` rename with the prior value restored; the GRDB id is unchanged (§3.2). A 2026-06-14-era per-ledger-merchants fixture joins step 3's tests and the §6.7 corpus. §1.4 now separates *admits* from *opens*, naming the fix it depends on. New owner question 17. |
