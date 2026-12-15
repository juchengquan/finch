// The TypeScript halves of the paired contract steps, by version
// (plans/2026-12-15-contract-and-versions-design.md §5.3). A paired step's
// folder in contract/steps/ declares `"kind": "paired"`; its implementation is
// `./<YYYYMMDDTHHMMSSZ>.ts`, registered here under its version, and its Swift
// half is FinchCore's `ContractPairedSteps.registry`.
//
// Imports nothing generated: contract/tools/generate.ts reads this registry.
import type { PairedStep } from '../core/contract-runner';
import { step as baselineUpgrade, VERSION as BASELINE_UPGRADE } from './20261216T000000Z';

export const PAIRED_STEPS: Readonly<Record<string, PairedStep>> = {
  [BASELINE_UPGRADE]: baselineUpgrade,
};
