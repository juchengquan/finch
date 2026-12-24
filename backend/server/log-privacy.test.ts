// The program's log holds no names and no amounts (#1072): the real program, given refusals and
// faults that are full of them. backend/log.ts is what sees to it.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ACTION_NAMES } from '@/backend/db/mutate';
import { get, startProgram, type Run } from './program.fixtures';

let run: Run;
let dir: string;
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-log-'));
  run = await startProgram({ dir });
}, 60_000);
afterAll(async () => { await run?.stop(); await fs.rm(dir, { recursive: true, force: true }); });

const NAME = 'Zebra Clinic';
const AMOUNT = 43217.09;
const TELLING = /zebra|clinic|43217|43,217/i;
const send = (url: string, body: unknown, method = 'POST') => get(run.port, `/api/${url}`, { method, headers: { 'x-finch-request': '1', 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const act = (action: string, args: object) => send('mutate', { action, args });

test('refusals of every action, given a telling name and amount for whatever it asks', async () => {
  const keys = ['id', 'name', 'merchant', 'note', 'symbol', 'description', 'account', 'accountId', 'fromAccountId', 'toAccountId', 'category', 'categoryId', 'ledgerId', 'currency', 'date', 'templateId', 'source', 'code', 'text', 'budgetId', 'groupId', 'parentId', 'token'];
  const args = { ...Object.fromEntries(keys.map((k) => [k, NAME])), amount: AMOUNT, balance: AMOUNT, targetBalance: AMOUNT, rate: AMOUNT, ids: [NAME], codes: [NAME], order: [NAME], patch: { name: NAME, amount: AMOUNT, category: NAME }, splits: [{ category: NAME, amount: AMOUNT }] };
  let refused = 0;
  for (const action of ACTION_NAMES.filter((a) => a !== 'reset')) for (const given of [args, { ...args, id: undefined, patch: NAME }, {}]) if ((await act(action, given)).status >= 400) refused++;
  // Most of them. Some take nearly anything.
  expect(refused).toBeGreaterThan(ACTION_NAMES.length);
  expect(run.log()).toContain('POST /api/mutate (addTransaction) failed: ');
}, 120_000);

test('a refusal that names what is in the way, an action nobody has, and what isn’t JSON', async () => {
  const { accounts } = JSON.parse((await get(run.port, '/api/state')).text) as { accounts: { id: string; ledgerId: string }[] };
  const { ledgerId } = accounts[0];
  await act('createAccount', { id: 'acc-z', ledgerId, name: NAME, type: 'savings', currency: 'USD', groupId: null, openingBalance: 0 });
  await act('createBudget', { id: 'bud-z', ledgerId, groupId: null, name: NAME, type: 'expense', amount: AMOUNT, saved: 0, frequency: 'monthly', startDate: '2026-12-01', isRecurring: 1, rollover: 0, rolloverLimit: null, accountIds: ['acc-z'], categoryIds: [], tagIds: [], counterpartyIds: [], warningPct: 80 });
  const answer = await act('deleteAccount', { id: 'acc-z' });
  // The page is told the name, as before. The log isn't.
  expect(answer.text).toContain(NAME);
  await act(NAME, {});
  await act('ZebraClinic', {});
  await send('mutate', `{"action":"addTransaction","args":{"merchant":${NAME}`);
  await send('restore-backup', { name: NAME });
  await send('import', NAME);
  await send(`backups/${encodeURIComponent(NAME)}`, '', 'DELETE');
  await send('attachments', NAME);
  expect(run.log()).toContain('POST /api/mutate (deleteAccount) failed: I18nError error.account.inBudget');
  expect(run.log()).toContain('POST /api/mutate (unknown action) failed: I18nError error.unknownAction');
});

test('a damaged file beside the ledger, which the error quotes', async () => {
  await fs.writeFile(path.join(dir, 'finch.sqlite3.rates.json'), `{"auto": ${NAME} ${AMOUNT}}`);
  await get(run.port, '/api/rates');
  expect(run.log()).toContain('The exchange rate settings are damaged; not fetching rates: SyntaxError');
});

test('none of it is in the log, and each fault can still be found', () => {
  const log = run.log();
  expect(log.split('\n').filter((line) => TELLING.test(line))).toEqual([]);
  // Where it came from: a place in the built program.
  expect(log).toMatch(/failed: I18nError error\.\S+\n\s+at .+main\.js:\d+:\d+/);
});
