// Attaching receipts while creating a transaction: the create must reach the
// server (so the entry exists and its id is known) before any upload, and a
// failed upload must not lose the entry.
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';

// syncMutation only runs in a browser; give it a window to dispatch on.
const g = globalThis as { window?: EventTarget };
beforeEach(() => {
  g.window = new EventTarget();
});
afterEach(() => {
  delete g.window;
});

type Call =
  | { kind: 'create'; action: string; args?: Record<string, unknown> }
  | { kind: 'upload'; transactionId: string; name: string };

let calls: Call[] = [];
let uploadFails: Set<string> = new Set();
let createError: Error | null = null;

const serverTx = {
  id: 'server-t',
  merchant: 'Cafe',
  category: 'food',
  amount: -5,
  account: 'cc',
  date: '2026-06-01',
};

mock.module('@/lib/api-client', () => ({
  mutateWithOutcome: async (action: string, args?: Record<string, unknown>) => {
    calls.push({ kind: 'create', action, args });
    if (createError) throw createError;
    return {
      state: { transactions: [serverTx], attachments: [] },
      skippedLocked: 0,
      entryId: 'server-entry',
    };
  },
  uploadAttachment: async (transactionId: string, file: File) => {
    calls.push({ kind: 'upload', transactionId, name: file.name });
    if (uploadFails.has(file.name)) throw new Error(`rejected ${file.name}`);
    return {
      attachments: [
        {
          id: `att-${file.name}`,
          ledgerId: 'personal',
          transactionId,
          kind: file.name.endsWith('.pdf') ? 'pdf' : 'image',
          mimeType: file.type,
          byteSize: file.size,
          sha256: 'x',
          originalFilename: file.name,
          createdAt: '2026-06-01T10:00:00.000Z',
        },
      ],
    };
  },
}));

const { useFinanceStore } = await import('./index');

const draft = {
  merchant: 'Cafe',
  category: 'food',
  amount: -5,
  account: 'cc',
  date: '2026-06-01',
  ledgerId: 'personal',
  pending: false,
};

beforeEach(() => {
  calls = [];
  uploadFails = new Set();
  createError = null;
});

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

test('a failed upload keeps the created entry and reports which receipt failed', async () => {
  uploadFails = new Set(['b.pdf']);
  const files = [
    new File(['a'], 'a.jpg', { type: 'image/jpeg' }),
    new File(['b'], 'b.pdf', { type: 'application/pdf' }),
  ];
  const res = await useFinanceStore.getState().addTransactionWithAttachments(draft, files);

  expect(res.created).toBe(true);
  expect(res.uploaded).toBe(1);
  expect(res.failed.map((f) => f.file.name)).toEqual(['b.pdf']);
  // The entry is still there: the create was not rolled back by the upload.
  expect(useFinanceStore.getState().transactions.some((t) => t.id === 'server-t')).toBe(true);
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
  } finally {
    console.error = logged;
  }
});

test('adopting an upload keeps the store actions (no wholesale state replacement)', async () => {
  await useFinanceStore.getState().uploadAttachment('server-t', new File(['a'], 'a.jpg', { type: 'image/jpeg' }));
  expect(typeof useFinanceStore.getState().addTransaction).toBe('function');
});
