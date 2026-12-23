/** An update's patch with its name as a create stores it: without the spaces around
 *  it. The caller still refuses an empty one. */
export function withTrimmedName<P extends { name?: string | null }>(patch: P | undefined): P {
  const out = { ...patch } as P;
  if (out.name != null) out.name = String(out.name).trim();
  return out;
}
