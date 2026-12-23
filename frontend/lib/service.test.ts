// The launchd agent finch runs as: what is written for it, and when it isn't installed.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, portOf, refusal, renderPlist, type Service } from '../scripts/service';

const tree = mkdtempSync(join(tmpdir(), 'finch-service-'));
afterAll(() => rmSync(tree, { recursive: true, force: true }));
const service: Service = { tree, data: join(tree, '.data'), port: 3000, home: '/Users/x' };
const quiet = { ownPort: null, portTaken: false, dataGiven: false };

test('the agent runs this checkout’s start script on the given ledger', () => {
  const plist = renderPlist({ tree: '/a/R&D <1>', data: '/b/__HOME__/.data', port: 3005, home: '/Users/x' });
  expect(plist).toContain('<string>/a/R&amp;D &lt;1&gt;</string>');
  expect(plist).toContain('<key>FINCH_DB_DIR</key>\n\t\t<string>/b/__HOME__/.data</string>');
  expect(plist).toContain('<string>-p</string>\n\t\t<string>3005</string>');
  expect(plist).toContain('<string>/Users/x/Library/Logs/finch/finch.log</string>');
  expect(portOf(plist)).toBe(3005);
  expect(plist.replace('/b/__HOME__', '')).not.toMatch(/__[A-Z]+__|undefined/);
});

test('the start script answers this machine only: the agent relies on it', async () => {
  const { scripts } = await Bun.file(join(import.meta.dir, '../package.json')).json();
  expect(scripts.start).toMatch(/ipv4first next start -H localhost$/);
});

test('arguments: the checkout’s own ledger and port 3000, unless given; anything else is refused', () => {
  expect(parseArgs([], '/t')).toEqual({ data: '/t/.data', port: 3000 });
  expect(parseArgs(['--port', '3005', '--data', '/l'], '/t')).toEqual({ data: '/l', port: 3005 });
  for (const wrong of [['--data'], ['--port', 'x'], ['--port', '70000'], ['--dta', '/l'], ['/l']]) expect(() => parseArgs(wrong, '/t')).toThrow(/can't read/);
});

test('not without a build, on a ledger folder that isn’t there, or on a port something else holds', () => {
  expect(refusal(service, quiet)).toContain('has no build');
  mkdirSync(join(tree, '.next'));
  writeFileSync(join(tree, '.next', 'BUILD_ID'), 'x');
  expect(refusal(service, quiet)).toBeNull(); // a new Mac: finch makes its ledger
  expect(refusal(service, { ...quiet, dataGiven: true })).toContain("doesn't exist");
  expect(refusal(service, { ...quiet, portTaken: true })).toContain('port 3000');
  expect(refusal(service, { ...quiet, portTaken: true, ownPort: 3000 })).toBeNull(); // finch itself
  expect(refusal({ ...service, port: 4000 }, { ...quiet, portTaken: true, ownPort: 3000 })).toContain('port 4000');
});
