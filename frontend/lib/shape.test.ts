import { test, expect } from 'bun:test';
import { CARD_RADIUS, PILL_RADIUS, ROW_DIVIDER, SURFACE_RADIUS, rowDivider } from '@/lib/shape';

test('the shape scale is a small set of Tailwind tokens', () => {
  expect(CARD_RADIUS).toBe('rounded-lg');
  expect(SURFACE_RADIUS).toBe('rounded-xl');
  expect(PILL_RADIUS).toBe('rounded-full');
  for (const cls of [CARD_RADIUS, SURFACE_RADIUS, PILL_RADIUS]) {
    expect(cls).not.toMatch(/rounded-\[/);
  }
});

test('one row divider rule, none above the first row', () => {
  expect(rowDivider(0)).toBe('');
  expect(rowDivider(1)).toBe(ROW_DIVIDER);
  expect(rowDivider(7)).toBe(ROW_DIVIDER);
  expect(ROW_DIVIDER).toContain('border-t');
  expect(ROW_DIVIDER).toContain('border-border');
  expect(ROW_DIVIDER).not.toContain('[0.5px]');
});
