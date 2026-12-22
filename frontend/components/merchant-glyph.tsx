'use client';

import { oklchToHex } from '@/lib/colors';
import { LEDGER } from '@/lib/data';
import { cn } from '@/lib/utils';

const SEED_HUES = new Map(LEDGER.counterparties.map((c) => [c.id, c.hue]));

/** A merchant's colour, the same everywhere. The ledger stores none: the demo's
 *  merchants have their own, any other one gets it from its name. */
export function merchantColor({ id, name }: { id: string; name: string }): string {
  const hue = SEED_HUES.get(id) ?? [...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
  return oklchToHex(0.65, 0.2, hue);
}

/** A merchant's first letters on its colour. `className` sets the size. */
export function MerchantGlyph({ merchant, className }: { merchant: { id: string; name: string }; className?: string }) {
  return (
    <span
      aria-hidden
      data-slot="merchant-glyph"
      className={cn('flex shrink-0 items-center justify-center font-semibold text-white', className)}
      style={{ background: merchantColor(merchant) }}
    >
      {merchant.name.slice(0, 2).toUpperCase()}
    </span>
  );
}
