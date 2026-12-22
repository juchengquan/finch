// Attaching receipts while creating a transaction: the create must reach the
// server (so the entry exists and its id is known) before any upload, and a
// failed upload must not lose the entry.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { useFinanceStore } from './index';

// syncMutation only runs in a browser; give it a window to dispatch on.
const g = globalThis as { window?: EventTarget };

type Call =
  | { kind: 'create'; action: string; args?: Record<string, unknown> }
  | { kind: 'upload'; transactionId: string; name: string };

let calls: Call[] = [];
let uploadFails: Set<string> = new Set();
let createError: Error | null = null;
let createdEntryId: string | undefined = 'server-entry';

const serverTx = {
  id: 'server-t',
  merchant: 'Cafe',
  category: 'food',
  amount: -5,
  account: 'cc',
  date: '2026-06-01',
};

function attachmentFor(transactionId: string, file: File) {
  return {
    id: `att-${file.name}`,
    ledgerId: 'personal',
    transactionId,
    kind: file.name.endsWith('.pdf') ? 'pdf' : 'image',
    mimeType: file.type,
    byteSize: file.size,
    sha256: 'x',
    originalFilename: file.name,
    createdAt: '2026-06-01T10:00:00.000Z',
  };
}

function errorResponse(message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), { status: 400 });
}

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  g.window = new EventTarget();
  calls = [];
  uploadFails = new Set();
  createError = null;
  createdEntryId = 'server-entry';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/mutate')) {
      const body = JSON.parse(String(init?.body)) as { action: string; args?: Record<string, unknown> };
      calls.push({ kind: 'create', action: body.action, args: body.args });
      if (createError) return errorResponse(createError.message);
      const headers = new Headers();
      if (createdEntryId) headers.set('x-finch-entry-id', createdEntryId);
      return new Response(JSON.stringify({ transactions: [serverTx], attachments: [] }), {
        status: 200,
        headers,
      });
    }
    if (url.endsWith('/api/attachments')) {
      const form = init?.body as FormData;
      const file = form.get('file') as File;
      const transactionId = String(form.get('transactionId'));
      calls.push({ kind: 'upload', transactionId, name: file.name });
      if (uploadFails.has(file.name)) return errorResponse(`rejected ${file.name}`);
      return new Response(
        JSON.stringify({ transactions: [serverTx], attachments: [attachmentFor(transactionId, file)] }),
        { status: 200 },
      );
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  delete g.window;
  globalThis.fetch = realFetch;
});

const draft = {
  merchant: 'Cafe',
  category: 'food',
  amount: -5,
  account: 'cc',
  date: '2026-06-01',
  ledgerId: 'personal',
  pending: false,
};

test('receipts upload only after the create reaches the server, against the server entry id', async () => {
  const files = [
    new File(['a'], 'a.jpg', { type: 'image/jpeg' }),
    new File(['b'], 'b.pdf', { type: 'application/pdf' }),
  ];
  const res = await useFinanceStore.getState().addTransactionWithAttachments(draft, files);

  expect(calls.map((c) => (c.kind === 'create' ? 'create' : `upload:${c.name}`))).toEqual([
    'create',
    'upload:a.jpg',
    'upload:b.pdf',
  ]);
  const uploads = calls.filter((c) => c.kind === 'upload') as Extract<Call, { kind: 'upload' }>[];
  expect(uploads.every((c) => c.transactionId === 'server-entry')).toBe(true);
  expect(res.created).toBe(true);
  expect(res.uploaded).toBe(2);
  expect(res.failed).toEqual([]);
});

test('a failed upload is reported, and the rest of the receipts still upload', async () => {
  // The FIRST file fails: the loop must continue with the second one.
  uploadFails = new Set(['a.jpg']);
  const files = [
    new File(['a'], 'a.jpg', { type: 'image/jpeg' }),
    new File(['b'], 'b.pdf', { type: 'application/pdf' }),
  ];
  const res = await useFinanceStore.getState().addTransactionWithAttachments(draft, files);

  expect(res.created).toBe(true);
  expect(res.entryId).toBe('server-entry');
  expect(res.uploaded).toBe(1);
  expect(res.failed.map((f) => f.file.name)).toEqual(['a.jpg']);
  const uploads = calls.filter((c) => c.kind === 'upload') as Extract<Call, { kind: 'upload' }>[];
  expect(uploads.map((c) => c.name)).toEqual(['a.jpg', 'b.pdf']);
  // The entry is still there: the create was not rolled back by the upload.
  expect(useFinanceStore.getState().transactions.some((t) => t.id === 'server-t')).toBe(true);
});

test('a create whose entry id is missing reports every receipt as failed', async () => {
  createdEntryId = undefined;
  const files = [new File(['a'], 'a.jpg', { type: 'image/jpeg' })];
  const res = await useFinanceStore.getState().addTransactionWithAttachments(draft, files);

  expect(res.created).toBe(true);
  expect(res.entryId).toBeUndefined();
  expect(res.uploaded).toBe(0);
  expect(res.failed.map((f) => f.file.name)).toEqual(['a.jpg']);
  expect(calls.filter((c) => c.kind === 'upload')).toHaveLength(0);
});

test('a successful create swaps the optimistic row for the server one', async () => {
  const res = await useFinanceStore
    .getState()
    .addTransactionWithAttachments(draft, [new File(['a'], 'a.jpg', { type: 'image/jpeg' })]);
  expect(res.created).toBe(true);
  const ids = useFinanceStore.getState().transactions.map((t) => t.id);
  expect(ids).toContain('server-t');
  expect(ids).not.toContain(res.id);
});

test('uploadAttachments finishes receipts against an existing entry', async () => {
  const res = await useFinanceStore
    .getState()
    .uploadAttachments('server-entry', [new File(['a'], 'a.jpg', { type: 'image/jpeg' })]);
  expect(res.uploaded).toBe(1);
  expect(res.failed).toEqual([]);
  expect(calls).toEqual([{ kind: 'upload', transactionId: 'server-entry', name: 'a.jpg' }]);
});

test('a receipt whose answer got lost is not reported as failed: sent again it would be there twice', async () => {
  const served = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/api/state')) {
      const file = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
      return new Response(JSON.stringify({ transactions: [{ ...serverTx, entryId: 'server-entry' }], attachments: [attachmentFor('server-t', file)] }));
    }
    await served(input, init);
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;
  const res = await useFinanceStore.getState().uploadAttachments('server-entry', [
    new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' }),
  ]);
  expect(res.uploaded).toBe(1);
  expect(res.failed.map((f) => f.file.name)).toEqual(['b.jpg']);
});

test('a rejected create uploads nothing', async () => {
  createError = new Error('This looks like a duplicate');
  const logged = console.error;
  console.error = () => {};
  try {
    const res = await useFinanceStore
      .getState()
      .addTransactionWithAttachments(draft, [new File(['a'], 'a.jpg', { type: 'image/jpeg' })]);
    expect(res.created).toBe(false);
    expect(res.uploaded).toBe(0);
    expect(calls.filter((c) => c.kind === 'upload')).toHaveLength(0);
    // The optimistic row is still there; StoreHydration's reload is what drops
    // it (the sheet keeps the inputs meanwhile).
    expect(useFinanceStore.getState().transactions.some((t) => t.id === res.id)).toBe(true);
  } finally {
    console.error = logged;
  }
});

test('adopting an upload keeps the store actions (no wholesale state replacement)', async () => {
  await useFinanceStore.getState().uploadAttachments('server-t', [new File(['a'], 'a.jpg', { type: 'image/jpeg' })]);
  expect(typeof useFinanceStore.getState().addTransaction).toBe('function');
});
