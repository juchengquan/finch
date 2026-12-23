# Finch

Personal finance tracker — multi-currency, multi-ledger, mobile-first with a responsive desktop shell.

## Stack

- **Next.js 16** (App Router, Turbopack) + **React 19**
- **TypeScript** (strict)
- **Tailwind CSS v4** + **shadcn/ui** (Base UI-based components)
- **zustand** for the client-side store
- **SQLite** as the server-side source of truth (`better-sqlite3` under Node, `bun:sqlite` under Bun, WAL mode, file-backed)
- **lucide-react** icons, **next-themes** (light/dark), **sonner** (toasts)
- **Bun** for package manager and test runner

## Getting started

```bash
bun install                # from this folder; the packages go to node_modules/ at the repository root
bun dev                    # http://localhost:3000
```

## Scripts

| Command | Purpose |
|---|---|
| `bun dev` | Start the dev server |
| `bun run build` | Production build |
| `bun run start` | Serve the production build (defaults to port 3000) |
| `bun run lint` | ESLint, over `frontend/`, `backend/` and `shared/` |
| `bun run typecheck` | `tsc --noEmit`, in the same three |
| `bun run test` | Unit tests (Bun test runner), in `lib/`, `shared/` and `backend/` |

## Architecture

```
app/
├── (main)/          # Consumer app — accounts, budgets, scheduled, insights, goals…
│   ├── layout.tsx   # Sidebar tabs + phone tab bar via PageShell
│   └── scheduled/   # Unified calendar + list for recurring bills, income, reminders
components/
├── PageShell.tsx     # Single responsive shell (sidebar≥768px / bottom tab on mobile)
├── primitives.tsx    # Money formatter, SVG charts
├── ui/               # shadcn/ui components
├── sqlite-backup-provider.tsx  # Settings → Database wiring (export / import / restore)
└── store-hydration.tsx  # Hydrates zustand store from server on load
lib/
├── store/            # per-domain zustand slices
├── data.ts           # Static reference data + money formatters
└── api-client.ts     # Client ↔ server state sync (fetch / mutate)
../backend/           # The server; Next.js serves it through app/api/ and proxy.ts
├── api/              # Route handlers
├── db/               # SQLite layer — schema, seed, queries, mutations, state projection
├── rates/            # Exchange rates the server fetches
└── report/           # The PDF report
../shared/            # What the server and the screens both use; imports only itself
├── api/              # The API described: routes, actions and their args, its version
├── data/, messages/  # Seed data; the texts, in English and Chinese
├── select.ts         # Pure selectors over transactions (balance, spend, forecast)
└── types/            # The shapes of rows, inputs and answers
```

### Data layers

1. **Static reference** (`shared/data/*.json` + `lib/data.ts`) — read-only seed: ledgers, accounts, categories, default scheduled templates. Used as the pre-hydration fallback for the client lookups.
2. **Server-side SQLite** (`backend/db/`) — the **source of truth**. File-backed at `FINCH_DB_DIR/FINCH_DB_FILE` (`./.data/finch.sqlite3` by default), WAL mode, opened by the runtime-detecting `backend/db/core/driver.ts` (`better-sqlite3` under Node, `bun:sqlite` under Bun). Mutations land via `/api/mutate` inside a `BEGIN`/`COMMIT` wrapper; reads via `/api/state`.
3. **Client store** (`lib/store/`) — the zustand store is a mirror of #2, populated by `components/store-hydration.tsx` on load and patched after every mutation. The store is the in-memory working model for the UI, not the durability boundary.

### Money & currencies

Amounts are stored in the active ledger's base currency. Use `useMoney()` to display (auto-converts to user's chosen display currency). Use `fmtNative()` / `fmtNativeShort()` from `lib/data.ts` for amounts already denominated in their own currency.

### Exchange rates, and what leaves the machine

About once a day, when finch is opened, the **server** (never the browser) gets the latest rates for the currencies that are on in Settings › Currencies & rates, and stores them in the ledger as the iOS app does (`backend/rates/`). These are the only outside calls finch's own code makes (Next.js has anonymous telemetry of its own; `NEXT_TELEMETRY_DISABLED=1` stops it). It asks three free services, in this order, each only when the ones before left a currency out or didn't answer:

| Service | Address | What the request holds |
|---|---|---|
| Frankfurter (central banks' rates) | `api.frankfurter.dev` | the currency codes that are on, e.g. `EUR,JPY` |
| open.er-api.com | `open.er-api.com` | nothing: it sends every currency |
| currency-api (fawazahmed0) | `cdn.jsdelivr.net` | nothing: it sends every currency |

No names, amounts, cookies or anything naming finch. Like any website, they see your network address.

- **Settings › Currencies & rates** has the switch (on by default) and "Refresh now". The switch, the time of the last update and the rates held back as too far from the last ones (until several fetched days agree) are in `<ledger file>.rates.json` beside the ledger, not in it: they belong to this server, and a restored backup doesn't change them.
- **`FINCH_FETCH_RATES=0`** turns every one of these calls off for good, "Refresh now" too. Set it where the server is started.
- A rate typed by hand is never replaced, past days are not filled in, and transactions already stored keep the rate they were booked at.

### DB layer

`backend/db/` is layered (`core/` → `domain/` → `mutate.ts`) with one folder per first-class domain. See `backend/db-architecture.md` for the full layout, the layer rules (enforced by ESLint), and a worked example for adding a new action.

### Ledger versions: never run an older build on a newer ledger

Every ledger records the oldest finch that can read it. Before the server opens its ledger, and before any import or restore, it checks that version and refuses a ledger it can't read correctly, without writing to it (`backend/db/core/version-probe.ts`; `plans/2026-12-15-contract-and-versions-design.md` §2). A refused live ledger isn't shown; it can still be exported as it is, and an import or restore replaces it only after keeping a copy, `finch-<stamp>.kept.finch.bak`, which backup retention never deletes. `/api/db-info`'s `readsUpTo` says which versions this build reads.

An import or restore that would lose changes the file doesn't have asks first: the server answers `409 error.importOverwrite.*` and changes nothing until the same request comes back with `confirmOverwrite` (design §7). Only the user's own changes count: `/api/mutate` accepts `origin: 'ambient'` only for `generateDueScheduled`, which the page load sends. Exchange rates the server fetches don't count either.

**Builds from before these checks can't refuse anything.** Don't deploy or run a build older than the newest one that has opened the ledger: an old build opens a newer ledger, can lower its recorded version, and can restore an old backup over newer data (design §2.6).

A new ledger is created from the shared schema, `contract/schema.sql`. An existing one is upgraded only by contract steps (`contract/steps/`): the first, the baseline upgrade, gives a web ledger the layout an iOS ledger already has. To see what the upgrade does to a backup before trusting it, run it on a copy: `bun scripts/upgrade-copy.ts <backup>` prints the row counts before and after, the checks, and the time it took. It never writes to the file you give it.

If an older build did open the ledger, the next current one recovers it before showing it (`backend/db/core/lowered-recovery.ts`; design §2.6.2): it removes what the old code brought back, recomputes balances and search, and checks the ledger against the last check on record. It then says so once. If the check found problems that weren't on record and an upgrade is waiting, it holds the ledger instead, with **Upgrade anyway**, which keeps a `.kept.` copy first.

## Remote access via Tailscale Serve

To expose the app at `https://your-hostname.ts.net/finch`:

```bash
# Production build (must use production — dev mode + basePath + Turbopack don't mix)
bun run build && bun run start

# Start Tailscale Serve (in another terminal)
tailscale serve --bg --set-path /finch http://127.0.0.1:3000
```

If other apps installed on an iPhone's home screen are served from the same host, give finch a port of its own: `tailscale serve --bg --https=8443 --set-path /finch http://127.0.0.1:3000`. On one address, closing and reopening one of them made iOS reload the others (seen 2026-12-23).

### Starting with the Mac

`bun run service:install` makes finch a launchd agent, `local.finch`: started at login, restarted if it exits, with its log in `~/Library/Logs/finch/`. It runs the build of the folder it is installed from. The first time, name the ledger's folder with `--data`; without it a Mac that has had no finch gets a new ledger.

To update, build the new version in another folder (a git worktree) while the old one runs, then install from there:

```bash
bun run build && bun run service:install
```

It keeps the ledger, the port and the `FINCH_*` settings of the agent before it; `--data`, `--port` and `FINCH_*` in the environment change them. A version that doesn't serve that ledger is taken back at once. It refuses to start while another server has the ledger open. Installing from the old folder is the way back later on, as long as the newer version hasn't upgraded the ledger: then the old one refuses it, and says so.

`bun run service:uninstall` removes the agent; the ledger stays.

### How it works

- `next.config.ts` sets `basePath: '/finch'` so Next.js prefixes all links and asset URLs.
- `proxy.ts` (Next.js proxy, formerly middleware) prepends `/finch` to requests where Tailscale stripped it, so routing works.
- Both are disabled in dev mode (`NODE_ENV === 'development'`) — dev runs bare at `localhost:3000`.

### Who can reach the API

There is no login, so `bun run start` listens on `127.0.0.1` only: this machine, and Tailscale Serve, which forwards to it. Start it that way, not with a bare `next start`, which listens on every network interface and lets anyone on your network read and change the ledger (`bun dev` does too). `-H 127.0.0.1` doesn't work behind Tailscale Serve: Next calls the machine `localhost`, takes the rewrite in `proxy.ts` for another server, and answers 500. So the script binds `localhost`, resolved to IPv4, where Tailscale connects.

What `proxy.ts` does stop is web pages using your browser to reach it: it refuses `/api` requests that other web pages could make through your browser (`backend/api-guard.ts`), in dev and production:

- **Writes need the `x-finch-request: 1` header.** The app's own fetches add it (`callApi` in `lib/api-client.ts`). Another site can't add a custom header without a CORS preflight, which the server never approves. Scripts that POST to the API (curl, etc.) must send it.
- **The `Host` must be one an outsider can't point at your machine** (DNS rebinding): an IP address, `localhost`, a single-label machine name, `*.local`, or `*.ts.net`. Reaching the app through any other name answers `403 Host not allowed` until you add it: `FINCH_ALLOWED_HOSTS=finch.example.com,.home.arpa` (a leading dot allows subdomains).

### A page that is older than the server

A page can stay open for days, on a phone's home screen above all, while finch is updated under it. So every request names the version of the API it was built for (`x-finch-api`) and every answer names the server's. A write that names another version is refused with `409 error.apiVersion` before its body is read, and the page says that finch was updated, with a button to reload it. Reads go on. A request that names no version is taken as it is: a script needs to send only `x-finch-request`. The notice's Reload can also be reached with Alt+R (or Ctrl/Cmd+Shift+R) from anywhere on the page, an open form's fields included (Tab stays inside a modal form).

`shared/api/version.ts` holds the version and says when it goes up: when an older page could save something wrong, not for every new field.

### Changing the path prefix

Set `NEXT_PUBLIC_BASE_PATH` and rebuild:

```bash
NEXT_PUBLIC_BASE_PATH=/myapp bun run build && bun run start
tailscale serve --bg --set-path /myapp http://127.0.0.1:3000
```

The default is `/finch`, defined once in `shared/base-path.ts`.

### Dev vs production

| Mode | Command | URL | basePath | Proxy |
|---|---|---|---|---|
| Dev | `bun dev` | `localhost:3000` | `''` | API checks only |
| Prod | `build && start` | `host.ts.net/finch` | `/finch` | API checks + prefix rewrite |

Run them on different ports to keep both available:

```bash
bun dev                          # :3000 — local development
bun run build && bun run start -p 3001  # :3001 — Tailscale remote
tailscale serve --bg --set-path /finch http://127.0.0.1:3001
```

## Theming

CSS variables in `app/globals.css` — light "warm editorial" / dark "noir". Toggle via theme control (next-themes). Finance-semantic tokens `--success` / `--warning` supplement the shadcn set. Display currency is per-ledger, set in Settings › Ledgers (derived from `useLedger()` + the store; not a provider).

## Provider order

`app/layout.tsx`: `ThemeProvider` → `LedgerProvider` → `StoreHydration` + `SqliteBackupProvider` → children + `Toaster`
