// The gzip the backend offers follows what the client asks for.

import { expect, test } from 'bun:test';
import { acceptsGzip } from './node';

test.each([
  ['', false],
  ['gzip', true],
  ['gzip, deflate, br', true],
  ['br, deflate', false],
  ['gzip;q=0', false],
  ['gzip; q=0.0, deflate', false],
  ['gzip;q=0.5', true],
  ['*', true],
  ['*;q=0', false],
  ['identity', false],
])('accept-encoding %p: %p', (header, yes) => {
  expect(acceptsGzip(header)).toBe(yes);
});
