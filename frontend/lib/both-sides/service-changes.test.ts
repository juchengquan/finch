// "Was anything saved since the copy?", as the installer tells it (scripts/service/changes.ts),
// asked after every way there is to write to a ledger, through the backend's own routes. What
// moves the count, or gives another ledger, keeps an older copy from being put over it.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _clearBackupTimerForTests, _resetServerDbForTests } from '@/backend/db/core/server';
import { handleRequest, ROUTES } from '@/backend/server/router';
import type { ProjectedState } from '@/shared/types/state';
import { markOf, savedSince, type Mark } from '../../scripts/service/changes';
import type { Mac } from '../../scripts/service/mac';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'finch-changes-')));
// Only what reading the mark uses: files. (CI has no launchd, and no Mac.)
const mac = {
  remove: (path: string) => rmSync(path, { recursive: true, force: true }),
  folder: (dir: string) => { mkdirSync(dir, { recursive: true }); chmodSync(dir, 0o700); },
  copy: (from: string, to: string) => { if (existsSync(from)) cpSync(from, to); },
} as Mac;
const before = process.env.FINCH_DB_DIR;
let copy: Mark | null;
let state: ProjectedState;

const ask = async (method: string, path: string, body?: object | FormData) => {
  const form = body instanceof FormData;
  const res = await handleRequest(new Request(`http://localhost/api/${path}`, {
    method, headers: { 'x-finch-request': '1', ...(body && !form ? { 'content-type': 'application/json' } : {}) }, body: form ? body : body && JSON.stringify(body),
  }));
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res;
};
const act = (action: string, args: object = {}, more: object = {}) => ask('POST', 'mutate', { action, args, ...more });
const mark = async () => {
  // As the installer reads it: with nobody holding it.
  await _resetServerDbForTests();
  return markOf(mac, join(process.env.FINCH_DB_DIR!, 'finch.sqlite3'), root);
};
const since = async () => savedSince(copy, await mark());

const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const receipt = async (id = 'att-abc123-aaaaaaaaaaaa') => {
  const form = new FormData();
  form.append('transactionId', state.transactions[0].id); form.append('id', id); form.append('file', new File([png], 'r.png', { type: 'image/png' }));
  await ask('POST', 'attachments', form);
};

beforeAll(() => { process.env.FINCH_DB_DIR = join(root, 'ledger'); process.env.FINCH_FETCH_RATES = '0'; });
beforeEach(async () => {
  await _resetServerDbForTests();
  rmSync(process.env.FINCH_DB_DIR!, { recursive: true, force: true });
  await act('setBackupFrequency', { frequencyMs: -1 });
  state = (await (await ask('GET', 'state')).json()) as ProjectedState;
  await receipt('att-before-aaaaaaaaaaaa');
  copy = await mark();
  expect([typeof copy?.instance, typeof copy?.count]).toEqual(['string', 'number']);
});
afterAll(async () => {
  _clearBackupTimerForTests();
  await _resetServerDbForTests();
  if (before === undefined) delete process.env.FINCH_DB_DIR; else process.env.FINCH_DB_DIR = before;
  delete process.env.FINCH_FETCH_RATES;
  rmSync(root, { recursive: true, force: true });
});

const pack = async () => new File([await (await ask('GET', 'export?withAttachments=1')).arrayBuffer()], 'x.finch');
const importIt = async (file: File) => { const form = new FormData(); form.append('file', file); form.append('confirmOverwrite', 'true'); await ask('POST', 'import', form); };

/** Every route that takes something other than a read, with what it does to the answer:
 *  'counted' (a number above 0), 'another' (can't be told), or 'nothing' with why that is right. */
const WAYS: Record<string, { is: 'counted' | 'another' | 'nothing'; why?: string; by: [string, () => Promise<unknown>][] }> = {
  'POST /api/mutate': { is: 'counted', by: [
    ['a transaction deleted', () => act('deleteTransaction', { id: state.transactions[0].id })],
    ['a receipt deleted', () => act('removeAttachment', { id: 'att-before-aaaaaaaaaaaa' })],
    ['a backup setting changed', () => act('setBackupRetention', { retention: 30 })],
    ['a display currency picked', () => act('setDisplayCurrency', { ledgerId: 'personal', currency: 'EUR' })],
    ['everything reset to the sample', () => act('reset')],
  ] },
  'POST /api/attachments': { is: 'counted', by: [['a receipt added', () => receipt()]] },
  'POST /api/import': { is: 'another', by: [['another ledger imported', async () => importIt(await pack())]] },
  'POST /api/restore-backup': { is: 'another', by: [['a backup restored', async () => {
    const { path } = (await (await ask('POST', 'backups', { force: true })).json()) as { path: string };
    await ask('POST', 'restore-backup', { name: path.split('/').at(-1), confirmOverwrite: true });
  }]] },
  'POST /api/backups': { is: 'nothing', why: 'a copy is a file beside the ledger, and changes nothing in it', by: [['a copy made', () => ask('POST', 'backups', { force: true })]] },
  'DELETE /api/backups/[name]': { is: 'nothing', why: 'as above; and putting a copy back brings no deleted file back', by: [['a copy deleted', async () => {
    const { path } = (await (await ask('POST', 'backups', { force: true })).json()) as { path: string };
    await ask('DELETE', `backups/${path.split('/').at(-1)}`);
  }]] },
  'POST /api/rates': { is: 'nothing', why: 'fetched rates: whichever version runs fetches them again', by: [['rates fetched', () => ask('POST', 'rates', {})]] },
  'PUT /api/rates': { is: 'nothing', why: 'the switch is in a file beside the ledger, which putting a copy back leaves alone', by: [['the switch for the rates', () => ask('PUT', 'rates', { auto: false })]] },
  'POST /api/outside-copy': { is: 'nothing', why: 'noted in a file beside the ledger, which putting a copy back leaves alone', by: [['a copy outside reported', () => ask('POST', 'outside-copy', { ok: true })]] },
  'POST /api/ledger-notice': { is: 'nothing', why: 'taking a message changes nothing in the ledger', by: [['a message taken', () => ask('POST', 'ledger-notice')]] },
  'POST /api/upgrade-anyway': { is: 'nothing', why: 'only for a ledger that finch holds, and it keeps a copy of its own first', by: [] },
};

test('every way to write is looked at here', () => {
  const writes = ROUTES.flatMap(([path, module]) => ['POST', 'PUT', 'PATCH', 'DELETE'].filter((m) => typeof module[m] === 'function').map((m) => `${m} ${path}`));
  expect(writes.sort()).toEqual(Object.keys(WAYS).sort());
});

for (const [route, { is, by }] of Object.entries(WAYS)) for (const [what, how] of by) {
  test(`${route}, ${what}: ${is}`, async () => {
    await how();
    const n = await since();
    if (is === 'counted') expect(n).toBeGreaterThan(0);
    else expect(n).toBe(is === 'another' ? null : 0);
  });
}

test('what finch does by itself isn’t a change of the owner’s: the older version does it again', async () => {
  await act('generateDueScheduled', { today: '2027-06-01' }, { origin: 'ambient' });
  const now = (await (await ask('GET', 'state')).json()) as ProjectedState;
  expect(now.transactions.length).toBeGreaterThan(state.transactions.length);
  expect(await since()).toBe(0);
});

test('a file that is no ledger, or isn’t there: it can’t be told', async () => {
  expect(await markOf(mac, join(root, 'nowhere'), root)).toBeNull();
  await Bun.write(join(root, 'x'), 'not a ledger');
  expect(await markOf(mac, join(root, 'x'), root)).toBeNull();
});
