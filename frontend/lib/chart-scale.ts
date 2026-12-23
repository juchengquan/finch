// The value axis of the money charts: where the lines go and what they say.
// React-free, so the rules are testable; components/primitives.tsx draws them.

import { currencyStyle } from '@/lib/data';
import { roundTo } from '@/shared/round';

export interface AxisScale {
  /** The bottom and top of the plot. Zero is always between them. */
  min: number;
  max: number;
  step: number;
  /** Every line, bottom to top. */
  ticks: number[];
}

/** Steps a reader can add up in their head: 1, 2, 2.5 or 5, times a power of ten. */
const STEPS = [1, 2, 2.5, 5, 10];

/**
 * A round scale around `values`, with about `lines` lines above zero. Bars and
 * washes are measured from zero, so zero is always on it. With `decimals`, the
 * currency's, no line stands on an amount it can't hold: ¥2.5, or a tenth of a cent.
 */
export function axisScale(values: readonly number[], decimals = 2, lines = 4): AxisScale {
  const finite = values.filter(Number.isFinite);
  const low = Math.min(0, ...finite);
  const high = Math.max(0, ...finite);
  if (low === high) return { min: 0, max: 1, step: 1, ticks: [0] };
  const smallest = 10 ** -decimals;
  const rough = Math.max((high - low) / lines, smallest);
  const power = 10 ** Math.floor(Math.log10(rough) + 1e-9);
  const whole = (s: number) => roundTo((s * power) / smallest, 6) % 1 === 0;
  const step = STEPS.find((s) => s * power >= rough * 0.999 && whole(s))! * power;
  const first = Math.floor(low / step + 1e-9);
  const last = Math.ceil(high / step - 1e-9);
  // Counted in whole steps, so 0.1 + 0.2 never shows up on the axis.
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => roundTo((first + i) * step, 10));
  return { min: ticks[0], max: ticks[ticks.length - 1], step, ticks };
}

/** How far down the plot `value` is, 0 (top) to 100 (bottom). */
export function axisOffset(value: number, { min, max }: AxisScale): number {
  return ((max - value) / (max - min)) * 100;
}

const UNITS = [
  { size: 1e9, suffix: 'B' },
  { size: 1e6, suffix: 'M' },
  { size: 1e4, suffix: 'k', per: 1e3 },
];

/**
 * An axis label: `$6,000`, `$75k`, `−¥1.5M`. The whole axis uses one unit, chosen by
 * its largest line, and as many decimals as its step needs, so no two lines read the
 * same. `value` is already in `currency`.
 */
export function axisLabel(value: number, scale: AxisScale, currency: string): string {
  const { sym, locale } = currencyStyle(currency);
  const largest = Math.max(Math.abs(scale.min), Math.abs(scale.max));
  const unit = UNITS.find((u) => largest >= u.size);
  const per = unit ? (unit.per ?? unit.size) : 1;
  const step = scale.step / per;
  let decimals = 0;
  while (decimals < 4 && Math.abs(roundTo(step, decimals) - step) > step * 1e-6) decimals++;
  const digits = Math.abs(value / per).toLocaleString(locale, {
    minimumFractionDigits: value === 0 ? 0 : decimals,
    maximumFractionDigits: decimals,
  });
  return `${value < 0 ? '−' : ''}${sym}${digits}${unit && value !== 0 ? unit.suffix : ''}`;
}
