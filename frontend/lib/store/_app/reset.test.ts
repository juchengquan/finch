// "Start over with sample data": the ledger on screen stays until finch has answered. Rows of the
// sample put there meanwhile could be opened, and a ledger begun from it has the same ids.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ForeignAnswer, asFinch, finchAnswer } from '@/lib/answer.fixtures';
import { makeTx } from '@/lib/dom.fixtures';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/shared/types/scheduled';

const g = globalThis as { window?: EventTarget };
let respond: () => Response | Promise<Response>;
const { fetch: realFetch } = globalThis;
const { error: consoleError } = console;
const before = useFinanceStore.getState();
const own = { transactions: [makeTx({ id: 'mine' })], scheduled: [{ id: 'my-rent', name: 'My rent' } as ScheduledTemplate] };
beforeEach(() => {
  g.window = new EventTarget();
  console.error = () => {};
  globalThis.fetch = (async () => asFinch(await respond())) as unknown as typeof fetch;
  useFinanceStore.setState(own);
});
afterEach(() => {
  delete g.window;
  console.error = consoleError;
  globalThis.fetch = realFetch;
  useFinanceStore.setState(before, true);
});
const shown = () => { const { transactions, scheduled } = useFinanceStore.getState(); return { transactions, scheduled }; };

test('while it is on its way, without an answer, and refused: the ledger’s own rows', async () => {
  for (const [name, answer, status] of [
    ['no answer', () => { throw new TypeError('Failed to fetch'); }, undefined],
    ['of something else', () => new ForeignAnswer(null, { status: 502 }), undefined],
    ['refused', () => finchAnswer('{"error":{"message":"no"}}', { status: 409 }), 409],
    ['a fault', () => finchAnswer('{"error":{"message":"no"}}', { status: 500 }), 500],
  ] as const) {
    let go!: () => void;
    const held = new Promise<void>((done) => { go = done; });
    respond = async () => { await held; return answer(); };
    const result = useFinanceStore.getState().reset();
    await Bun.sleep(5);
    expect([name, shown()]).toEqual([name, own]);
    go();
    expect(await result).toMatchObject({ ok: false, error: status === undefined ? expect.any(TypeError) : { status } });
    expect([name, shown()]).toEqual([name, own]);
  }
});

test('done: what the answer has', async () => {
  const fresh = { transactions: [makeTx({ id: 't01', merchant: 'From the answer' })], scheduled: [{ id: 'rt-rent', name: 'From the answer too' } as ScheduledTemplate] };
  respond = () => finchAnswer(JSON.stringify(fresh));
  expect(await useFinanceStore.getState().reset()).toMatchObject({ ok: true });
  expect(shown()).toEqual(fresh);
});

test('nothing in the store but its beginning reads the sample', async () => {
  const folder = `${import.meta.dir}/..`;
  const readers = [];
  for (const file of new Bun.Glob('**/*.ts').scanSync(folder)) {
    if (!file.endsWith('.test.ts') && /shared\/data\/|initialState|\bMOCK\b|\bLEDGER\b/.test(await Bun.file(`${folder}/${file}`).text())) readers.push(file);
  }
  expect(readers.sort()).toEqual(['index.ts', 'initial.ts']);
});
