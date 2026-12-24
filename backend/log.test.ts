// What is logged of a fault: enough to find it, and nothing of what the ledger holds.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { I18nError } from '@/shared/i18n-error';
import { logFault } from './log';

let said: string[];
const { error } = console;
beforeEach(() => { said = []; console.error = (...args: unknown[]) => { said.push(args.map(String).join(' ')); }; });
afterEach(() => { console.error = error; });
const logged = (err: unknown) => { said = []; logFault('POST /api/mutate (x) failed', err); return said.join('\n'); };

test('a refusal: its code and its place, not its words or what it is about', () => {
  const text = logged(new I18nError('error.account.inBudget', { name: 'Secret Clinic', amount: 4321.09 }, 'The budget "Secret Clinic" has 4321.09'));
  expect(text.split('\n')[0]).toBe('POST /api/mutate (x) failed: I18nError error.account.inBudget');
  expect(text).toMatch(/\n\s+at .*log\.test\.ts:\d+/);
  expect(text).not.toMatch(/Secret|Clinic|4321/);
});

test('what quotes its input: damaged JSON, a message over several lines, one that looks like a place', () => {
  let damaged: unknown;
  try { JSON.parse('{"merchant": Secret Clinic 4321.09}'); } catch (err) { damaged = err; }
  for (const err of [damaged, new Error('Secret Clinic\n    at Secret Clinic (4321.09)\nmore'), new Error('a\n    at Secret Clinic:4321'), new TypeError('Secret Clinic')]) {
    const text = logged(err);
    expect(text).not.toMatch(/Secret|Clinic|4321/);
    expect(text).toContain((err as Error).name);
  }
});

test('codes and names are taken only when they are words', () => {
  const odd = Object.assign(new Error('x'), { name: 'Secret Clinic', code: 'Secret Clinic 4321', syscall: 'open' });
  expect(logged(odd).split('\n')[0]).toBe('POST /api/mutate (x) failed: Error open');
  expect(logged('Secret Clinic')).toBe('POST /api/mutate (x) failed: threw string');
  expect(logged(null)).toBe('POST /api/mutate (x) failed: threw null');
});

test('SQLite’s words about a constraint name columns, and stay; its others can quote a value', () => {
  const sqlite = (message: string) => Object.assign(new Error(message), { name: 'SqliteError', code: 'SQLITE_CONSTRAINT_UNIQUE' });
  expect(logged(sqlite('UNIQUE constraint failed: tags.ledger_id, tags.name'))).toContain('SqliteError SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: tags.ledger_id, tags.name');
  expect(logged(sqlite('near "Secret Clinic": syntax error'))).not.toContain('Secret');
  expect(logged(sqlite("UNIQUE constraint failed: tags.name = 'Secret Clinic'"))).not.toContain('Secret');
});

test('the cause as well, once, and without its words', () => {
  const cause = Object.assign(new Error("ENOENT: no such file, open '/Secret Clinic.pdf'"), { code: 'ENOENT', syscall: 'open' });
  const text = logged(new Error('Secret Clinic', { cause }));
  expect(text).toContain('because of Error ENOENT open');
  expect(text).not.toContain('Secret');
  const ring: { cause?: unknown } & Error = new Error('a'); ring.cause = ring;
  expect(logged(ring).match(/because of/g)).toBeNull();
});
