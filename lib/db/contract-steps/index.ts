// The TypeScript halves of the paired contract steps, by version
// (plans/2026-12-15-contract-and-versions-design.md §5.3). A paired step's
// folder in contract/steps/ declares `"kind": "paired"`; its implementation is
// `./<YYYYMMDDTHHMMSSZ>.ts`, registered here under its version, and its Swift
// half is FinchCore's `ContractPairedSteps.registry`. Empty until the first
// paired step (the baseline upgrade, `B`).
//
// Imports nothing generated: contract/tools/generate.ts reads this registry.
import type { PairedStep } from '../core/contract-runner';

export const PAIRED_STEPS: Readonly<Record<string, PairedStep>> = {};
