# The web resumes; the shared format comes first; the split waits (2026-12-14)

**Decision:** web development resumes in `frontend/`, as a desk companion to the
native app. Both apps keep working on **one ledger**, so the database format
becomes an explicit contract that `finch` owns. The contract is made safe inside
this repo first. Moving `ios/` into its own repo (`finch-ios`) is **deferred**
and will be decided about a month after the web resumes, using measured numbers.

This supersedes `2026-08-08-repo-structure-decision.md` (the web is no longer
frozen, and the split question is re-decided on new evidence) and
`2026-08-08-long-run-platform-separation.md` (its staged plan assumed a frozen
web oracle). Both are kept for their analysis. Work is tracked in issue #861.

## Why

The owner wants to develop the web version again. An exploration on 2026-12-14
(origin `b1b41e57`) measured how the two halves are coupled today:

- **The schemas have already drifted.** Both carry `2026-10-19T00:00:00Z`, but
  iOS adds `entries.group_id`, `entries.interledger_link_id`,
  `scheduled_templates.start_time`, and `'interledger'` in the `entries.kind`
  and `categories.system` CHECKs. iOS also has 7 migrations of its own, and they
  re-stamp the same version string, so the version no longer describes a file's
  shape.
- **Nothing checks the "byte-pinned" schema.** `SchemaTests` compares a Swift
  literal with itself. The fixture export is non-deterministic (random ids,
  `datetime('now')`, zip dates), and CI never diffs the committed fixtures, so a
  stale fixture goes unnoticed.
- **Backups cross both ways.** Both apps read and write the same `.finch` pack.
  The web would accept an iOS pack holding interledger rows it can't project;
  iOS has no newer-version check.
- **Cross-engine fixes are routine.** 23 of the 25 commits that touched
  `frontend/` since 2026-08-08 also touched `ios/`.

A split would not by itself help the web resume, and it would turn each
cross-engine fix (about 5 a month) into three PRs. All of the contract work
pays off in one repo. Hence: contract first, split decision later.

## Decisions

**Data**
1. One ledger, opened in both apps; a `.finch` backup from either opens in the other.
2. `finch` owns the database format, in a top-level `contract/` folder: the
   schema, the upgrade steps, the backup-format description, and the parity
   fixtures. iOS never changes the format without a `finch` change first (in one
   repo: the same commit).
3. Upgrade steps are plain SQL by default. When SQL can't express a step, it is a
   **paired** step, written in Swift and TypeScript under the same version and
   proven equal by a shared fixture. No data repair of shared data runs in only
   one app (an app without the repair can, for example, re-book dates).
4. iOS's GRDB migration list is frozen at the baseline. Frozen steps stamp a
   fixed baseline version, and no engine ever lowers a file's version.
5. iOS gets the schema as a generated Swift file, checked against
   `contract/schema.sql` by hash. The full schema only builds brand-new
   databases; existing files change only through upgrade steps.

**Versions**
6. Each file records `schema_version` and `min_reader_version`. An app refuses a
   file that needs a newer app (before running any upgrade, on import and on
   opening its own database) and opens it read-only with an "update the app"
   message. Every format change raises the minimum unless a fixture proves older
   apps are safe with it. Readers ship first: the checking build is on every
   device before any file needs it.
7. Nothing enters the shared format until both engines can read it.
8. Until the web supports iOS-only rows (interledger, grouped split purchases),
   it shows them but refuses to edit or delete them, bulk actions included.

**Testing**
9. Shared parity tests cover only what both engines implement. A ported feature
   isn't done until it has joined them. When the engines disagree, neither wins
   automatically.

**The two apps**
10. The web is a **desk companion**: bulk editing, imports, reports, admin. It
    ports native features only when needed, not by default.
11. Data moves by backup hand-off, with a warning before an import would
    overwrite changes made since the file was exported (export id + change
    counter). Automatic sync is deferred; iCloud sync stays hidden until it
    carries a protocol version.
12. Each app owns its own translations, after a one-time copy of the 34 zh
    strings iOS still takes from `frontend/messages/`.

## Order of work (issue #861)

0. Present-day risks: the iOS "reinstall" error text; hide the iCloud switch;
   the web locks iOS-only rows.
1. This doc, and the freeze notes lifted. Web feature work can start.
2. Deterministic fixture export, and a freshness check on every PR.

**Design gate:** one reviewed design for the version fields, stamping,
`contract/` layout, the baseline upgrade and the overwrite warning. It files the
build issues for steps 3–7.

3. Version checks, shipped and installed first.
4. `contract/` folder, generated Swift schema, stamping rules.
5. Baseline upgrade (paired, explicit pragmas, row counts checked, tested on
   every backup era), plus web read support for iOS-only rows.
6. Overwrite warning on import.
7. Translation copy.

A scratch-DB review of the `entries` rebuild cascade-deleted postings or left
dangling references unless `foreign_keys` was OFF and `legacy_alter_table` was
ON, and the web's SQL-list runner swallows "no such column". Step 5 must
account for both.

## The split, if it goes ahead

Decide about a month after step 1 lands, by counting the PRs that touched both
engines and whether one repo slowed the work. If yes, split day is already
decided:

- `finch-ios` is public. History via `git filter-repo` (`ios/` and
  `plans/ios-macos/`, about 891 commits), with `(#NNN)` rewritten to
  `juchengquan/finch#NNN`. Its trunk is `main`.
- Its copy of `contract/` is refreshed by a hand-run sync script in `finch`
  (which can also sync from a local checkout). Its CI fails on a manifest
  mismatch and warns when the copy is behind `finch`.
- The generator (`contract/tools/generate.ts`) runs only in `finch`: its shape
  hashes come from the web's contract runner, which `finch-ios` won't have. The
  sync script carries the generated `Schema+Generated.swift` along with
  `contract/`, and `finch-ios` runs only the hash tests, never the generator
  (plans/2026-12-15-contract-and-versions-design.md §4.2).
- Branches carried over: `fix/ios-list-card-radius`,
  `feat/ios-type-control-glass`, `feat/ios-fab-settings`,
  `exp/ios26-shadow-lab`. All others stay in `finch`.
- Docs follow their side. `database_design_en.md` stays in `finch`;
  `MASTER_PLAN.md` is split; `plans/done/PACK_FORMAT_PLAN.md` goes to `contract/`.
- The iOS skills and notes move with fixed paths, and the skills get committed.
- Open iOS-only issues move; two-engine bugs (for example #758) stay in `finch`.
- In `finch`: make `feat/frontend` the default branch, remove the one-commit
  `main`, rename `feat/frontend` to `main`. Add a web-only required check before
  removing the iOS one.
- Once `finch-ios`'s first CI run is green, `ios/` in `finch` is replaced by a
  "moved to finch-ios" note.
