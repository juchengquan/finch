#!/usr/bin/env bash
# frontend/scripts/node-ts.sh <script.ts> — runs a TypeScript script under Node
# (the web server's runtime, with better-sqlite3), with the `@/` imports resolved
# as tsconfig.json has them. jiti takes them from the environment.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$(cd .. && pwd)"
export JITI_ALIAS="{\"@/backend\":\"$repo/backend\",\"@/shared\":\"$repo/shared\",\"@\":\"$repo/frontend\"}"
exec node "$repo/node_modules/jiti/lib/jiti-cli.mjs" "$@"
