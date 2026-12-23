// `bun install` clears the packages the old layout left in frontend/node_modules, and only those.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearOldInstall } from '@/scripts/clear-old-install';

let repo: string;
const at = (...parts: string[]) => join(repo, ...parts);
const pkg = (dir: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'package.json'), '{}'); };
beforeEach(() => { repo = mkdtempSync(join(realpathSync(tmpdir()), 'finch-old-install-')); });
afterEach(() => { rmSync(repo, { recursive: true, force: true }); });

test('the old layout’s packages go, and nothing beside them', () => {
  pkg(at('frontend/node_modules/next'));
  pkg(at('frontend/node_modules/react'));
  pkg(at('node_modules/next'));
  mkdirSync(at('frontend/.data'));
  writeFileSync(at('frontend/.data/finch.sqlite3'), 'ledger');
  expect(clearOldInstall(repo)).toBe(true);
  expect(existsSync(at('frontend/node_modules'))).toBe(false);
  expect(existsSync(at('node_modules/next/package.json'))).toBe(true);
  expect(existsSync(at('frontend/.data/finch.sqlite3'))).toBe(true);
  expect(clearOldInstall(repo)).toBe(false);
});

test('a removal that was interrupted is finished the next time', () => {
  const names = ['.bin', '@types', 'autoprefixer', 'next', 'next-intl', 'react', 'zustand'];
  for (const name of names) pkg(at('frontend/node_modules', name));
  // Whichever package it stops at, `next` is still there to say that the rest is to go.
  for (const stuck of names.filter((name) => name !== 'next')) {
    pkg(at('frontend/node_modules', stuck));
    chmodSync(at('frontend/node_modules', stuck), 0o555);
    try {
      expect(() => clearOldInstall(repo)).toThrow();
    } finally {
      chmodSync(at('frontend/node_modules', stuck), 0o755);
    }
    expect(existsSync(at('frontend/node_modules/next/package.json'))).toBe(true);
  }
  expect(clearOldInstall(repo)).toBe(true);
  expect(existsSync(at('frontend/node_modules'))).toBe(false);
});

test('what bun nests there now stays', () => {
  pkg(at('frontend/node_modules/postcss'));
  expect(clearOldInstall(repo)).toBe(false);
  expect(existsSync(at('frontend/node_modules/postcss/package.json'))).toBe(true);
});

test('a link to another checkout’s packages is not followed', () => {
  pkg(at('other/next'));
  mkdirSync(at('frontend'));
  symlinkSync(at('other'), at('frontend/node_modules'));
  expect(clearOldInstall(repo)).toBe(false);
  expect(existsSync(at('other/next/package.json'))).toBe(true);
  rmSync(at('frontend/node_modules'));
  mkdirSync(at('frontend/node_modules'));
  symlinkSync(at('other/next'), at('frontend/node_modules/next'));
  expect(clearOldInstall(repo)).toBe(false);
});

test('`bun install` runs it', async () => {
  const { scripts } = await Bun.file(join(import.meta.dir, '../../package.json')).json();
  expect(scripts).toEqual({ postinstall: 'bun frontend/scripts/clear-old-install.ts' });
});
