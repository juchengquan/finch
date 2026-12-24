<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## The server

It is in `../backend/` (see `backend/AGENTS.md`), and what both sides use in `../shared/`.

- The screens (pages, `components/`, `lib/`) import nothing from `@/backend/`, types included. What both use is in `shared/` (`@/shared/...`), which imports only itself. `lib/boundary.test.ts` holds this.
- They ask the server with `callApi('GET /api/…')` (`lib/api-client.ts`, the only file that fetches). The API is described in `shared/api/`.
- There is no API in this folder: the backend is a program of its own. `bun dev` starts it too, and passes `/api` on (`scripts/dev.ts`, `next.config.ts`); in production Tailscale Serve does (`README.md`). `bun run check:build` fails when code of the server gets into the build; CI runs it.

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
needed. Both apps work on one ledger, so `backend/db/`, `scripts/export-fixtures.ts`
and their tests stay shared with the native app (now in
`juchengquan/finch-ios`): a change iOS must follow lands in both repositories,
carried over by `contract/tools/sync-ios.ts`, and the database shape changes
only through the contract process. Rows only iOS creates (interledger
transfers, grouped split purchases) are read-only on the web until it supports
them. See root `CLAUDE.md` and `plans/2026-12-14-web-resumes-contract-first.md`.
