// Every translatable error code the server can throw must have a catalog
// entry in both shipped locales — ZH falls back to EN silently otherwise, so
// a missing key leaves Chinese users reading English.
import { test, expect } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import en from '@/shared/messages/en.json';
import zh from '@/shared/messages/zh-CN.json';

const ROOT = join(import.meta.dir, '../..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'messages' || name === '.next') continue;
      sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function collectCodes(): Set<string> {
  const codes = new Set<string>();
  // Only the server's error surface: backend/db + shared/i18n-error.ts. UI code may
  // mention error keys in comments or handling branches.
  const files = [
    ...sourceFiles(join(ROOT, 'backend/db')),
    join(ROOT, 'shared/i18n-error.ts'),
  ];
  for (const file of files) {
    const src = stripComments(readFileSync(file, 'utf8'));
    for (const m of src.matchAll(/['"`](error\.[a-z0-9_.]+)['"`]/gi)) {
      const code = m[1];
      // Prefixes used with startsWith are checked elsewhere; skip dotted tails.
      if (code.endsWith('.')) continue;
      codes.add(code);
    }
  }
  return codes;
}

function hasKey(obj: unknown, dotKey: string): boolean {
  let cur: unknown = obj;
  for (const part of dotKey.split('.')) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) return false;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' && cur.length > 0;
}

test('every translatable error code has an English and Chinese message', () => {
  const codes = collectCodes();
  // Guard against the regex silently matching nothing.
  expect(codes.size).toBeGreaterThan(30);
  const missing: string[] = [];
  for (const code of [...codes].sort()) {
    if (!hasKey(en, code)) missing.push(`en:${code}`);
    if (!hasKey(zh, code)) missing.push(`zh:${code}`);
  }
  expect(missing).toEqual([]);
});

test('notInterledger has its own code, not the transaction-not-found one', () => {
  const src = readFileSync(join(ROOT, 'backend/db/domain/transfers/errors.ts'), 'utf8');
  expect(src).toContain("notInterledger: 'error.interledger.notInterledger'");
  expect(src).not.toMatch(/notInterledger:\s*'error\.notFound\.transaction'/);
  expect(hasKey(en, 'error.interledger.notInterledger')).toBe(true);
  expect(hasKey(zh, 'error.interledger.notInterledger')).toBe(true);
});
