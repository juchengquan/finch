// The web's view of the contract: the generated copy of contract/
// (contract.generated.ts) bound to the shape and runner code.
// plans/2026-12-15-contract-and-versions-design.md §4, §5.
//
// upgrade.ts runs CONTRACT_SOURCE's steps on the open and import paths, after
// the frozen list (which runs only while contract_version is NULL, §3.2).

import { BASELINE_DDL, CONTRACT_STEPS, KNOWN_EXTRAS } from './contract.generated';
import { buildShape, buildShapeObjects, type Fingerprint, type KnownExtras, type ShapeObject, type ShapeSource } from './contract-shape';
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

const shapeObjects = new Map<string, Promise<ShapeObject[]>>();

/** Every object of shapeAt(v) with its CREATE statement, cached like shapeAt. */
export function shapeObjectsAt(v: string): Promise<ShapeObject[]> {
  let objs = shapeObjects.get(v);
  if (!objs) {
    objs = buildShapeObjects(CONTRACT_SOURCE, v);
    shapeObjects.set(v, objs);
  }
  return objs;
}
