// The gzip the backend offers follows what the client asks for, and what a request that can't
// be read is answered.

import { expect, test } from 'bun:test';
import { acceptsGzip, unreadableStatus } from './node';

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

test.each([
  ['HPE_HEADER_OVERFLOW', 431],
  ['HPE_CHUNK_EXTENSIONS_OVERFLOW', 413],
  // An upload that took longer than Node's five minutes.
  ['ERR_HTTP_REQUEST_TIMEOUT', 408],
  ['HPE_INVALID_METHOD', 400],
  [undefined, 400],
])('a request that can’t be read, %p: %p', (code, status) => {
  expect(unreadableStatus(code)).toBe(status);
});
