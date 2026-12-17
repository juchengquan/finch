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
  LOWERED_HELD_CODE,
  loweredHeldEnglish,
  ImportOverwriteError,
  OVERWRITE_CHANGES_CODE,
  OVERWRITE_UNKNOWN_CODE,
  overwriteEnglish,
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

test("the held ledger's message is open question 12 (c), worded as the owner chose, in both languages", async () => {
  const en = await messages('en');
  const zh = await messages('zh-CN');
  expect(at(en, LOWERED_HELD_CODE)).toBe(
    'An older version of finch changed this ledger, and finch found {count, plural, one {# new problem} other {# new problems}}. Upgrade anyway (finch keeps a copy first), restore a backup, or export a copy to keep it.',
  );
  expect(loweredHeldEnglish(2)).toBe(
    'An older version of finch changed this ledger, and finch found 2 new problems. Upgrade anyway (finch keeps a copy first), restore a backup, or export a copy to keep it.',
  );
  expect(loweredHeldEnglish(1)).toContain('found 1 new problem.');
  expect(String(at(zh, LOWERED_HELD_CODE))).toContain('{count}');
  expect(String(at(en, LOWERED_HELD_CODE))).not.toMatch(/delete/i);
  // Q12 (a), (b): the one-time notices.
  expect(at(en, 'ledgerNotice.olderVersionClean')).toBe(
    'An older version of finch opened this ledger. finch has checked it and found no problems.',
  );
  expect(at(en, 'ledgerNotice.olderVersionProblems')).toBe(
    'An older version of finch opened this ledger. finch found {count, plural, one {# problem} other {# problems}}: see Settings › Account.',
  );
  for (const key of ['ledgerNotice.olderVersionClean', 'ledgerNotice.olderVersionProblems', 'ledgerNotice.upgradeAnyway', 'error.upgradeAnyway.notHeld', 'settings.account.backup.audit.broughtBackTable']) {
    expect(typeof at(zh, key)).toBe('string');
  }
});

test('the overwrite warning: the same sentences on the server and in en.json, zh-CN for each, and the dialog\'s words', async () => {
  const en = await messages('en');
  const zh = await messages('zh-CN');
  expect(at(en, OVERWRITE_CHANGES_CODE)).toBe(
    "You'll lose {count, plural, one {# change} other {# changes}} made since this backup. Your ledger hasn't been replaced yet. Nothing in it has been changed.",
  );
  expect(overwriteEnglish(4)).toBe("You'll lose 4 changes made since this backup. Your ledger hasn't been replaced yet. Nothing in it has been changed.");
  expect(overwriteEnglish(1)).toContain("You'll lose 1 change made since");
  expect(at(en, OVERWRITE_UNKNOWN_CODE)).toBe(overwriteEnglish(null));
  expect(String(at(zh, OVERWRITE_CHANGES_CODE))).toContain('{count}');
  for (const code of [OVERWRITE_CHANGES_CODE, OVERWRITE_UNKNOWN_CODE]) {
    expect(String(at(zh, code))).toContain('其中的内容未作任何更改。');
    expect(String(at(en, code))).not.toMatch(/delete/i);
  }
  for (const key of ['title', 'confirm', 'busy']) {
    expect(typeof at(en, `settings.account.backup.overwrite.${key}`)).toBe('string');
    expect(typeof at(zh, `settings.account.backup.overwrite.${key}`)).toBe('string');
  }
  const e = new ImportOverwriteError(3);
  expect({ status: e.status, code: e.code, params: e.params }).toEqual({ status: 409, code: OVERWRITE_CHANGES_CODE, params: { count: 3 } });
  expect(new ImportOverwriteError(null).params).toEqual({});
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
