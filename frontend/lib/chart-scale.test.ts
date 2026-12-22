import { test, expect, describe } from 'bun:test';
import { axisLabel, axisOffset, axisScale } from './chart-scale';

const labels = (values: number[], currency = 'USD') => {
  const scale = axisScale(values);
  return scale.ticks.map((t) => axisLabel(t, scale, currency));
};

describe('axisScale', () => {
  test('steps are round and reach past the largest value', () => {
    expect(axisScale([0, 2498.58, 2898.03, 4426.09]).ticks).toEqual([0, 2000, 4000, 6000]);
    expect(axisScale([90280, 93283.39]).ticks).toEqual([0, 25000, 50000, 75000, 100000]);
  });

  test('a value on a line does not add an empty one above it', () => {
    expect(axisScale([400]).ticks).toEqual([0, 100, 200, 300, 400]);
  });

  test('zero stays on the axis with values on both sides, and with only negative ones', () => {
    expect(axisScale([4200, -4426.09]).ticks).toEqual([-5000, -2500, 0, 2500, 5000]);
    expect(axisScale([-30, -10]).ticks).toEqual([-30, -20, -10, 0]);
  });

  test('small amounts get small steps, without floating-point dust', () => {
    expect(axisScale([0.7]).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
  });

  test('no line stands on an amount the currency cannot hold', () => {
    expect(axisScale([3], 0).ticks).toEqual([0, 1, 2, 3]);
    expect(axisScale([1], 0).ticks).toEqual([0, 1]);
    expect(axisScale([9], 0).ticks).toEqual([0, 5, 10]); // not 2.5
    expect(axisScale([90], 0).ticks).toEqual([0, 25, 50, 75, 100]);
    expect(axisScale([0.02], 2).ticks).toEqual([0, 0.01, 0.02]);
  });

  test('nothing but zeros is one line at the bottom', () => {
    const scale = axisScale([0, 0]);
    expect(scale.ticks).toEqual([0]);
    expect(axisOffset(0, scale)).toBe(100);
  });

  test('the offset runs from the top line to the bottom one', () => {
    const scale = axisScale([100, -100]);
    expect([scale.max, 0, scale.min].map((v) => axisOffset(v, scale))).toEqual([0, 50, 100]);
  });
});

describe('axisLabel', () => {
  test('whole amounts up to the thousands, then one unit for the whole axis', () => {
    expect(labels([4426.09])).toEqual(['$0', '$2,000', '$4,000', '$6,000']);
    expect(labels([93057])).toEqual(['$0', '$25k', '$50k', '$75k', '$100k']);
    expect(labels([1_400_000], 'JPY')).toEqual(['¥0', '¥0.5M', '¥1.0M', '¥1.5M']);
  });

  test('every line reads differently, however small the step', () => {
    for (const top of [0.03, 0.7, 3, 12, 9_800, 11_000, 24_000, 990_000, 1_050_000, 2.4e9]) {
      const all = labels([top, -top / 3]);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  test('a currency without a symbol goes by its code', () => {
    expect(labels([30], 'KWD').at(-1)).toBe('KWD\u00a030');
  });

  test('below zero has a minus sign, and zero none', () => {
    expect(labels([-30, -10])).toEqual(['−$30', '−$20', '−$10', '$0']);
  });
});
