// The API is what shared/api describes: every route is there, held to its entry by its
// types, and the screens reach the server in one way only. A test and not only types,
// because `tsc` can't miss a file nobody told it about.

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { answer, bodyOf, fileAnswer, formOf, queryOf, type ApiAnswer } from '@/backend/api-route';
import { errorMessage, errorText } from '@/backend/api-error';
import { attachmentUrl, callApi, mutate } from '@/lib/api-client';
import { trySync } from '@/lib/store/hydrate';
import { apiPath, type ApiRoute } from '@/shared/api';
import { BASE_PATH } from '@/shared/base-path';
import type { RateStatus } from '@/shared/types/rates';

const ROOT = join(import.meta.dir, '../..');
const filesIn = (top: string) => (readdirSync(join(ROOT, top), { recursive: true }) as string[]).map((f) => posix.join(top, f));
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const parse = (file: string, source: string) =>
  ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** `tsc` wants every entry of `Api` here, and no other. */
const DESCRIBED: Record<ApiRoute, true> = {
  'GET /api/state': true,
  'POST /api/mutate': true,
  'GET /api/accounts/archived': true,
  'POST /api/attachments': true,
  'GET /api/attachments/[id]': true,
  'GET /api/rates': true,
  'POST /api/rates': true,
  'PUT /api/rates': true,
  'GET /api/export': true,
  'GET /api/export/metadata': true,
  'GET /api/export/transactions': true,
  'GET /api/export/report': true,
  'POST /api/import': true,
  'GET /api/backups': true,
  'POST /api/backups': true,
  'GET /api/backups/[name]': true,
  'DELETE /api/backups/[name]': true,
  'POST /api/restore-backup': true,
  'GET /api/db-info': true,
  'POST /api/ledger-notice': true,
  'POST /api/upgrade-anyway': true,
  'GET /api/health': true,
};

describe('the routes', () => {
  /** Parsing of a request a route does itself, which steps around its described types: the
   *  body helpers (`bodyOf`, `formOf`, `queryOf`) are the only way in. */
  function direct(file: string, source: string): string[] {
    const out: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const method = n.expression.name.text;
        const on = n.expression.expression.getText();
        if ((method === 'json' || method === 'formData') && on !== 'Response') out.push(`${file}: ${n.getText().slice(0, 60)}`);
      }
      if (ts.isNewExpression(n) && n.expression.getText() === 'URL') out.push(`${file}: ${n.getText().slice(0, 60)}`);
      ts.forEachChild(n, visit);
    };
    visit(parse(file, source));
    return out;
  }
  /** What a route file exports as a handler, and what is wrong with how it does. */
  function handlers(file: string, source: string): { routes: string[]; problems: string[] } {
    const path = `/${file.replace(/^backend\//, '').replace(/\/route\.tsx?$/, '')}`;
    const routes: string[] = [];
    const problems: string[] = direct(file, source);
    for (const node of parse(file, source).statements) {
      if (!ts.canHaveModifiers(node) || !ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) problems.push(`${file}: ${node.getText()}`);
        continue;
      }
      if (!ts.isFunctionDeclaration(node)) {
        // A handler is written as a function, so that its type is read below.
        problems.push(`${file}: ${node.getText().slice(0, 60)}`);
        continue;
      }
      const route = `${node.name!.text} ${path}`;
      routes.push(route);
      if (node.type?.getText() !== `Promise<ApiAnswer<'${route}'>>`) problems.push(`${file}: ${node.name!.text} returns Promise<ApiAnswer<'${route}'>>`);
    }
    return { routes, problems };
  }
  const files = filesIn('backend/api').filter((f) => /\.[cm]?[jt]sx?$/.test(f));

  /** What a route that opens the ledger leaves out of its error handling: it must answer a
   *  refused, busy or stopping ledger as those are (409, 503), not as a bare 500. The
   *  functions that open nothing are named. */
  const OPENS_NOTHING = new Set(['ledgerStatus', 'backendVersion']);
  function unmapped(file: string, source: string): string[] {
    const imported = parse(file, source).statements.flatMap((n) => ts.isImportDeclaration(n) && n.moduleSpecifier.getText().replaceAll(/['"]/g, '') === '@/backend/db/core/server'
      ? (n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings) ? n.importClause.namedBindings.elements.map((e) => e.name.text) : [])
      : []);
    if (!imported.some((name) => !OPENS_NOTHING.has(name))) return [];
    if (/ledgerUnavailableResponse\s*\(|errorResponse\s*\(/.test(source)) return [];
    return [`${file}: opens the ledger (${imported.join(', ')}) but answers its refusals as a plain 500`];
  }

  test('each that opens the ledger maps its refusals', () => {
    expect(files.map((f) => unmapped(f, read(f))).flat()).toEqual([]);
  });

  test.each([
    // [what, why it is found]
    [`import { withDb } from '@/backend/db/core/server';
export async function GET() { return withDb(async () => answer({})); }`, 'opens the ledger'],
    [`import { takeLedgerNotice } from '@/backend/db/core/server';
export async function POST() { return answer({ notice: await takeLedgerNotice() }); }`, 'opens the ledger'],
    [`import { ledgerStatus } from '@/backend/db/core/server';
export async function GET() { return answer(await ledgerStatus()); }`, null],
    [`import { readState } from '@/backend/db/core/server';
export async function GET() { try { return answer(await readState()); } catch (err) { const no = ledgerUnavailableResponse(err); if (no) return no; return errorMessage('no', 500); } }`, null],
  ])('a route that opens the ledger is held to it: %s', (source, why) => {
    const found = unmapped('backend/api/x/route.ts', source.replaceAll('\n', '\n'));
    expect(found.length).toBe(why ? 1 : 0);
    if (why) expect(found[0]).toContain(why);
  });

  test('are the described ones, each held to its own entry', () => {
    expect(files.filter((f) => !f.endsWith('/route.ts'))).toEqual([]);
    const found = files.map((f) => handlers(f, read(f)));
    expect(found.flatMap((f) => f.problems)).toEqual([]);
    expect(found.flatMap((f) => f.routes).sort()).toEqual(Object.keys(DESCRIBED).sort());
  });

  // Next.js serves what is in frontend/app/api: for each route a file that only passes on
  // backend/api's handlers, with the settings Next.js reads.
  test('are served by Next.js as they are', () => {
    const served = filesIn('frontend/app/api').filter((f) => /\.[^/]+$/.test(f));
    expect(served.sort()).toEqual(files.map((f) => f.replace(/^backend\//, 'frontend/app/')).sort());
    for (const f of files) {
      const methods = handlers(f, read(f)).routes.map((r) => r.split(' ')[0]);
      expect(read(f.replace(/^backend\//, 'frontend/app/'))).toBe(
        `export { ${methods.join(', ')} } from '@/${f.replace(/\.ts$/, '')}';\n\nexport const runtime = 'nodejs';\nexport const dynamic = 'force-dynamic';\n`,
      );
    }
  });

  test.each([
    `export async function GET() { return Response.json({}); }`,
    `export async function GET(): Promise<Response> { return Response.json({}); }`,
    `export async function GET(): Promise<ApiAnswer<'GET /api/state'>> { return answer({}); }`,
    `export const GET = async () => Response.json({});`,
    `export { GET } from '../state/route';`,
  ])('one that gets out of it is found: %s', (source) => {
    expect(handlers('backend/api/rates/route.ts', source).problems).toHaveLength(1);
  });

  test.each([
    `const body = await req.json();`,
    `const form = await req.formData();`,
    `const url = new URL(req.url);`,
  ])('a route that parses its request itself is found: %s', (code) => {
    const source = `export async function GET(req: Request): Promise<ApiAnswer<'GET /api/rates'>> { ${code} return answer<'GET /api/rates'>({} as never); }`;
    expect(handlers('backend/api/rates/route.ts', source).problems).toHaveLength(1);
    expect(handlers('backend/api/rates/route.ts', source).problems[0]).toContain('backend/api/rates/route.ts');
  });
});

describe('the screens', () => {
  const CLIENT = 'frontend/lib/api-client.ts';
  /** What reaches a server by itself, and an address of the API: for `<img>`, a link or a
   *  form it takes no call at all. */
  function around(file: string, source: string): string[] {
    const found: string[] = [];
    const visit = (n: ts.Node) => {
      const text = n.getText();
      if (ts.isIdentifier(n) && /^(fetch|XMLHttpRequest|sendBeacon|EventSource|WebSocket)$/.test(text)) found.push(text);
      if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n) || ts.isJsxText(n)) && /^(\/?finch)?\/api(\/|$)/.test(n.text)) found.push(n.text);
      ts.forEachChild(n, visit);
    };
    visit(parse(file, source));
    return found.map((what) => `${file}: ${what}`);
  }
  // All of frontend/ but the routes; lib/boundary.test.ts keeps the server's code out of it.
  const sources = new Map(['frontend/app', 'frontend/components', 'frontend/lib', 'shared'].flatMap(filesIn)
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|fixtures)\.tsx?$/.test(f) && !f.startsWith('frontend/app/api/'))
    .map((f) => [f, read(f)]));
  const screens = [...sources.keys()];

  test('ask the server through lib/api-client.ts, and nowhere else', () => {
    expect(screens.length).toBeGreaterThan(250);
    expect(screens).toContain(CLIENT);
    expect(screens.filter((f) => f !== CLIENT).flatMap((f) => around(f, sources.get(f)!))).toEqual([]);
    expect(around(CLIENT, sources.get(CLIENT)!)).toEqual([`${CLIENT}: fetch`]);
  });

  test('attachmentUrl is the described attachment route, its bracket filled', () => {
    // The way a receipt's bytes are reached by <img> and a link: the route's own key,
    // passed to apiPath, not a path written out again here.
    const key: ApiRoute = 'GET /api/attachments/[id]';
    expect(DESCRIBED[key]).toBe(true);
    expect(sources.get(CLIENT)).toContain(`apiPath('${key}', { id })`);
    expect(attachmentUrl('a b/c')).toBe(`${BASE_PATH}${apiPath(key, { id: 'a b/c' })}`);
    expect(attachmentUrl('a b/c')).toBe(`${BASE_PATH}/api/attachments/a%20b%2Fc`);
    expect(apiPath('GET /api/rates')).toBe('/api/rates');
    expect(() => apiPath(key, {})).toThrow(/parameter named id/);
  });

  test('a route key always names a method and a path', () => {
    for (const route of Object.keys(DESCRIBED) as ApiRoute[]) expect(route).toMatch(/^(GET|POST|PUT|DELETE) \/api\//);
  });

  test.each([
    `const r = await fetch(url);`,
    `const r = await window.fetch(url);`,
    `const f = globalThis['fetch' as const]; navigator.sendBeacon(url);`,
    `const x = new XMLHttpRequest();`,
    'const src = `${BASE_PATH}/api/export`;',
    `const el = <a href="/finch/api/export">x</a>;`,
    `window.open('/api/export');`,
  ])('another way is found: %s', (source) => {
    expect(around('components/x.tsx', source)).toHaveLength(1);
  });
  test('naming a route is not one', () => {
    expect(around('components/x.tsx', `await ask('GET /api/rates', {});`)).toEqual([]);
  });
});

/** Never run: `tsc` reads it, and an error that is expected and doesn't come is one. */
export async function mismatches(req: Request, status: RateStatus): Promise<unknown> {
  const route = {
    // @ts-expect-error a Response made by hand
    a: async (): Promise<ApiAnswer<'GET /api/rates'>> => Response.json(status),
    // @ts-expect-error another route's answer
    b: async (): Promise<ApiAnswer<'GET /api/rates'>> => answer<'PUT /api/rates'>(status),
    // @ts-expect-error plain text, where the screens expect the error shape
    c: async (): Promise<ApiAnswer<'GET /api/rates'>> => errorText('no', 400),
    d: async (): Promise<ApiAnswer<'GET /api/rates'>> => errorMessage('no', 400),
    e: async (): Promise<ApiAnswer<'GET /api/attachments/[id]'>> => errorText('no', 404),
  };
  // @ts-expect-error a field is missing
  answer<'POST /api/backups'>({ path: 'x' });
  // @ts-expect-error a field nobody described
  answer<'POST /api/backups'>({ path: 'x', created: true, more: 1 });
  // @ts-expect-error a header nobody described
  answer<'POST /api/mutate'>({} as never, { 'x-finch-other': '1' });
  // @ts-expect-error another kind of file
  fileAnswer<'GET /api/export/report'>('', { 'Content-Type': 'text/csv', 'Content-Disposition': '', 'Cache-Control': '' });
  // @ts-expect-error a header that always comes with it
  fileAnswer<'GET /api/export/report'>('', { 'Content-Type': 'application/pdf', 'Content-Disposition': '' });
  // @ts-expect-error a field the request doesn't have
  void (await bodyOf<'PUT /api/rates'>(req))?.on;
  // @ts-expect-error a part it doesn't have
  (await formOf<'POST /api/import'>(req)).get('files');
  // @ts-expect-error a parameter it doesn't have
  queryOf<'GET /api/export/report'>(req).get('month');

  // @ts-expect-error no such route
  await callApi('GET /api/nothing', {});
  // @ts-expect-error a route's other method
  await callApi('PUT /api/backups', {});
  // @ts-expect-error a field of another type
  await callApi('PUT /api/rates', { body: { auto: 'yes' } });
  // @ts-expect-error no body
  await callApi('PUT /api/rates', {});
  // @ts-expect-error no name
  await callApi('DELETE /api/backups/[name]', {});
  // @ts-expect-error a query the route doesn't have
  await callApi('GET /api/export/report', { query: { month: '2026-01' } });
  // @ts-expect-error a header the answer doesn't have
  (await callApi('GET /api/rates', {})).headers.get('x-finch-undo');
  // @ts-expect-error a field the answer doesn't have
  void (await (await callApi('GET /api/rates', {})).json()).rates;

  // @ts-expect-error no such action
  await mutate('deleteEverything');
  // @ts-expect-error an action without its args
  await trySync('deleteTag');
  // @ts-expect-error an arg by another name
  await trySync('deleteTag', { tagId: 'x' });
  await trySync('reset');
  return route;
}
