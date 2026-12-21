// frontend/scripts/run-driver-node-tests.ts — the driver suite on the web
// server's own runtime: Node with better-sqlite3. `bun test` runs bun:sqlite,
// whose reader path in execFor differs: better-sqlite3 exposes stmt.reader and
// rejects `.all()` on a write ("This statement does not return data. Use run()
// instead"), and that reader branch is only taken under Node. Run from
// frontend/ (not part of `bun test`; it refuses to run under bun):
//   bun run test:driver:node
//   JITI_ALIAS='{"@":"'"$PWD"'"}' node node_modules/jiti/lib/jiti-cli.mjs scripts/run-driver-node-tests.ts
// Exits non-zero when a case fails.

import { driverName } from '@/lib/db/core/driver';
import { driverCases } from '@/lib/db/driver.suite';

async function main(): Promise<void> {
  if ((process as { versions?: { bun?: string } }).versions?.bun) {
    console.error('run-driver-node-tests: run this under Node, not Bun (bun test runs the same suite over bun:sqlite)');
    process.exit(2);
  }
  const engine = driverName();
  if (engine !== 'better-sqlite3') {
    console.error(`run-driver-node-tests: expected better-sqlite3, loaded ${engine}`);
    process.exit(1);
  }
  console.log(`driver tests: Node ${process.version}, ${engine}`);
  const failures: string[] = [];
  for (const c of driverCases) {
    const t0 = performance.now();
    try {
      await c.fn();
      console.log(`ok    ${c.name} (${(performance.now() - t0).toFixed(1)} ms)`);
    } catch (err) {
      failures.push(c.name);
      console.log(`FAIL  ${c.name}\n      ${(err as Error).stack ?? err}`);
    }
  }
  console.log(`\n${driverCases.length - failures.length} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exit(1);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
