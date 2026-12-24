// What `bun run check:build` finds in a build, and that it doesn't pass one it can't read. The
// builds here are made up, in the ways Next.js names files; CI runs it on the real one.
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { serverIn } from '../scripts/check-build';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'finch-build-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (file: string, text: string) => {
  const at = join(root, 'frontend/.next', file);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, text);
};
const map = (...sources: string[]) => JSON.stringify({ version: 3, sections: [{ map: { sources } }] });

beforeEach(() => {
  rmSync(join(root, 'frontend'), { recursive: true, force: true });
  put('BUILD_ID', 'x');
  put('server/chunks/a.js', 'x');
  put('server/chunks/a.js.map', map('../../../../frontend/lib/utils.ts', '[project]/shared/round.ts'));
  put('static/chunks/b.js.map', map('turbopack:///[project]/frontend/lib/utils.ts'));
  put('server/app/page.js.nft.json', JSON.stringify({ files: ['../../../lib/utils.ts', '../chunks/a.js'] }));
});

test('screens only: nothing', () => {
  expect(serverIn(root)).toEqual([]);
});

test.each([
  ['server/chunks/ssr/c.js.map', map('../../../../../backend/csv.ts'), 'server/chunks/ssr/c.js.map: backend/csv.ts'],
  ['server/chunks/c.js.map', map('[project]/backend/api/mutate/route.ts'), 'server/chunks/c.js.map: backend/api/mutate/route.ts'],
  ['static/chunks/c.js.map', map('turbopack:///[project]/backend/db/state.ts'), 'static/chunks/c.js.map: backend/db/state.ts'],
  ['server/app/tx/page.js.nft.json', JSON.stringify({ files: ['../../../../../backend/report/fonts/NotoSansSC.ttf'] }), 'server/app/tx/page.js.nft.json: backend/report/fonts/NotoSansSC.ttf'],
  ['server/app/tx/page.js.nft.json', JSON.stringify({ files: ['../../../../../node_modules/better-sqlite3/package.json'] }), 'server/app/tx/page.js.nft.json: better-sqlite3'],
  ['server/chunks/ext.js', 'a.x("bun:sqlite",()=>require("bun:sqlite"))', 'server/chunks/ext.js: bun:sqlite'],
])('the server in %s is found', (file, text, found) => {
  put(file, text);
  expect(serverIn(root)).toEqual([found]);
});

test('what is served by nobody is not looked at', () => {
  put('dev/server/c.js.map', map('[project]/backend/csv.ts'));
  put('cache/c.js', 'better-sqlite3');
  expect(serverIn(root)).toEqual([]);
});

test.each([
  ['no maps of the browser’s code', 'static/chunks/b.js.map', '{}'],
  ['maps that name files another way', 'server/chunks/a.js.map', map('webpack://finch/lib/utils.ts')],
  ['no traces', 'server/app/page.js.nft.json', '{"files":[]}'],
])('a build with %s is not passed', (_, file, text) => {
  put(file, text);
  expect(() => serverIn(root)).toThrow("can't tell what is in");
});

test('no build is not passed', () => {
  rmSync(join(root, 'frontend/.next/BUILD_ID'));
  expect(() => serverIn(root)).toThrow('there is no build');
});
