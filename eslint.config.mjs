import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// One config for frontend/, backend/ and shared/: ESLint only lints files below the
// folder its config is in. Run it with `bun run lint` from frontend/.
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  { settings: { next: { rootDir: "frontend/" } } },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    "frontend/.next/**",
    "frontend/out/**",
    "frontend/build/**",
    "frontend/next-env.d.ts",
    // Vendored static assets (e.g. the sqlite-wasm ESM build).
    "frontend/public/**",
    // Built output of the backend program.
    "backend/dist/**",
  ]),
  // Per the post-refactor (PR 1-6) DB layout, backend/db/domain/<x>/ is the
  // unit of layering. Cross-domain direct imports go through
  // domain/_shared/, domain/_app/, or a _deps.ts re-export; external
  // consumers (the routes and backend/'s other files) use the wire-level
  // @/backend/db/mutate.applyMutation instead of importing per-domain
  // mutations. See backend/db-architecture.md for the full rules.
  {
    // Files INSIDE backend/db/domain/<x>/ (excluding _shared, _app):
    //   - May import from same-domain (any layer).
    //   - May import from _shared/, _app/, core/.
    //   - May NOT import from sibling domain/<y>/<non-standard-file> —
    //     i.e. any file that is not one of the 4 standard layers
    //     (types/errors/mutations/queries). The 3 known cross-domain
    //     deps flagged in the PR 4 review (transactions→attachments,
    //     rules→counterparties, scheduled→counterparties) all target
    //     a `queries` import, which the negations below re-include.
    //
    // Limitation: ESLint's no-restricted-imports pattern matcher
    // matches the literal import string and doesn't resolve aliases,
    // so this rule only catches aliased imports of non-standard
    // domain files. Relative-path cross-domain imports (the common
    // case in the current codebase) are not caught here; that
    // cross-domain rule is enforced by code review. See
    // backend/db-architecture.md.
    files: ["backend/db/domain/**/!(_shared|_app)/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          {
            group: [
              "@/backend/db/domain/*/*",
              "!@/backend/db/domain/*/types",
              "!@/backend/db/domain/*/errors",
              "!@/backend/db/domain/*/mutations",
              "!@/backend/db/domain/*/queries",
            ],
            message: "Cross-domain imports of non-standard files are banned. Use domain/_shared/, domain/_app/, or a _deps.ts re-export.",
          },
        ],
      }],
    },
  },
  {
    // Files OUTSIDE backend/db/. The screens import nothing from backend/ at all
    // (frontend/lib/boundary.test.ts). Its other files (the route handlers and
    // their helpers) may read queries from backend/db/domain/<x>/queries, but they
    // may NOT import from backend/db/domain/<x>/mutations (the internal surface).
    // The wire-level @/backend/db/mutate.applyMutation is the public entry
    // point for mutations.
    //
    // backend/db/ is excluded so the dispatcher (backend/db/mutate.ts) can
    // import the per-domain handlers maps and core/ files can import
    // type-only row shapes.
    files: ["frontend/{app,lib,components}/**/*.{ts,tsx}", "backend/**/*.ts"],
    ignores: ["backend/db/**"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          {
            group: ["@/backend/db/domain/*/mutations"],
            message: "External code cannot import from per-domain mutations. Use the wire-level @/backend/db/mutate.applyMutation; shared types are in @/shared/types.",
          },
        ],
      }],
    },
  },
  {
    // The log holds no names and no amounts, and an error's message can: logFault leaves it out.
    files: ["backend/**/*.ts"],
    ignores: ["backend/log.ts", "backend/server/main.ts", "backend/**/*.test.ts", "backend/**/*.fixtures.ts"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "MemberExpression[object.name='console']",
        message: "Log with logFault or logNote (backend/log.ts): an error's message can hold a name or an amount.",
      }],
    },
  },
]);

export default eslintConfig;
