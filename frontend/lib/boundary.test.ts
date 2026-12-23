// The server and the screens are two programs in the making (#1066). What both use is in
// shared/, and neither reaches into the other. This reads the imports of the source files in
// app/, components/, lib/, shared/ and beside them, type-only ones too: a type taken from the other side ties the two together as much as code.
//
// Which side a file is on isn't listed anywhere, it follows from what uses it:
// - the server is what app/api, lib/db and the files beside the folders (proxy.ts) reach,
// - the screens are what the pages, components/ and lib/store reach,
// - a file both reach belongs in shared/.
// The *.config files and scripts/ are on neither side.
//
// Test files (*.test, *.fixtures) may import anything, both sides at once is often their
// point. So nothing else may import one: what it reaches isn't looked at. Those in shared/ are
// the exception: they move out with it, so they import only
// shared/, bun:test and Node. JSON (data/, messages/) is no code and stays where it is.

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';

const ROOT = join(import.meta.dir, '..');
type Sources = Map<string, string>;

const isTest = (f: string) => /\.(test|fixtures)\.tsx?$/.test(f);
const inShared = (f: string) => f.startsWith('shared/');
const isServer = (f: string) => f.startsWith('app/api/') || f.startsWith('lib/db/') || !f.includes('/');
const isScreens = (f: string) =>
  (f.startsWith('app/') && !f.startsWith('app/api/')) || f.startsWith('components/') || f.startsWith('lib/store/');

function readSources(): Sources {
  const out: Sources = new Map();
  for (const top of ['app', 'components', 'lib', 'shared']) {
    for (const f of readdirSync(join(ROOT, top), { recursive: true }) as string[]) {
      if (/\.[cm]?[jt]sx?$/.test(f)) out.set(posix.join(top, f), readFileSync(join(ROOT, top, f), 'utf8'));
    }
  }
  for (const f of readdirSync(ROOT)) {
    if (/\.[cm]?[jt]sx?$/.test(f) && !/\.config\.|\.d\.ts$/.test(f)) out.set(f, readFileSync(join(ROOT, f), 'utf8'));
  }
  return out;
}

/** What a file names in an import of any form: `import`, `import type`, `export … from`,
 *  `import()`, `require()`, `require.resolve()`, `import('…').T`. Null stands for one that can't be read, as its
 *  name is computed. */
function importsOf(file: string, source: string): (string | null)[] {
  const out: (string | null)[] = [];
  const name = (n: ts.Node | undefined) => out.push(n && ts.isStringLiteralLike(n) ? n.text : null);
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n)) name(n.moduleSpecifier);
    else if (ts.isExportDeclaration(n) && n.moduleSpecifier) name(n.moduleSpecifier);
    else if (ts.isExternalModuleReference(n)) name(n.expression);
    else if (ts.isImportTypeNode(n)) name(ts.isLiteralTypeNode(n.argument) ? n.argument.literal : undefined);
    else if (ts.isCallExpression(n)
      && (n.expression.kind === ts.SyntaxKind.ImportKeyword || /^require(\.resolve)?$/.test(n.expression.getText(tree)))) {
      name(n.arguments[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(tree);
  return out;
}

/** The file an import leads to; null for a package. Undefined when there is no such file. */
function resolve(sources: Sources, from: string, spec: string): string | null | undefined {
  if (!/^(@|\.{1,2})(\/|$)/.test(spec)) return null;
  const base = spec.startsWith('@') ? spec.slice(2) : posix.join(posix.dirname(from), spec);
  if (/\.(json|css)$/.test(base)) return null;
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((f) => sources.has(f));
}

/** Read once: each planted import below checks the whole tree again. */
const read = new Map<string, (string | null)[]>();
function cachedImports(file: string, source: string): (string | null)[] {
  const key = `${file}\n${source}`;
  const known = read.get(key) ?? importsOf(file, source);
  read.set(key, known);
  return known;
}

function boundaryProblems(sources: Sources): string[] {
  const problems: string[] = [];
  const edges = new Map<string, string[]>();
  for (const [file, source] of sources) {
    if (isTest(file) && !inShared(file)) continue;
    const to: string[] = [];
    for (const spec of cachedImports(file, source)) {
      const target = spec === null ? undefined : resolve(sources, file, spec);
      if (target && isTest(target) && !isTest(file)) {
        problems.push(`${file} imports ${spec}: only tests import a test file`);
        continue;
      }
      if (inShared(file) && !(target && inShared(target))) {
        if (!(isTest(file) && spec && /^(bun:test$|node:)/.test(spec))) problems.push(`${file} imports ${spec}: shared/ imports only shared/`);
      } else if (target === undefined) {
        problems.push(`${file} imports ${spec}: can't tell what that is`);
      } else if (target && inShared(target) && !spec!.startsWith('@/shared/')) {
        problems.push(`${file} imports ${spec}: write @/shared/…`);
      }
      if (target) to.push(target);
    }
    edges.set(file, to);
  }

  /** Every file these use, each with the one that uses it. It stops where it crosses to the
   *  other side, so one wrong import is one problem. shared/ is held to its own rule. */
  const reach = (isRoot: (f: string) => boolean, isOther: (f: string) => boolean) => {
    const from = new Map<string, string>([...edges.keys()].filter((f) => isRoot(f) && !isTest(f)).map((f) => [f, f]));
    for (const file of from.keys()) {
      if (isOther(file)) continue;
      for (const to of edges.get(file) ?? []) if (!inShared(to) && !from.has(to)) from.set(to, file);
    }
    return from;
  };
  const server = reach(isServer, isScreens);
  const screens = reach(isScreens, isServer);
  for (const [file, by] of server) {
    if (isScreens(file)) problems.push(`${by} imports ${file}: the server imports no page, component or store`);
    else if (!isServer(file) && screens.has(file)) problems.push(`${file} is used by the server (${by}) and the screens (${screens.get(file)}): it belongs in shared/`);
  }
  for (const [file, by] of screens) {
    if (isServer(file)) problems.push(`${by} imports ${file}: the screens import nothing of the server`);
  }
  return problems;
}

const sources = readSources();

test('the server and the screens meet only in shared/', () => {
  expect([...sources.keys()].filter(inShared).length).toBeGreaterThan(30);
  expect(boundaryProblems(sources)).toEqual([]);
});

describe('a planted import is found', () => {
  /** The problems it adds. A real one is the test above's to report. */
  const planted = (file: string, code: string) => {
    expect(sources.has(file)).toBe(true);
    const before = boundaryProblems(sources);
    return boundaryProblems(new Map(sources).set(file, `${sources.get(file)}\n${code}`)).filter((p) => !before.includes(p));
  };
  const server = 'the server imports no page, component or store';
  const screens = 'the screens import nothing of the server';
  const shared = 'shared/ imports only shared/';
  const tests = 'only tests import a test file';

  test.each([
    // [where, what, why it is refused]
    ['lib/db/state.ts', `import { useFinanceStore } from '@/lib/store';`, server],
    ['lib/db/state.ts', `import type { FinanceState } from '../store/state';`, server],
    ['app/api/state/route.ts', `import { Money } from '@/components/primitives';`, server],
    ['app/api/state/route.ts', `type P = typeof import('@/app/(main)/accounts/page');`, server],
    ['lib/rates/refresh.ts', `import type { FinanceState } from '@/lib/store/state';`, server],
    ['proxy.ts', `import { useFinanceStore } from './lib/store';`, server],

    ['components/account-form.tsx', `import { withDb } from '@/lib/db/core/server';`, screens],
    ['components/account-form.tsx', `import type { Exec } from '../lib/db/core/repo';`, screens],
    ['app/(main)/accounts/page.tsx', `import type { DbAudit } from '@/lib/db/core/server';`, screens],
    ['lib/store/hydrate.ts', `export type { GET } from '@/app/api/state/route';`, screens],
    ['lib/api-client.ts', `const m = () => import('@/lib/db/mutate');`, screens],
    ['lib/insights.ts', `type E = import('@/lib/db/core/repo').Exec;`, screens],

    ['shared/round.ts', `import type { FinanceState } from '@/lib/store/state';`, shared],
    ['shared/round.ts', `import { Money } from '@/components/primitives';`, shared],
    ['shared/round.ts', `import type { Exec } from '@/lib/db/core/repo';`, shared],
    ['shared/round.ts', `import type { GET } from '../app/api/state/route';`, shared],
    ['shared/round.ts', `import { cn } from '@/lib/utils';`, shared],
    ['shared/round.ts', `import type { NextRequest } from 'next/server';`, shared],
    ['shared/round.ts', `import type { ReactNode } from 'react';`, shared],
    ['shared/round.ts', `import { create } from 'zustand';`, shared],
    ['shared/round.ts', `const Db = require('better-sqlite3');`, shared],
    ['shared/round.ts', `const m = () => import('bun:sqlite');`, shared],
    ['shared/round.ts', `import { readFileSync } from 'node:fs';`, shared],
    ['shared/round.test.ts', `import { fmtNative } from '@/lib/data';`, shared],

    ['components/account-form.tsx', `export { ledgerServer } from '@/lib/ledger-server.fixtures';`, tests],
    ['lib/db/state.ts', `import type { Dump } from './ledger-file.fixtures';`, tests],
    ['shared/select.ts', `import { makeTx } from '@/shared/select.fixtures';`, tests],
    ['components/account-form.tsx', `const at = require.resolve('@/lib/db/mutate');`, screens],

    ['components/account-form.tsx', `import { errorResponse } from '@/lib/api-error';`, 'it belongs in shared/'],
    ['lib/db/state.ts', `import type { MutateOptions } from '@/lib/mutate-body';`, 'it belongs in shared/'],
    ['lib/insights.ts', `import { r2 } from '../shared/round';`, 'write @/shared/…'],
    ['lib/insights.ts', `const m = (name: string) => import(name);`, `can't tell what that is`],
  ])('%s: %s', (file, code, why) => {
    const found = planted(file, code);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(why);
  });
});
