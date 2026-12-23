// Pins for the cross-runtime SQLite shim (backend/db/core/driver.ts), run under
// Bun over bun:sqlite. The cases live in driver.suite.ts so the same suite
// also runs under Node over better-sqlite3 (what production runs):
//   bun run test:driver:node   (scripts/run-driver-node-tests.ts)
import { test } from 'bun:test';
import { driverCases } from './driver.suite';

for (const c of driverCases) test(c.name, c.fn);
