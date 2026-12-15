// The web's view of the contract: the generated copy of contract/
// (contract.generated.ts) bound to the shape and runner code.
// plans/2026-12-15-contract-and-versions-design.md §4, §5.
//
// Nothing here is on the open or import path yet: the runner has no step to
// run until the baseline upgrade (`B`) lands, and that change wires it in
// together with the frozen-list gate keyed on contract_version (§3.2).

import { BASELINE_DDL, CONTRACT_STEPS, KNOWN_EXTRAS } from './contract.generated';
import { buildShape, type Fingerprint, type KnownExtras, type ShapeSource } from './contract-shape';
import { PAIRED_STEPS } from '../contract-steps';

export const CONTRACT_KNOWN_EXTRAS: KnownExtras = KNOWN_EXTRAS;

export const CONTRACT_SOURCE: ShapeSource = {
  baselineDdl: BASELINE_DDL,
  steps: CONTRACT_STEPS,
  paired: PAIRED_STEPS,
  knownExtras: CONTRACT_KNOWN_EXTRAS,
};

const shapes = new Map<string, Promise<Fingerprint>>();

/** The shape a ledger has after contract step `v` (§2.6.2), cached for the life of the process. */
export function shapeAt(v: string): Promise<Fingerprint> {
  let shape = shapes.get(v);
  if (!shape) {
    shape = buildShape(CONTRACT_SOURCE, v);
    shapes.set(v, shape);
  }
  return shape;
}
