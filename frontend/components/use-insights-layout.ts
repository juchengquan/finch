'use client';

import { useCallback, useMemo } from 'react';
import { useStored } from '@/components/use-stored';
import { readStored, writeStored } from '@/lib/stored';
import {
  defaultLayout, parseLayout, sameLayout, serializeLayout, withCardAt, withCardShown, type InsightsCardId,
} from '@/lib/insights-layout';

const KEY = 'finch.insights.layout';

/** The Insights cards of this device. `wide` picks what they start as; once the user
 *  changes something, what they chose holds at every width, until a reset. */
export function useInsightsLayout(wide: boolean) {
  const [raw] = useStored('localStorage', KEY);
  const layout = useMemo(() => parseLayout(raw) ?? defaultLayout(wide), [raw, wide]);
  const change = useCallback((next: (from: typeof layout) => typeof layout) => {
    // From what is stored now: two quick changes must not undo each other.
    const from = parseLayout(readStored('localStorage', KEY)) ?? defaultLayout(wide);
    writeStored('localStorage', KEY, serializeLayout(next(from)));
  }, [wide]);
  return {
    layout,
    isDefault: sameLayout(layout, defaultLayout(wide)),
    setShown: useCallback((id: InsightsCardId, shown: boolean) => change((l) => withCardShown(l, id, shown)), [change]),
    move: useCallback((id: InsightsCardId, index: number) => change((l) => withCardAt(l, id, index)), [change]),
    reset: useCallback(() => writeStored('localStorage', KEY, null), []),
  };
}
