<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## DB layer (post-refactor, 2026-06)

The `frontend/lib/db/` directory is organized in three layers:

- `core/` — the DB engine. Plain DB access: driver, schema, entries (posting logic + auditLedger), entries-schema, repo (Exec/Row types), seed, server (Node/Bun open/close + getCachedAudit), paths, sealed-entry, checksum, pack, test-utils. No business logic. No knowledge of any specific domain. The `I18nError` class itself lives in `shared/i18n-error.ts` — the wire-format helpers (`fromWireError`, `toWireError`) used by the server route also live there, not in `core/`.

- `domain/` — per-domain slices. One folder per first-class domain: `accounts/`, `accountGroups/`, `transactions/`, `budgets/`, `budgetGroups/`, `categories/`, `counterparties/`, `tags/`, `rules/`, `scheduled/`, `transfers/`, `holdings/`, `attachments/`, `ledgers/` (14 total). Each folder contains `queries.ts` (read + write SQL), `types.ts` (only the shapes no screen uses; the rest is in `shared/types/<x>.ts`), `errors.ts` (I18nError code constants), `mutations.ts` (per-action handlers as a `handlers` map — present in every domain except `attachments/` and `budgetGroups/`, which are queries-only), and `*.test.ts` files. `_shared/` and `_app/` are escape hatches for cross-cutting code. The args of every action are in `shared/api/actions.ts`. Note: `accountGroups/` and `budgetGroups/` are first-class domains, not merged into `accounts/` / `budgets/`. `accountGroups/` has its own `queries.ts` and `mutations.ts`; `budgetGroups/` is queries-only — its 3 group actions live in `budgets/mutations.ts`.

- `mutate.ts` — the thin dispatch layer (53 lines). Imports per-domain `handlers` maps and routes `applyMutation(exec, action, args)` to the right handler. The only file that knows about all 74 actions.

Layer rules (enforced by ESLint `no-restricted-imports`):
- `core/*` cannot import from `domain/*`.
- `domain/<x>/` can only import from same-domain, `core/*`, `domain/_shared/`, `domain/_app/`, and the items re-exported from `domain/<x>/_deps.ts` (not yet created; 5 known cross-domain deps currently use direct `queries` imports: `accountGroups → accounts`, `transactions → attachments`, `budgets → budgetGroups`, `rules → counterparties`, `scheduled → counterparties`).
- The route layer (`app/api/mutate/route.ts`) calls `applyMutation`; it does not import from per-domain files.
- The API is described in `shared/api/`: every route's request, answer, headers and errors (`index.ts`), the args of every action (`actions.ts`), and the version (`version.ts`, with when to raise it). A route returns `ApiAnswer<'GET /api/…'>` (`lib/api-route.ts`), the screens ask with `callApi('GET /api/…')` (`lib/api-client.ts`, the only file of theirs that fetches). Change the description first; `tsc` and `lib/api-routes.test.ts` find the rest.
- The route handlers and the server's own `lib/` files read SQL from `lib/db/domain/<x>/queries`; they do not import from `lib/db/domain/<x>/mutations`.
- The screens (pages, `components/`, `lib/store/` and the `lib/` files they use) import nothing from `lib/db/` or `app/api/`, and the server nothing from the screens, types included. What both use is in `shared/` (`@/shared/...`), which imports only itself. `lib/boundary.test.ts` holds this.

See `frontend/db-architecture.md` for the full layout + a worked example (adding a new action to the `tags` domain).

## UI layer (post-refactor, 2026-06)

The `frontend/components/` directory is organized in three layers:

- `ui/` — generic primitives. 10 shadcn wrappers (the original `npx shadcn` output) + 12 promoted primitives (chips, badges, headers). All kebab-case. New primitives are added here.
- `components/<X>.tsx` — feature components (PageShell, DesktopShell, MobileShell, command-palette, add-expense-form, etc.). Kebab-case by default; PascalCase only via the allow-list in `scripts/check-component-filenames.sh` (currently 4 entries — PageShell.tsx, primitives.tsx, DesktopShell.tsx, MobileShell.tsx).
- `icons.tsx` — the typed lucide barrel. Sole entry point for lucide icons. Consumers import from `@/components/icons`, not `lucide-react` directly.

Layer rules (enforced by code review; the CI script enforces filenames only):
- `components/ui/*` is pure primitives — no business logic, no data fetching. The shadcn wrappers are thin wrappers; the promoted primitives are similarly focused.
- `components/<X>.tsx` is feature components — they compose primitives, fetch data, render pages.
- `app/<page>.tsx` is the page itself — imports from `components/*` and `lib/*`.

Renames that landed in the 4-PR refactor:
- `components/PageShell.tsx` is a 30-line dispatcher (was 366 lines; PR 3 split it into DesktopShell + MobileShell).
- 5 `*-sheet.tsx` files renamed to `*-dialog.tsx` (they all use shadcn `Dialog`, not a real bottom-sheet).

See `frontend/ui-architecture.md` for the full layout, the per-file convention, the layer rules table, the icon pattern, and a worked example (adding a new `components/ui/` primitive).

# The web is active again (2026-12-14)

The web app is a desk companion to the native app: build what a big screen does
well (bulk editing, imports, reports, admin), and port native features only when
needed. Both apps work on one ledger, so `lib/db/`, `scripts/export-fixtures.ts`
and their tests stay shared with the native app (now in
`juchengquan/finch-ios`): a change iOS must follow lands in both repositories,
carried over by `contract/tools/sync-ios.ts`, and the database shape changes
only through the contract process. Rows only iOS creates (interledger
transfers, grouped split purchases) are read-only on the web until it supports
them. See root `CLAUDE.md` and `plans/2026-12-14-web-resumes-contract-first.md`.
