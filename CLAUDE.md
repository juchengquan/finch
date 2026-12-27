# CLAUDE.md

Guidance for Claude Code in this repository.

## What finch is

finch is a personal-finance **ledger**: a double-entry SQLite model of accounts,
transactions, budgets, categories, counterparties, tags, transfers, scheduled items,
holdings, FX rates, and multiple ledgers (each with a per-ledger display currency).
Domain model: `plans/database_design_en.md`.

One domain, two apps, two repositories since 2026-12-20:

- **Web app — `frontend/`, `backend/` and `shared/`** (this repo) — Next.js 16 / React 19 / TypeScript
  (App Router), file-backed SQLite as source of truth. The desk companion:
  big-screen strengths (bulk editing, imports, reports, admin). Documented below
  (+ `frontend/AGENTS.md`, `backend/AGENTS.md`, `frontend/README.md`).
- **Native app — [juchengquan/finch-ios](https://github.com/juchengquan/finch-ios)** —
  SwiftUI/UIKit app (iOS · iPadOS · macOS · watchOS · Widget · Share) over the
  `FinchCore` Swift engine. Its own guide is that repository's `CLAUDE.md`.

Both apps work on **one ledger**: a `.finch` backup from either must open in the
other. What they share lives here in `contract/` (the DDL, upgrade steps, versions,
era corpus) and in `backend/db/` (schema + engine). Never change the database
shape outside the contract process (`plans/2026-12-14-web-resumes-contract-first.md`,
tracked in #861). Until the web supports them, rows only iOS creates (interledger
transfers, grouped split purchases) are read-only on the web.

`plans/` holds design docs, not code: `MASTER_PLAN.md` (design-vs-implementation
roadmap), `plans/ios-macos/` (native specs, historical since the split; entry
`IOS_MACOS_INDEX.md`), `frontend_design/` (web prototype). `ios/` holds only a
pointer README now.

---

Everything below covers the **web app**; all commands run from `frontend/`, and a path that
doesn't start with `backend/`, `shared/` or `contract/` is in `frontend/`. The three folders are
one bun workspace: packages are installed once, in `node_modules/` at the repository root.
Server API: 18 `route.ts` files under `backend/api/`, served by the backend, a program of its own
(`backend/server/`), and not by Next.js; described in `shared/api/index.ts` with the
API's version (`shared/api/version.ts` says when it goes up) — `/api/mutate` (write), `/api/state` (read),
`/api/accounts`, `/api/attachments`, `/api/backups`, `/api/db-info`, `/api/export`,
`/api/import`, `/api/restore-backup`. The client store hydrates from `/api/state` and
patches locally after every `/api/mutate`.

## Commands (from `frontend/`; Bun — `bun.lock` at the root)

```bash
bun install
bun dev                  # the backend, and the dev server at http://localhost:3000
bun run build            # production build of the web app
bun run check:build      # the same, and fails if the server's code got into it
bun run lint             # eslint over all three folders (eslint.config.mjs at the root)
bun run typecheck        # tsc --noEmit, in all three
bun run test             # unit tests (bun test runner), in lib/, shared/ and backend/
```

Single test file: `bun test lib/insights.test.ts`, or `cd backend && bun test db/pack.test.ts`:
run it from the folder it is in. CI mirrors these in
`.github/workflows/ci.yml`.

finch is two programs since #1071. `cd backend && bun run build` bundles the backend to
`backend/dist/main.js`, and `FINCH_DB_DIR=<folder> node backend/dist/main.js` serves the
API on 127.0.0.1 (port 3001, or `FINCH_PORT`). It holds the ledger exclusively while it runs.
`backend/AGENTS.md` has the rest. `bun dev` starts it beside `next dev`, on `frontend/.data`
unless `FINCH_DB_DIR` names another folder, and passes `/api` on. In production Tailscale Serve
sends `/finch/api` to it and `/finch` to the web app (`frontend/README.md`).
The live app is these two programs since 2026-12-25 (launchd agents `local.finch-backend` and
`local.finch`). They run from `~/.local/share/finch`, not from a checkout, and the ledger is in
`~/.local/share/finch-data`: never open, move or edit it there. Install or update the live app only
when the owner says so, with `bun run service:update` from a checkout of the commit to install.
`service:try` is safe: it uses names, ports and a temporary home of its own.

## Critical: Next.js 16 ≠ your training data

Next.js 16 has breaking changes. Before writing routing/server code, read the relevant
guide in `node_modules/next/dist/docs/` (at the repository root) and heed deprecations (also in
`frontend/AGENTS.md`).

## Architecture

**Stack:** Tailwind v4 + **shadcn/ui** (`components/ui/*`), **zustand**, **lucide-react**
(via the typed barrel `components/icons.tsx`, ~45 re-exports), **next-themes**, **sonner**.
Fonts via `next/font` in `app/layout.tsx`.

**Routing & shell:** one route group `(main)/`; its layout renders
**`components/PageShell.tsx`** — a **single-render responsive shell** (content renders
once; chrome switches by CSS at `md`/768px: sidebar + top bar vs fixed bottom tabs).
The tabs are listed once, in `components/nav-tabs.ts`: the desktop sidebar has the
consumer sections plus a labeled "Ledger" group (pending, merchants, categories, tags,
rules); phones have five fixed tabs (Accounts, Budgets, Scheduled, Insights, Settings) and
a floating +, and reach the rest by tapping: Activity from Accounts, Pending from Activity,
the admin pages from Settings. Route groups don't affect
URLs. On detail routes (`/<section>/<id>`) the top bar derives a "Section › Name"
breadcrumb via `BREADCRUMB_SECTIONS` (accounts/budgets/transfers/recurring); on a phone
`ScreenHeader` shows a back button and the large title. Pages are mostly `'use client'`.
**Build pages from the shared pieces** (`TransactionRow`, `ListCard`, `GroupCard`,
`SectionHeader`, `ScreenHeader`, `PageBody`): see "Rows, cards and headers" in
`frontend/ui-architecture.md`.

**Two sides, one shared folder:** the server (`backend/`: `api/`, `db/`, `rates/`, `report/`)
and the screens (`frontend/`) import nothing from each other, types included. Only scripts and
tests in `frontend/` import `@/backend/…`; a
test of both sides is in `lib/both-sides/`. What both use is in `shared/`, always imported as `@/shared/…`: the rules
(rounding, currencies, splits, repeat dates, selectors) and, in `shared/types/`, the shapes of
rows, inputs and answers. `shared/` imports only itself: no Next.js, React or database driver.
`backend/` imports only packages its own `package.json` has.
`lib/boundary.test.ts` holds this (#1066), and `bun run check:build` looks for the server in the
web app's build.

**Data & state — three layers:**
1. **Static reference data** — `lib/data.ts` exports `MOCK` and `LEDGER` from
   `shared/data/*.json`, plus formatters. Read-only demo data: no page takes a name or a
   figure from it. Id → name lookups are `useLookups()` (`components/use-lookups.ts`), which
   read the store.
2. **Live state** — `lib/store/`: 14 per-domain zustand slices
   (`lib/store/<domain>/{state,actions}.ts`, wired in `lib/store/index.ts`), seeded from
   `shared/data/*.json` and hydrated on load from the server (`components/store-hydration.tsx`). Read via
   `useFinanceStore(...)`. Every mutation calls `syncMutation(...)` → POST `/api/mutate`;
   the server returns fresh projected state that replaces the slice. The store is a
   working model, **not** the source of truth.
3. **The SQLite DB** — `backend/db/*`, file-backed, authoritative
   (`FINCH_DB_DIR`/`FINCH_DB_FILE`; `bun dev` defaults to `./.data/finch.sqlite3`). Cross-runtime
   driver (`backend/db/core/driver.ts`): `better-sqlite3` under Node, `bun:sqlite` under Bun,
   same `Exec` shape. **WAL mode** (`synchronous=NORMAL`); no in-memory snapshot dance —
   **the file IS the live DB**. Export = `VACUUM INTO` tmp; import = close → swap file →
   reopen.

`shared/select.ts` holds the pure selectors (`categorySpend`, `accountBalance`,
`netWorthByMonth`, `budgetProgress`, …) — compute figures, don't store them.

**Money & currencies (easy to get wrong):** amounts are stored in the **active ledger's
base currency** — never print raw amounts.
- `useMoney()` (`components/use-money.ts`) → `fmt`/`short`, converting base → display
  currency. Use for store/MOCK amounts.
- `fmtNative`/`fmtNativeShort` (`lib/data.ts`) format an amount already in its own
  currency (e.g. FX rows) — no conversion.
- Active ledger: `useLedger()` (`components/ledger-provider.tsx`); display currency:
  `useCurrency()` (`components/currency-provider.tsx`) — **per-ledger** (DB-backed
  `displayCurrencyByLedger`, defaults to that ledger's base until set in Settings › Ledgers).

**Theming:** shadcn CSS variables in `app/globals.css` (flock's neutral surfaces, Geist and
corners, with finch's own accents), toggled by `next-themes`. `text-<accent>` classes resolve
to a readable shade of the accent, checked by `lib/theme-contrast.test.ts`. No `lib/theme.ts` / `styles/tokens.css`. Use semantic
Tailwind classes (`bg-card`, `text-muted-foreground`, `border-border`, `text-success`,
`text-warning`). `components/primitives.tsx` holds `Money` + the chart primitives (Sparkline,
MoneyChart, BarList, Ring, Sankey, CalendarHeatmap),
all reading the token variables.

**Provider order** (`app/layout.tsx`): `ThemeProvider` → `LedgerProvider` →
`StoreHydration` + `SqliteBackupProvider` → children + `Toaster`. (Display currency is
not a provider — `useCurrency()` derives it from `useLedger()` + the store.)

## Working across the two repositories

Since the split (2026-12-20) the native app builds from finch-ios, and finch owns
the shared format. The two are coupled at the COMMIT level: a change to
`contract/`, the generated Swift schema, or the web-exported fixtures must reach
finch-ios too.

```bash
bun contract/tools/sync-ios.ts <path to a finch-ios checkout>           # carry them over
bun contract/tools/sync-ios.ts <path to a finch-ios checkout> --status  # dry run; exit 1 if out of sync
```

The sync writes `contract/SYNCED.json` in the target (each file's sha256 and the
finch commit it came from); finch-ios's `scripts/check-sync.py` recomputes it and
fails on any local edit there. So change the format here first, never in finch-ios.

`git log --oneline -- contract/` gives that half's history. Sparse-checkout still
works if you want one area only (`git sparse-checkout set frontend backend shared contract plans`).

## Conventions

- Import aliases `@/backend/*` → `backend/`, `@/shared/*` → `shared/`, and in `frontend/`
  any other `@/*` → `frontend/`; TypeScript `strict` on.
- Customizing a shadcn component in `components/ui/*` is fine when it's the only
  consumer.

## Building issues

Issues are filed, built, merged and deployed through the `relay` skills (`file-issue`,
`build-issue`; from juchengquan/claude-osprey).

- **Base branch:** `main` (the trunk; it was called `feat/frontend` before the split).
- **Check:** `cd frontend && bun run check:build && bun run typecheck && bun run lint && bun run test && bun run test:driver:node`.
  The build comes first because one test runs the built web app beside the backend and
  skips without it (`frontend/lib/both-programs.test.ts`); CI builds before testing too.
  `check:build` is the build, plus the check that nothing of the server is in it.
  `bun run test` covers `lib/`, `shared/` and `backend/` (`bun test lib` alone misses the last two) and runs
  the driver suite over `bun:sqlite`; `test:driver:node` runs the same suite under Node over `better-sqlite3` (what production runs). For anything under
  `contract/` also `bun contract/tools/generate.ts --check` and `cd frontend && bun scripts/check-fixtures.ts`.
  Native changes are checked in finch-ios (`cd <finch-ios> && swift test`, or its `scripts/ci-local.sh`).
- **Quick check:** web: `cd frontend && bun run typecheck && bun test <changed test files>`
  (those in `backend/` or `shared/`: `bun test` from that folder)
- **Worktree setup:** `cd frontend && PATH=/opt/homebrew/bin:$PATH bun install --frozen-lockfile`
  (better-sqlite3 needs node on PATH)
- **Protected paths:** `~/_repository/finch`: the owner's own working tree, edited concurrently;
  never pull, check out, stash or reset there
- **Generated files:**
  - `contract/fixtures/parity` and `contract/fixtures/roundtrip`
    via `cd frontend && bun scripts/export-fixtures.ts` (then sync them to finch-ios)
  - `contract/generated/Schema+Generated.swift` and
    `backend/db/core/contract.generated.ts` via `bun contract/tools/generate.ts` (from
    `contract/`; never hand-edited, `--check` fails on drift)
  - the era fixtures under `contract/fixtures/eras/` via `cd <finch-ios> && swift run contract-eras`
    (its tool moved with the app), then `cd frontend && bun scripts/write-contract-fixtures.ts`
    (see `contract/README.md`)
  - the Xcode projects and `Localizable.xcstrings` are finch-ios's now (`xcodegen`,
    `bun run scripts/build-xcstrings.ts` there)
- **Must change together:**
  - `backend/db` and finch-ios's FinchCore, plus the parity fixtures (and the era fixtures when
    either app's frozen migrations change) — the native half lands in finch-ios, then
    `bun contract/tools/sync-ios.ts` carries the shared files over
  - `contract/` (schema, steps) and both generated copies, plus the era fixtures'
    `manifest.json` whenever a step is added or changed
  - `contract/schema.sql` (and its generated copies) and the web's fresh-ledger DDL:
    `backend/db/core/schema.ts` exports `SCHEMA = CONTRACT_SCHEMA_DDL`, and
    `backend/db/core/contract-ddl-guard.test.ts` holds the two byte-for-byte — there is
    no allowlist of differences. `backend/db/core/entries-schema.ts` is frozen history
    (replayed only by the frozen `MIGRATIONS` list and its own tests): never edit it; a
    shape change goes through `contract/` as a new step
- **Heavy areas:** `contract/`, `backend/db/core/schema.ts`,
  `backend/db/core/entries-schema.ts` (frozen history — do not edit), backup import/export
  (`backend/db/core/pack.ts`, `backend/db/core/server.ts`; the Swift half,
  `Pack.swift` and `FinchStore+ImportExport.swift`, is in finch-ios)
- **Hard rules:**
  > Never boot, shut down, erase or drive a simulator you did not create for this build. Name
  > yours `ios-finch-<issue number>` and shut it down when the build ends. Keep at most 6–8
  > simulators booted machine-wide.
  > Work only in your own worktree. Never pull, check out, stash or reset in
  > `~/_repository/finch`.
  > Never wait on or kill processes by script name (`pgrep`/`pkill ci-local`); other sessions
  > run the same scripts. Wait on your own PID.
  > Never touch a physical device or the owner's real ledger.
  > No `Co-Authored-By` trailer in commit messages.
- **Branch prefixes:** `feat`, `fix`, `refactor`, `docs`, `chore`, `test`, `i18n`, `ci`, `perf`
- **Review extras:**
  - when the PR adds or changes a migration, run it on copies of real backups and compare row counts before and after
  - when it changes user-visible iOS text, grep that the old key is gone from every catalog file
- **Max parallel builds:** 1; the owner raises it for a session when they want more
