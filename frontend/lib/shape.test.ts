import { test, expect } from 'bun:test';
import { CARD_CLASS, CARD_RADIUS, PILL_RADIUS, SURFACE_RADIUS } from '@/lib/shape';

test('the shape scale is a small set of Tailwind tokens', () => {
  expect(CARD_RADIUS).toBe('rounded-xl');
  expect(SURFACE_RADIUS).toBe('rounded-2xl');
  expect(PILL_RADIUS).toBe('rounded-full');
  for (const cls of [CARD_RADIUS, SURFACE_RADIUS, PILL_RADIUS]) {
    expect(cls).not.toMatch(/rounded-\[/);
  }
});

test('the card look uses the card radius and semantic colours', () => {
  expect(CARD_CLASS).toContain(CARD_RADIUS);
  expect(CARD_CLASS).toContain('bg-card');
  expect(CARD_CLASS).toContain('border-border');
});
