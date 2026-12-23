// Every paired contract step's own fixture, run and dumped (§5.1, §5.3):
// contract/steps/<step>/fixture/after.dump is written by
// scripts/write-contract-fixtures.ts for every paired step, and FinchCore
// compares its run against the same file. baseline-upgrade.test.ts and
// timeline-step.test.ts pin their own step; this generic test covers every
// paired step CONTRACT_STEPS declares, so a new step cannot ship with a stale
// fixture unnoticed.
import { expect, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import { CONTRACT_STEPS } from './core/contract.generated';
import { stepFixtureDump, stepFixtureFile } from './core/contract-eras';

const REGENERATE = 'cd frontend && bun scripts/write-contract-fixtures.ts';
const paired = CONTRACT_STEPS.filter((s) => s.kind === 'paired');

test('CONTRACT_STEPS declares at least one paired step', () => {
  expect(paired.length).toBeGreaterThan(0);
});

test.each(paired.map((s) => [s.version]))('%s gives fixture/after.dump, byte for byte', async (version) => {
  const got = await stepFixtureDump(version);
  const want = await fs.readFile(stepFixtureFile(version, 'after.dump'), 'utf8');
  if (got !== want) {
    throw new Error(`${version}: fixture/after.dump is stale or the step changed\n  ${REGENERATE}`);
  }
});
