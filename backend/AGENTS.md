# The server

`api/` has the route handlers, `db/` the ledger, `rates/` the exchange rates it fetches, `report/` the PDF, `server/` the program that serves them. Install, check and build from `frontend/`; `bun test` here runs this folder's tests. A test that also needs the screens' code is in `frontend/lib/both-sides/`.

## The program

`server/main.ts` serves the API: Node, better-sqlite3, no Next.js (#1070). It serves one ledger, on 127.0.0.1 only, and holds it exclusively while it runs - another finch, the `sqlite3` command or any other program finds it locked. The web app has no routes of its own: `bun dev` starts both and passes `/api` on, and in production Tailscale Serve sends `/finch/api` here (`frontend/README.md`).

    bun run build                              # bundles it: dist/main.js and its source map (git ignores dist/)
    FINCH_DB_DIR=<folder> node dist/main.js     # FINCH_PORT=3001 by default

- `FINCH_DB_DIR` is required: the program exits rather than make a ledger elsewhere.
- A ledger another program has open: it says so and exits. A ledger finch refuses to open: it stays up, and `GET /api/health` says why (version, API version, the ledger's state; no ledger data).
- On SIGTERM or SIGINT it stops listening, refuses what waits for the ledger (`error.shuttingDown`), finishes the request in progress, closes the ledger and exits 0. A second signal exits at once. It waits for that request at most 25 seconds (`STOP_LIMIT_MS` in `server/main.ts`): launchd kills at 30, and a request cut off mid-write is what the next open recovers.
- `server/router.ts` matches a request to its route, behind the checks of `api-guard.ts`; a new route in `api/` goes in its list too. `server/answers.test.ts` holds what the program answers, request by request; `server/mounts.test.ts` how it is reached through Tailscale Serve, played by `server/serve-proxy.fixtures.ts`; `frontend/lib/both-programs.test.ts` runs it beside the built web app.
- The settings are read here, not in the web app: `FINCH_DB_DIR`, `FINCH_PORT`, `FINCH_ALLOWED_HOSTS`, `FINCH_FETCH_RATES`, `FINCH_IMPORT_MAX_MB`, `FINCH_ATTACHMENT_MAX_BYTES`.

## DB layer (post-refactor, 2026-06)

The `backend/db/` directory is organized in three layers:

- `core/` — the DB engine. Plain DB access: driver, schema, entries (posting logic + auditLedger), entries-schema, repo (Exec/Row types), seed, server (Node/Bun open/close + getCachedAudit), paths, sealed-entry, checksum, pack, test-utils. No business logic. No knowledge of any specific domain. The `I18nError` class itself lives in `shared/i18n-error.ts` — the wire-format helpers (`fromWireError`, `toWireError`) used by the server route also live there, not in `core/`.

- `domain/` — per-domain slices. One folder per first-class domain: `accounts/`, `accountGroups/`, `transactions/`, `budgets/`, `budgetGroups/`, `categories/`, `counterparties/`, `tags/`, `rules/`, `scheduled/`, `transfers/`, `holdings/`, `attachments/`, `ledgers/` (14 total). Each folder contains `queries.ts` (read + write SQL), `types.ts` (only the shapes no screen uses; the rest is in `shared/types/<x>.ts`), `errors.ts` (I18nError code constants), `mutations.ts` (per-action handlers as a `handlers` map — present in every domain except `attachments/` and `budgetGroups/`, which are queries-only), and `*.test.ts` files. `_shared/` and `_app/` are escape hatches for cross-cutting code. The args of every action are in `shared/api/actions.ts`. Note: `accountGroups/` and `budgetGroups/` are first-class domains, not merged into `accounts/` / `budgets/`. `accountGroups/` has its own `queries.ts` and `mutations.ts`; `budgetGroups/` is queries-only — its 3 group actions live in `budgets/mutations.ts`.

- `mutate.ts` — the thin dispatch layer (53 lines). Imports per-domain `handlers` maps and routes `applyMutation(exec, action, args)` to the right handler. The only file that knows about all 74 actions.

Layer rules (enforced by ESLint `no-restricted-imports`):
- `core/*` cannot import from `domain/*`.
- `domain/<x>/` can only import from same-domain, `core/*`, `domain/_shared/`, `domain/_app/`, and the items re-exported from `domain/<x>/_deps.ts` (not yet created; 5 known cross-domain deps currently use direct `queries` imports: `accountGroups → accounts`, `transactions → attachments`, `budgets → budgetGroups`, `rules → counterparties`, `scheduled → counterparties`).
- The route layer (`backend/api/mutate/route.ts`) calls `applyMutation`; it does not import from per-domain files.
- The API is described in `shared/api/`: every route's request, answer, headers and errors (`index.ts`), the args of every action (`actions.ts`), and the version (`version.ts`, with when to raise it). A route returns `ApiAnswer<'GET /api/…'>` (`backend/api-route.ts`), the screens ask with `callApi('GET /api/…')` (`frontend/lib/api-client.ts`, the only file of theirs that fetches). Change the description first; `tsc` and `frontend/lib/api-routes.test.ts` find the rest.
- The route handlers and `backend/`'s other files read SQL from `backend/db/domain/<x>/queries`; they do not import from `backend/db/domain/<x>/mutations`.
- `backend/` imports nothing from `frontend/`, types included, and only packages its own `package.json` has. What both sides use is in `shared/` (`@/shared/...`), which imports only itself. `frontend/lib/boundary.test.ts` holds this.

See `backend/db-architecture.md` for the full layout + a worked example (adding a new action to the `tags` domain).
