import { test, expect } from 'bun:test';
import { measureText } from './font';

test('a missing glyph is measured as the ? it draws', () => {
  const size = 10;
  expect(measureText('a\u{e000}b', size)).toBe(measureText('a?b', size));
});

test('control characters are measured as the spaces they become', () => {
  const size = 10;
  expect(measureText('a\nb\tc', size)).toBe(measureText('a b c', size));
});
