import { test, expect } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  REFUSAL_ENGLISH,
  LedgerRefusedError,
  ImportRefusedError,
  liveRefusal,
  importRefusal,
  type RefusalCode,
} from './refusal';
import type { Probe } from './version-probe';

// Every refusal is a plain sentence that says nothing in the ledger has been
// changed, and none tells the user to delete a file (owner, 2026-12-15). The
// server's English fallback and messages/en.json are the same sentence, and
// zh-CN has each one.

const messages = async (locale: string) =>
  JSON.parse(await fs.readFile(path.join(import.meta.dir, '..', '..', '..', 'messages', `${locale}.json`), 'utf8'));

function at(tree: Record<string, unknown>, key: string): unknown {
  return key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], tree);
}

const codes = Object.keys(REFUSAL_ENGLISH) as RefusalCode[];

test('every refusal says nothing in the ledger has been changed, and never says to delete it', () => {
  for (const code of codes) {
    expect(REFUSAL_ENGLISH[code]).toContain('Nothing in it has been changed.');
    expect(REFUSAL_ENGLISH[code]).not.toMatch(/\brm\b|delete/i);
  }
});

test('messages/en.json carries the same sentences, and zh-CN translates each', async () => {
  const en = await messages('en');
  const zh = await messages('zh-CN');
  for (const code of codes) {
    expect(at(en, code)).toBe(REFUSAL_ENGLISH[code]);
    expect(at(zh, code)).toContain('其中的内容未作任何更改。');
  }
});

test('the notice and the kept-copy label exist in both languages', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const m = await messages(locale);
    for (const key of ['ledgerNotice.hint', 'ledgerNotice.action', 'settings.account.backup.restore.kept']) {
      expect(typeof at(m, key)).toBe('string');
    }
  }
});

test('each refusal maps to its code', () => {
  const file: Probe = { kind: 'file', schema: 'x', contract: 'x', floor: '2027-01-10T00:00:00Z', freshVisit: false, lowered: false };
  expect(liveRefusal(file, { refuse: 'needsNewerApp', floor: '2027-01-10T00:00:00Z' })).toMatchObject({
    code: 'error.ledgerRefused.needsNewerApp',
    params: { floor: '2027-01-10T00:00:00Z' },
  });
  expect(liveRefusal({ kind: 'preDoubleEntry' }, { refuse: 'predatesDoubleEntry' }).code).toBe(
    'error.ledgerRefused.predatesDoubleEntry',
  );
  expect(liveRefusal({ kind: 'malformed', reason: 'cannotOpen' }, { refuse: 'unreadableVersion' }).code).toBe(
    'error.ledgerRefused.unreadable',
  );
  expect(liveRefusal({ kind: 'busy' }, { refuse: 'busy' }).code).toBe('error.ledgerBusy');
  const interrupted = new LedgerRefusedError('interruptedImport', file);
  expect(interrupted.code).toBe('error.ledgerRefused.interruptedImport');
  expect(interrupted.message).toBe(REFUSAL_ENGLISH['error.ledgerRefused.interruptedImport']);
  expect(interrupted.status).toBe(409);
  expect(liveRefusal({ kind: 'busy' }, { refuse: 'busy' })).not.toBeInstanceOf(LedgerRefusedError);

  for (const [reason, code] of [
    ['needsNewerApp', 'error.importRefused.needsNewerApp'],
    ['noLedger', 'error.importRefused.noLedger'],
    ['busy', 'error.importRefused.busy'],
    ['predatesDoubleEntry', 'error.importRefused.predatesDoubleEntry'],
    ['unreadableVersion', 'error.importRefused.unreadable'],
  ] as const) {
    const e = importRefusal(reason === 'needsNewerApp' ? { refuse: reason, floor: 'f' } : { refuse: reason });
    expect(e).toBeInstanceOf(ImportRefusedError);
    expect(e.code).toBe(code);
    expect(e.message).toBe(REFUSAL_ENGLISH[code]);
  }
});
