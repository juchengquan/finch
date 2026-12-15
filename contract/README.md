# contract/: the shared database format

Both finch apps read and write the same ledger file. This folder is the one
description of that file they both follow. The full design is
`plans/2026-12-15-contract-and-versions-design.md`; these are its rules, short.

| file | what it is |
|---|---|
| `schema.sql` | The DDL of a **brand-new** ledger, and nothing else. Every statement is `CREATE … IF NOT EXISTS`; no `PRAGMA`, no backticks. |
| `baseline.sql` | `schema.sql` as it stands when the first step (`B`, the baseline upgrade) merges, then **never edited**. Its sha256 is pinned in `versions.json`. Until that step exists the two files are identical. |
| `versions.json` | `frozen_version` (the last version before the contract), `baseline_version` (null until `B`), `baseline_sha256`. |
| `steps/<YYYYMMDDTHHMMSSZ>/` | One contract step each; see `steps/README.md`. None yet. |
| `known-extras.json` | Objects a ledger may carry beyond the shape, by name (design §6.5). |
| `pack-format.md` | The `.finch` pack format. |
| `fixtures/` | Test vectors both apps run, and the era corpus (`fixtures/eras/`). |
| `tools/generate.ts` | The generator. |

## Change the schema

Never edit an app's copy. Edit `contract/`, then from the repo root:

```bash
bun contract/tools/generate.ts           # writes both generated copies
bun contract/tools/generate.ts --check   # what CI runs (the `guards` job, ci-local.sh)
```

It writes `ios/FinchCore/Sources/FinchCore/Storage/Schema+Generated.swift` and
`frontend/lib/db/core/contract.generated.ts`. Each app tests the hashes in its
copy, so a hand edit fails. The generator builds its step list from `steps/`
and never reads its own output.

An existing ledger changes **only** through a step. Until the first step,
`schema.sql` must equal `baseline.sql`.

The web still creates fresh ledgers from its own `SCHEMA` (`schema.ts`) until
the baseline upgrade; `contract-ddl-guard.test.ts` allows it to differ from
`schema.sql` only by the three columns and two CHECKs iOS has and the web
doesn't write yet.

## The era corpus and the per-step harness

`fixtures/eras/` holds a ledger from every web schema version since the
double-entry cutover, each made by that version's own code, plus what each
app's frozen migrations make of it. Every step must keep the rules of design
§5.1.1 on every era, on both apps, and both apps' dumps must be byte-equal
(`fixtures/eras/manifest.json`). To regenerate:

```bash
cd frontend && bun scripts/make-contract-eras.ts        # only to add an era
cd ios && swift run contract-eras                        # the iOS post-frozen copies (macOS)
cd frontend && bun scripts/write-contract-fixtures.ts    # web post-frozen copies, dumps, manifest
```

`swift run contract-eras --check` (post-merge CI and `ci-local.sh`) fails when
a committed iOS post-frozen copy is stale; `bun test lib` fails on everything
else.

## After split day

The generator runs only in `finch`: computing the shape hashes needs the web's
contract runner. `finch-ios` receives `contract/` and the generated
`Schema+Generated.swift` through the sync script, and runs only the hash tests.
