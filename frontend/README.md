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
bun dev                    # http://localhost:3000, with the backend on 3001
```

## Scripts

| Command | Purpose |
|---|---|
| `bun dev` | Start the backend and the web app's dev server together ([below](#developing)) |
| `bun run build` | Production build of the web app; `cd ../backend && bun run build` builds the backend |
| `bun run start` | Serve the web app's production build (port 3000). It has no API of its own: see [Remote access](#remote-access-via-tailscale-serve) |
| `bun run check:build` | Build it, and fail if a database driver or code of `backend/` got in |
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
../backend/           # The server, a program of its own
├── api/              # Route handlers
├── server/           # What serves them: Node, on 127.0.0.1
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
2. **Server-side SQLite** (`backend/db/`) — the **source of truth**. File-backed at `FINCH_DB_DIR/FINCH_DB_FILE` (`bun dev` uses `./.data/finch.sqlite3` unless told otherwise), WAL mode, opened by the runtime-detecting `backend/db/core/driver.ts` (`better-sqlite3` under Node, `bun:sqlite` under Bun). Mutations land via `/api/mutate` inside a `BEGIN`/`COMMIT` wrapper; reads via `/api/state`.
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
- **`FINCH_FETCH_RATES=0`** turns every one of these calls off for good, "Refresh now" too. Set it where the backend is started.
- A rate typed by hand is never replaced, past days are not filled in, and transactions already stored keep the rate they were booked at.

### DB layer

`backend/db/` is layered (`core/` → `domain/` → `mutate.ts`) with one folder per first-class domain. See `backend/db-architecture.md` for the full layout, the layer rules (enforced by ESLint), and a worked example for adding a new action.

### Ledger versions: never run an older build on a newer ledger

Every ledger records the oldest finch that can read it. Before the server opens its ledger, and before any import or restore, it checks that version and refuses a ledger it can't read correctly, without writing to it (`backend/db/core/version-probe.ts`; `plans/2026-12-15-contract-and-versions-design.md` §2). A refused live ledger isn't shown; it can still be exported as it is, and an import or restore replaces it only after keeping a copy, `finch-<stamp>.kept.finch.bak`, which backup retention never deletes. `/api/db-info`'s `readsUpTo` says which versions this build reads.

An import or restore that would lose changes the file doesn't have asks first: the server answers `409 error.importOverwrite.*` and changes nothing until the same request comes back with `confirmOverwrite` (design §7). Only the user's own changes count: `/api/mutate` accepts `origin: 'ambient'` only for `generateDueScheduled`, which the page load sends. Exchange rates the server fetches don't count either.

**Builds from before these checks can't refuse anything.** Don't deploy or run a build older than the newest one that has opened the ledger: an old build opens a newer ledger, can lower its recorded version, and can restore an old backup over newer data (design §2.6).

A new ledger is created from the shared schema, `contract/schema.sql`. An existing one is upgraded only by contract steps (`contract/steps/`): the first, the baseline upgrade, gives a web ledger the layout an iOS ledger already has. To see what the upgrade does to a backup before trusting it, run it on a copy: `bun scripts/upgrade-copy.ts <backup>` prints the row counts before and after, the checks, and the time it took. It never writes to the file you give it.

If an older build did open the ledger, the next current one recovers it before showing it (`backend/db/core/lowered-recovery.ts`; design §2.6.2): it removes what the old code brought back, recomputes balances and search, and checks the ledger against the last check on record. It then says so once. If the check found problems that weren't on record and an upgrade is waiting, it holds the ledger instead, with **Upgrade anyway**, which keeps a `.kept.` copy first.

## Developing

`bun dev` starts two programs: the backend and Next.js, which passes `/api` on to it. They stop together: on Ctrl-C, and when either one ends.

- The ledger is in `.data/` here, made when it isn't there. `FINCH_DB_DIR=<folder> bun dev` uses another folder, which has to be there: a mistyped one is refused, not made.
- **The backend holds its ledger alone.** While another finch has the same one open, `bun dev` says so and stops; while `bun dev` has it, nothing else can open it, the `sqlite3` command included. To work beside a finch in use, give `bun dev` a copy.
- The backend gets port 3001, or the next free one; `FINCH_PORT` names it. Options go to `next dev`: `bun dev -p 3005`.
- A change in `backend/` or `shared/` that the backend uses builds and starts it again. A page that asks in that moment gets an error; ask again.
- Only `bun dev` gives the pages an API: a bare `next dev` has none, rather than ask whatever finch is on port 3001.

## Remote access via Tailscale Serve

Finch is two programs behind one address, `https://your-hostname.ts.net/finch`: Tailscale Serve sends `/finch/api` to the backend and everything else under `/finch` to the web app.

Both start with the Mac once they are installed ([below](#starting-with-the-mac)). To start them by hand, each from a production build (dev mode + basePath + Turbopack don't mix):

```bash
# The backend, on 127.0.0.1:3001
cd backend && bun run build && FINCH_DB_DIR=<the ledger's folder> node dist/main.js

# The web app, on 127.0.0.1:3000 (in another terminal)
cd frontend && bun run build && bun run start
```

Then the routes, once; they stay after a restart. On port 443:

```bash
tailscale serve --bg --https=443 --set-path /finch/api http://127.0.0.1:3001/api
tailscale serve --bg --https=443 --set-path /finch http://127.0.0.1:3000
```

Or on port 8443, a port of its own:

```bash
tailscale serve --bg --https=8443 --set-path /finch/api http://127.0.0.1:3001/api
tailscale serve --bg --https=8443 --set-path /finch http://127.0.0.1:3000
```

Use 8443 if other apps installed on an iPhone's home screen are served from the same host. On one address, closing and reopening one of them made iOS reload the others (seen 2026-12-23).

**The `/api` at the end of the backend's address is needed.** Serve cuts the mounted path off: of `/finch/api/state` only `/state` is left, and it goes behind the address given. Without `/api` there the backend is asked for `/state`, which it doesn't have.

To check: `tailscale serve status` lists both routes, and `curl https://your-hostname.ts.net/finch/api/health` (with `:8443` if used) answers `{"app":"finch",…}`.

**The way back** to a version from before the split, whose web app has the API too: stop both programs, start that version on port 3000, and remove the backend's route. `/finch` then takes `/finch/api` as well, as before:

```bash
tailscale serve --https=443 --set-path /finch/api off     # or --https=8443
```

The order matters: that version can't open the ledger while the backend has it. And it refuses a ledger that a newer version has upgraded.

### Starting with the Mac

macOS only. finch's two programs are launchd agents, `local.finch-backend` (port 3001) and `local.finch` (the web app, port 3000): started at login, and started again when one ends, after a pause if it had only just begun. Run these from `frontend/` of any checkout. What is installed is the checkout's **commit**, not its other changes.

| Command | What it does |
|---|---|
| `bun run service:install [--data <folder>]` | Installs both on the ledger in that folder (`~/Library/Application Support/finch` unless named). `--new` starts a new ledger. One that is there is copied first, beside it (`finch-<time>.install.kept.sqlite3.bak`, which nothing deletes), and the version is tried on the copy. If it then fails all the same, the copy takes the ledger's place again, only when nothing was saved since. After an uninstall of the two programs it goes on with their folder and `FINCH_*` settings, and says so; what is given now wins, and an empty value takes a setting out. After an uninstall of the finch from before the split it refuses, and says what can be done: only `--switch` makes two programs of that one, unless its folder is named with `--data`. On a Mac that has finch as one program, from before the split, it changes nothing and says what `--switch` would do |
| `bun run service:install --switch` | Makes two programs of that one, and moves its ledger. The moved ledger has to have the same totals and audit as the old one, or it is undone. One that was cut off and is run again is undone only when nothing was saved in the moved ledger since; otherwise both programs go on, and it says why and names `--back`. The old folder is kept as `~/finch-ledger-before-<date>`, or beside its old place when that is on another disk: in a repository, keep it out of git. |
| `bun run service:install --back` | Undoes a `--switch`, with everything saved since |
| `bun run service:update [backend\|web]` | Installs the checkout's commit, both halves or one. A version that doesn't pass is taken back by itself |
| `bun run service:uninstall` | Removes both agents. The ledger and the logs stay, and the next install goes on with the same folder and `FINCH_*` settings. Refused while something is unfinished |

When something goes wrong, a full disk say, they start again what should run. The message says whether finch runs, and the command to go on with.

They never run `tailscale`: where a route has to come or go, they print the command.

**On the Mac with the live ledger, run any of these only when its owner says so.** `service:try` (below) is the exception: it can't reach the installed finch.

**Where things are**
- `~/.local/share/finch/`: the code. `versions/` has a whole build per commit; the links `backend` and `web` say which one each half runs, and the one before is kept.
- `~/Library/Application Support/finch/`: the ledger, its receipts and backups, unless another folder was named with `--data`.
- `<ledger>.outside-copy.json`, beside the ledger: what a job of your own says of its daily copy to iCloud Drive. It reports after each run, and Settings › Backups then shows the newest copy, with a warning when a try failed or the newest is over two days old: `curl -X POST -H 'x-finch-request: 1' -H 'content-type: application/json' -d '{"ok":true}' http://127.0.0.1:3001/api/outside-copy` (`false` for one that failed). finch doesn't look in the folder itself.
- `~/Library/Logs/finch/`: `backend.log` and `web.log`, at most about 1 MB each, with one older copy (`.1`). They hold no names and no amounts: the backend logs through `backend/log.ts`, which leaves out an error's message.

**An update**
1. builds the version beside the one that runs,
2. has finch write a copy of the ledger, and tries the new backend on it: its totals and its audit have to be the same,
3. moves the link and restarts that half (a second or so, and longer while a save is under way: the old one is asked to stop and has 25 seconds to finish it), and looks whether the new version answers,
4. goes back if it doesn't. If the new version had changed the ledger's format, the copy takes the ledger's place only when nothing was saved since. Otherwise nothing is put back, and it says so.

The copies are in the Backups list, marked "before an update" (`finch-<time>.update.kept.finch.bak`). A good update deletes the older ones and keeps the last three. One that the owner was told to look at, after an update that went back, stays until it is deleted by hand. The last three are told by the time in the name: so one made while the clock was behind can stay as a fourth until the next update, and one made while it was ahead keeps its place until that time has passed. If an update is cut off, by a power cut say, the next `service:update` first looks at what runs and puts it right.

**finch's own Node.** Both programs run on a Node that finch fetches from nodejs.org, not on Homebrew's: `better-sqlite3` loads only in the version it was built for, so a `brew upgrade` could stop finch. The version and its checksum are in `scripts/service/node.json`. To raise it, put the new version there with the checksum of `node-v<version>-darwin-arm64.tar.gz` from nodejs.org's `SHASUMS256.txt`, commit, and run `service:update`. A new Node comes with a new version and is tried with it; it is never changed under one that runs.

**Trying the installer.** `bun run service:try` plays all of this for real in about five minutes: agents called `local.finch-test-<pid>`, ports above 3090, a temporary home, and the last version from before the split. It can't reach the installed finch, and takes everything away at the end. CI has no launchd, so run it after a change in `scripts/service/`. `FINCH_TRY_LEDGER=<finch.sqlite3>` starts it from a copy of that ledger.

### How it works

- `next.config.ts` sets `basePath: '/finch'` so Next.js prefixes all links and asset URLs.
- `proxy.ts` (Next.js proxy, formerly middleware) prepends `/finch` to requests where Tailscale stripped it, so routing works. That is all it does.
- The backend takes `/api/…` with and without `/finch` in front.
- The prefix is off in dev mode (`NODE_ENV === 'development'`) — dev runs bare at `localhost:3000`.

### Who can reach the API

There is no login, so the backend listens on `127.0.0.1` only: this machine, and Tailscale Serve, which forwards to it. `bun run start` does the same for the web app; a bare `next start` listens on every network interface. So does `bun dev`, and it passes `/api` on: anyone on your network can then read and change the ledger it uses. `-H 127.0.0.1` doesn't work behind Tailscale Serve: Next calls the machine `localhost`, takes the rewrite in `proxy.ts` for another server, and answers 500. So the script binds `localhost`, resolved to IPv4, where Tailscale connects.

What the backend does stop is web pages using your browser to reach it: it refuses requests that other web pages could make through your browser (`backend/api-guard.ts`), in dev and production:

- **Writes need the `x-finch-request: 1` header.** The app's own fetches add it (`callApi` in `lib/api-client.ts`). Another site can't add a custom header without a CORS preflight, which the server never approves. Scripts that POST to the API (curl, etc.) must send it.
- **The `Host` must be one an outsider can't point at your machine** (DNS rebinding): an IP address, `localhost`, a single-label machine name, `*.local`, or `*.ts.net`. Reaching the app through any other name answers `403 Host not allowed` until you add it: `FINCH_ALLOWED_HOSTS=finch.example.com,.home.arpa` (a leading dot allows subdomains), where the backend is started. Behind something that passes requests on under a name of its own, as `bun dev` does, the name in `X-Forwarded-Host` has to be allowed as well.

### A page that is older than the server

A page can stay open for days, on a phone's home screen above all, while finch is updated under it. So every request names the version of the API it was built for (`x-finch-api`) and every answer names the server's. A write that names another version is refused with `409 error.apiVersion` before its body is read, and the page says that finch was updated, with a button to reload it. Reads go on. A request that names no version is taken as it is: a script needs to send only `x-finch-request`. The notice's Reload can also be reached with Alt+R (or Ctrl/Cmd+Shift+R) from anywhere on the page, an open form's fields included (Tab stays inside a modal form).

`shared/api/version.ts` holds the version and says when it goes up: when an older page could save something wrong, not for every new field.

### Changing the path prefix

Set `NEXT_PUBLIC_BASE_PATH`, for the build and for the start:

```bash
export NEXT_PUBLIC_BASE_PATH=/myapp
bun run build && bun run start
tailscale serve --bg --https=443 --set-path /myapp/api http://127.0.0.1:3001/api
tailscale serve --bg --https=443 --set-path /myapp http://127.0.0.1:3000
```

The default is `/finch`, defined once in `shared/base-path.ts`. Only the web app has to be built again. Started without the variable, it answers every page with 404.

### Dev vs production

| Mode | Command | URL | basePath | `/api` |
|---|---|---|---|---|
| Dev | `bun dev` | `localhost:3000` | `''` | passed on by Next.js (`next.config.ts`) |
| Prod | both programs, built | `host.ts.net/finch` | `/finch` | sent to the backend by Tailscale Serve |

In production the web app opened at `localhost:3000/finch` has no API: use the address Tailscale Serve gives. Without a route to the backend the pages keep their placeholders and say that finch can't be reached; the ledger itself is untouched.

## Theming

CSS variables in `app/globals.css` — light "warm editorial" / dark "noir". Toggle via theme control (next-themes). Finance-semantic tokens `--success` / `--warning` supplement the shadcn set. Display currency is per-ledger, set in Settings › Ledgers (derived from `useLedger()` + the store; not a provider).

## Provider order

`app/layout.tsx`: `ThemeProvider` → `LedgerProvider` → `StoreHydration` + `SqliteBackupProvider` → children + `Toaster`
