# CLAUDE.md

Guidance for Claude Code in this repository.

## What finch is — one domain, two front-ends

finch is a personal-finance **ledger**: a double-entry SQLite model of accounts,
transactions, budgets, categories, counterparties, tags, transfers, scheduled items,
holdings, FX rates, and multiple ledgers (each with a per-ledger display currency).
Domain model: `plans/database_design_en.md`.

Two **independent front-ends** implement that model:

- **Native — `ios/`** — SwiftUI app (iOS · macOS · watchOS · Widget · Share) over the
  `FinchCore` Swift engine, kept at behavioral parity with the web DB. Full guide:
  **`ios/CLAUDE.md`**.
- **Web — `frontend/`** — Next.js 16 / React 19 / TypeScript (App Router), file-backed
  SQLite as source of truth. **Active again since 2026-12-14, as a desk companion**
  to the native app: big-screen strengths (bulk editing, imports, reports, admin),
  native features ported only when needed. Documented below (+ `frontend/AGENTS.md`,
  `frontend/README.md`).

Both apps work on **one ledger**: a `.finch` backup from either must open in the
other. So the web's `lib/db/` (schema + engine), `scripts/export-fixtures.ts` (writes
the iOS parity fixtures in-tree) and their tests stay **shared with iOS**: a change
there that iOS must follow lands on both engines in the same commit, and nothing
changes the database shape outside the contract process in
`plans/2026-12-14-web-resumes-contract-first.md` (tracked in #861). Until the web
supports them, rows only iOS creates (interledger transfers, grouped split
purchases) are read-only on the web.

`plans/` holds design docs, not code: `MASTER_PLAN.md` (design-vs-implementation roadmap),
`plans/ios-macos/` (native specs; entry `IOS_MACOS_INDEX.md`), `frontend_design/` (web
prototype). The `ios/` Xcode projects are **XcodeGen-generated and git-ignored**
(`xcodegen generate --spec project.yml,project-mac.yml`); build/test via `swift test`
(FinchCore) or the `FinchApp` scheme.

---

Everything below covers the **web app (`frontend/`)**; all commands run from `frontend/`.
Server API: 9 route groups under `app/api/` (12 `route.ts` files) — `/api/mutate` (write), `/api/state` (read),
`/api/accounts`, `/api/attachments`, `/api/backups`, `/api/db-info`, `/api/export`,
`/api/import`, `/api/restore-backup`. The client store hydrates from `/api/state` and
patches locally after every `/api/mutate`.

## Commands (from `frontend/`; Bun — `bun.lock`)

```bash
bun install
bun dev                  # dev server at http://localhost:3000
bun run build            # production build
bun run lint             # eslint (flat config, eslint.config.mjs)
bun run typecheck        # tsc --noEmit
bun test lib             # unit tests (bun test runner, lib/**/*.test.ts)
```

Single test file: `bun test lib/select.test.ts`. CI mirrors these in
`.github/workflows/ci.yml`.

## Critical: Next.js 16 ≠ your training data

Next.js 16 has breaking changes. Before writing routing/server code, read the relevant
guide in `frontend/node_modules/next/dist/docs/` and heed deprecations (also in
`frontend/AGENTS.md`).

## Architecture

**Stack:** Tailwind v4 + **shadcn/ui** (`components/ui/*`), **zustand**, **lucide-react**
(via the typed barrel `components/icons.tsx`, ~45 re-exports), **next-themes**, **sonner**.
Fonts via `next/font` in `app/layout.tsx`.

**Routing & shell:** one route group `(main)/`; its layout renders
**`components/PageShell.tsx`** — a **single-render responsive shell** (content renders
once; chrome switches by CSS at `md`/768px: sidebar + top bar vs fixed bottom tabs).
Consumer sections are the primary `tabs`; the ledger-admin pages (pending, transfers,
merchants, categories, tags, fx, system) are a labeled **`navGroups`** entry — desktop
sidebar only; reach them on mobile via ⌘K or in-content links. Route groups don't affect
URLs. On detail routes (`/<section>/<id>`) the top bar derives a "Section › Name"
breadcrumb via `BREADCRUMB_SECTIONS` (accounts/budgets/transfers/recurring); detail pages
mark their in-content breadcrumb `md:hidden`. Pages are mostly `'use client'`.

**Data & state — three layers:**
1. **Static reference data** — `lib/data.ts` exports `MOCK` and `LEDGER` from
   `data/*.json`, plus formatters. Read-only seed: only a fallback before the store
   loads. Id → name lookups are `useLookups()` (`components/use-lookups.ts`), which
   read the store.
2. **Live state** — `lib/store/`: 14 per-domain zustand slices
   (`lib/store/<domain>/{state,actions}.ts`, wired in `lib/store/index.ts`), seeded from
   `data/*.json` and hydrated on load from the server (`components/store-hydration.tsx`). Read via
   `useFinanceStore(...)`. Every mutation calls `syncMutation(...)` → POST `/api/mutate`;
   the server returns fresh projected state that replaces the slice. The store is a
   working model, **not** the source of truth.
3. **The SQLite DB** — `lib/db/*`, file-backed, authoritative
   (`FINCH_DB_DIR`/`FINCH_DB_FILE`, default `./.data/finch.sqlite3`). Cross-runtime
   driver (`lib/db/driver.ts`): `better-sqlite3` under Node, `bun:sqlite` under Bun,
   same `Exec` shape. **WAL mode** (`synchronous=NORMAL`); no in-memory snapshot dance —
   **the file IS the live DB**. Export = `VACUUM INTO` tmp; import = close → swap file →
   reopen.

`lib/select.ts` holds the pure selectors (`categorySpend`, `accountBalance`,
`netWorthByMonth`, `budgetProgress`, …) — compute figures, don't store them.

**Money & currencies (easy to get wrong):** amounts are stored in the **active ledger's
base currency** — never print raw amounts.
- `useMoney()` (`components/use-money.ts`) → `fmt`/`short`, converting base → display
  currency. Use for store/MOCK amounts.
- `fmtNative`/`fmtNativeShort` (`lib/data.ts`) format an amount already in its own
  currency (e.g. FX rows) — no conversion.
- Active ledger: `useLedger()` (`components/ledger-provider.tsx`); display currency:
  `useCurrency()` (`components/currency-provider.tsx`) — **per-ledger** (DB-backed
  `displayCurrencyByLedger`, defaults to that ledger's base until set in Settings › Ledger).

**Theming:** shadcn CSS variables in `app/globals.css` (light "warm editorial", dark
"noir"), toggled by `next-themes`. No `lib/theme.ts` / `styles/tokens.css`. Use semantic
Tailwind classes (`bg-card`, `text-muted-foreground`, `border-border`, `text-success`,
`text-warning`). `components/primitives.tsx` holds `Money` + the SVG chart primitives (Sparkline,
BarChart, AreaChart, Ring, Sankey, CalendarHeatmap),
all reading the token variables.

**Provider order** (`app/layout.tsx`): `ThemeProvider` → `LedgerProvider` →
`StoreHydration` + `SqliteBackupProvider` → children + `Toaster`. (Display currency is
not a provider — `useCurrency()` derives it from `useLedger()` + the store.)

## Working in one half of the repo

The two front-ends are parity-coupled at the COMMIT level (fixtures, schema pin),
so they live in one tree on one branch — components are
namespaced by DIRECTORY, deliberately not by branch or repo. Whether to move `ios/`
into its own repo is decided about a month after the web resumes, from measured
numbers (`plans/2026-12-14-web-resumes-contract-first.md`, which supersedes the
2026-08-08 analysis). To keep the other half out of view:

```bash
git sparse-checkout set ios plans          # native-only working tree
git sparse-checkout set frontend plans     # web-only working tree
git sparse-checkout disable                # full tree again
git log --oneline -- ios/                  # one half's history
```

Don't use sparse-checkout in the shared main checkout while ci-local runs there —
fixture export and the fixture check need both halves present.

## Conventions

- Import alias `@/*` → `frontend/` root; TypeScript `strict` on.
- Customizing a shadcn component in `components/ui/*` is fine when it's the only
  consumer (e.g. `AccordionTrigger`'s `chevronSide` prop for the Accounts page).

## Building issues

Issues are filed, built, merged and deployed through the `relay` skills (`file-issue`,
`build-issue`; from juchengquan/claude-osprey).

- **Base branch:** `feat/frontend`. GitHub's default `main` is a one-commit stub; never branch from it or target it.
- **Check:** `ios/scripts/ci-local.sh --all` for any change under `ios/`; for web-only or docs-only
  changes, `cd frontend && bun run typecheck && bun run lint && bun test lib`
- **Quick check:** web: `cd frontend && bun run typecheck && bun test <changed test files>`;
  FinchCore: `cd ios && swift test`
- **Worktree setup:** `cd frontend && PATH=/opt/homebrew/bin:$PATH bun install --frozen-lockfile`
  (better-sqlite3 needs node on PATH)
- **Protected paths:** `~/_repository/finch`: the owner's own working tree, edited concurrently;
  never pull, check out, stash or reset there
- **Generated files:**
  - `ios/FinchApp/Sources/FinchShared/Resources/Localizable.xcstrings` via
    `bun run ios/scripts/build-xcstrings.ts`. Translations go in `ios/scripts/zh-manual.json`, and
    a removed translated key must be purged by hand from every catalog file.
  - `ios/FinchCore/Tests/ParityTests/Fixtures` and `ios/FinchApp/Tests/FinchAppTests/Fixtures`
    via `cd frontend && bun scripts/export-fixtures.ts`
  - the Xcode projects via `xcodegen generate --spec project.yml,project-mac.yml` (git-ignored)
  - `ios/FinchCore/Sources/FinchCore/Storage/Schema+Generated.swift` and
    `frontend/lib/db/core/contract.generated.ts` via `bun contract/tools/generate.ts` (from
    `contract/`; never hand-edited, `--check` fails on drift)
  - the era fixtures under `contract/fixtures/eras/` via `cd ios && swift run contract-eras`, then
    `cd frontend && bun scripts/write-contract-fixtures.ts` (see `contract/README.md`)
- **Must change together:**
  - `frontend/lib/db` and `ios/FinchCore`, plus the parity fixtures (and the era fixtures when
    either app's frozen migrations change)
  - `contract/` (schema, steps) and both generated copies, plus the era fixtures'
    `manifest.json` whenever a step is added or changed
  - `frontend/lib/db/core/schema.ts` + `frontend/lib/db/core/entries-schema.ts` and
    `contract/schema.sql` (`frontend/lib/db/core/contract-ddl-guard.test.ts` allows only its
    `ALLOWLIST` of iOS-only differences)
- **Heavy areas:** `contract/`, `ios/FinchCore/Sources/FinchCore/Storage/`,
  `frontend/lib/db/core/schema.ts`, `frontend/lib/db/core/entries-schema.ts`,
  backup import/export (`frontend/lib/db/core/pack.ts`, `frontend/lib/db/core/server.ts`, `Pack.swift`,
  `FinchStore+ImportExport.swift`)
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
