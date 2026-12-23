// The server and the screens are two programs in the making (#1066), each in a folder of its
// own: backend/ and frontend/. What both use is in shared/, and neither reaches into the
// other. This reads the imports of the source files in all three, type-only ones too: a type
// taken from the other side ties the two together as much as code.
//
// - shared/ imports only shared/.
// - backend/ imports only backend/, shared/ and the packages in its own package.json. All
//   packages are installed in one place, so a missing entry would go unnoticed here.
// - frontend/ imports nothing of backend/, and backend/ is imported by its two ways in only:
//   the routes in app/api and proxy.ts, which in turn import nothing else of frontend/.
//
// Test files (*.test, *.fixtures) in frontend/ may import anything, both sides at once is often
// their point (lib/both-sides/). So nothing else may import one: what it reaches isn't looked
// at. Those in backend/ and shared/ keep to their folder's rule, and those in shared/ may
// also use bun:test and Node. The *.config files and frontend/scripts/ aren't read.

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';

const ROOT = join(import.meta.dir, '../..');
type Sources = Map<string, string>;

const isTest = (f: string) => /\.(test|fixtures)\.tsx?$/.test(f);
const inShared = (f: string) => f.startsWith('shared/');
const inBackend = (f: string) => f.startsWith('backend/');
const inFrontend = (f: string) => f.startsWith('frontend/');
/** What Next.js calls the server through. */
const isWayIn = (f: string) => f.startsWith('frontend/app/api/') || f === 'frontend/proxy.ts';

function readSources(): Sources {
  const out: Sources = new Map();
  const add = (f: string) => {
    if (/\.[cm]?[jt]sx?$/.test(f) && !/\.config\.|\.d\.ts$/.test(f)) out.set(f, readFileSync(join(ROOT, f), 'utf8'));
  };
  for (const top of ['frontend/app', 'frontend/components', 'frontend/lib', 'backend', 'shared']) {
    for (const f of readdirSync(join(ROOT, top), { recursive: true }) as string[]) if (!f.includes('node_modules')) add(posix.join(top, f));
  }
  for (const f of readdirSync(join(ROOT, 'frontend'))) add(posix.join('frontend', f));
  return out;
}

const backendPackages = Object.keys(JSON.parse(readFileSync(join(ROOT, 'backend/package.json'), 'utf8')).dependencies);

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

/** `backend/…` without the `@/`: the install links the three folders as packages, so it works,
 *  and an editor may write it. */
const isBareFolder = (spec: string) => /^(backend|shared|frontend)(\/|$)/.test(spec);

/** The file an import leads to; null for a package or for JSON and CSS, which are no code.
 *  Undefined when there is no such file. `@/` is what each folder's tsconfig.json makes it. */
function resolve(sources: Sources, from: string, spec: string): string | null | undefined {
  if (!isBareFolder(spec) && !/^(@|\.{1,2})(\/|$)/.test(spec)) return null;
  const base = isBareFolder(spec) ? spec : !spec.startsWith('@') ? posix.join(posix.dirname(from), spec)
    : /^@\/(shared|backend)\//.test(spec) ? spec.slice(2) : inFrontend(from) ? `frontend/${spec.slice(2)}` : undefined;
  if (base === undefined) return undefined;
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

/** Why `file` may not import `spec`, which leads to `target`. */
function refusal(file: string, spec: string | null, target: string | null | undefined): string | undefined {
  if (target && isTest(target) && !isTest(file)) return 'only tests import a test file';
  if (inShared(file)) {
    const allowed = target ? inShared(target) : isTest(file) && spec && /^(bun:test$|node:)/.test(spec);
    if (!allowed) return 'shared/ imports only shared/';
  }
  if (target === undefined) return `can't tell what that is`;
  if (inBackend(file)) {
    if (target && inFrontend(target)) return 'the server imports nothing of frontend/';
    if (target === null && !/^(@|\.{1,2})\//.test(spec!) && !/^(node:|bun$|bun:)/.test(spec!) && !backendPackages.some((p) => spec === p || spec!.startsWith(`${p}/`))) {
      return 'not in backend/package.json';
    }
  } else if (isWayIn(file)) {
    if (target && inFrontend(target)) return 'the server imports nothing of frontend/';
  } else if (target && (inBackend(target) || isWayIn(target))) return 'the screens import nothing of the server';
  const folder = target?.split('/')[0];
  if (folder && (isBareFolder(spec!) || (!spec!.startsWith('@/') && folder !== file.split('/')[0]))) return folder === 'frontend' ? 'write @/…' : `write @/${folder}/…`;
  return undefined;
}

function boundaryProblems(sources: Sources): string[] {
  const problems: string[] = [];
  for (const [file, source] of sources) {
    if (isTest(file) && inFrontend(file)) continue;
    for (const spec of cachedImports(file, source)) {
      const why = refusal(file, spec, spec === null ? undefined : resolve(sources, file, spec));
      if (why) problems.push(`${file} imports ${spec}: ${why}`);
    }
  }
  return problems;
}

const sources = readSources();

test('the server and the screens meet only in shared/', () => {
  expect([...sources.keys()].filter(inShared).length).toBeGreaterThan(30);
  expect([...sources.keys()].filter(inBackend).length).toBeGreaterThan(100);
  expect([...sources.keys()].filter(inFrontend).length).toBeGreaterThan(200);
  expect(boundaryProblems(sources)).toEqual([]);
});

describe('a planted import is found', () => {
  /** The problems it adds. A real one is the test above's to report. */
  const planted = (file: string, code: string) => {
    expect(sources.has(file)).toBe(true);
    const before = boundaryProblems(sources);
    return boundaryProblems(new Map(sources).set(file, `${sources.get(file)}\n${code}`)).filter((p) => !before.includes(p));
  };
  const server = 'the server imports nothing of frontend/';
  const screens = 'the screens import nothing of the server';
  const shared = 'shared/ imports only shared/';
  const tests = 'only tests import a test file';
  const unknown = `can't tell what that is`;

  test.each([
    // [where, what, why it is refused]
    ['backend/db/state.ts', `import { useFinanceStore } from '../../frontend/lib/store';`, server],
    ['backend/db/state.ts', `import type { FinanceState } from '../../frontend/lib/store/state';`, server],
    ['backend/api/state/route.ts', `type P = typeof import('../../../frontend/app/(main)/accounts/page');`, server],
    ['backend/db/reset.test.ts', `import { fmtNative } from '../../frontend/lib/data';`, server],
    ['backend/db/state.ts', `import type { MutateOptions } from '@/lib/mutate-body';`, unknown],
    ['backend/db/state.ts', `import type { NextRequest } from 'next/server';`, 'not in backend/package.json'],
    ['backend/db/state.ts', `import type { ReactNode } from 'react';`, 'not in backend/package.json'],
    ['frontend/app/api/state/route.ts', `import { Money } from '@/components/primitives';`, server],
    ['frontend/proxy.ts', `import { useFinanceStore } from './lib/store';`, server],

    ['frontend/components/account-form.tsx', `import { withDb } from '@/backend/db/core/server';`, screens],
    ['frontend/components/account-form.tsx', `import type { Exec } from '@/backend/db/core/repo';`, screens],
    ['frontend/components/account-form.tsx', `import { errorResponse } from '../../backend/api-error';`, screens],
    ['frontend/components/account-form.tsx', `const at = require.resolve('@/backend/db/mutate');`, screens],
    ['frontend/app/(main)/accounts/page.tsx', `import type { DbAudit } from '@/backend/db/core/server';`, screens],
    ['frontend/lib/store/hydrate.ts', `export type { GET } from '@/app/api/state/route';`, screens],
    ['frontend/lib/api-client.ts', `const m = () => import('@/backend/db/mutate');`, screens],
    ['frontend/lib/insights.ts', `type E = import('@/backend/db/core/repo').Exec;`, screens],

    ['shared/round.ts', `import type { FinanceState } from '../frontend/lib/store/state';`, shared],
    ['shared/round.ts', `import { cn } from '@/lib/utils';`, shared],
    ['shared/round.ts', `import type { Exec } from '@/backend/db/core/repo';`, shared],
    ['shared/round.ts', `import type { NextRequest } from 'next/server';`, shared],
    ['shared/round.ts', `import type { ReactNode } from 'react';`, shared],
    ['shared/round.ts', `import { create } from 'zustand';`, shared],
    ['shared/round.ts', `const Db = require('better-sqlite3');`, shared],
    ['shared/round.ts', `const m = () => import('bun:sqlite');`, shared],
    ['shared/round.ts', `import { readFileSync } from 'node:fs';`, shared],
    ['shared/round.test.ts', `import { fmtNative } from '../frontend/lib/data';`, shared],

    ['frontend/components/account-form.tsx', `export { ledgerServer } from '@/lib/ledger-server.fixtures';`, tests],
    ['backend/db/state.ts', `import type { Dump } from './ledger-file.fixtures';`, tests],
    ['shared/select.ts', `import { makeTx } from '@/shared/select.fixtures';`, tests],

    ['frontend/lib/insights.ts', `import { r2 } from '../../shared/round';`, 'write @/shared/…'],

    // By the name of the package the folder is.
    ['frontend/components/account-form.tsx', `import { withDb } from 'backend/db/core/server';`, screens],
    ['frontend/app/(main)/accounts/page.tsx', `import { withDb } from 'backend/db/core/server';`, screens],
    ['frontend/components/account-form.tsx', `import * as server from 'backend';`, unknown],
    ['frontend/lib/insights.ts', `import { r2 } from 'shared/round';`, 'write @/shared/…'],
    ['frontend/lib/insights.ts', `import { cn } from 'frontend/lib/utils';`, 'write @/…'],
    ['backend/db/state.ts', `import { cn } from 'frontend/lib/utils';`, server],
    ['backend/db/state.ts', `import { r2 } from 'shared/round';`, 'write @/shared/…'],
    ['backend/db/state.ts', `import { parseCsv } from 'backend/csv';`, 'write @/backend/…'],
    ['shared/fx.ts', `import type { Exec } from 'backend/db/core/repo';`, shared],
    ['shared/fx.ts', `import { r2 } from 'shared/round';`, 'write @/shared/…'],
    ['frontend/lib/insights.ts', `const m = (name: string) => import(name);`, unknown],
  ])('%s: %s', (file, code, why) => {
    const found = planted(file, code);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(why);
  });
});
