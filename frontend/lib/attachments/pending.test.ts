import { test, expect } from 'bun:test';
import { partitionReceipts, receiptSavePlan, RECEIPT_MAX_BYTES } from './pending';

// Only name/type/size are read, so a plain object is enough (and lets the
// oversized case avoid allocating 50 MB).
const file = (name: string, type: string, size = 10): File => ({ name, type, size }) as File;

test('partitionReceipts keeps images and PDFs, and refuses type / size / empty picks', () => {
  const { accepted, rejected } = partitionReceipts([
    file('a.jpg', 'image/jpeg'),
    file('b.pdf', 'application/pdf'),
    file('c.exe', 'application/x-msdownload'),
    file('big.png', 'image/png', RECEIPT_MAX_BYTES + 1),
    file('empty.png', 'image/png', 0),
    // A camera/HEIC file with no MIME type is kept: the server sniffs bytes.
    file('no-type.heic', ''),
    file('d.heic', 'image/heic'),
  ]);
  expect(accepted.map((f) => f.name)).toEqual(['a.jpg', 'b.pdf', 'no-type.heic', 'd.heic']);
  expect(rejected.map((r) => [r.file.name, r.reason])).toEqual([
    ['c.exe', 'type'],
    ['big.png', 'size'],
    ['empty.png', 'empty'],
  ]);
});

test('receiptSavePlan closes when the create and every upload succeeded', () => {
  expect(receiptSavePlan({ created: true, entryId: 'e1', failed: [] })).toEqual({ kind: 'close' });
});

test('receiptSavePlan keeps the failed receipts for a retry against the created entry', () => {
  const plan = receiptSavePlan({
    created: true,
    entryId: 'e1',
    failed: [{ file: file('b.pdf', 'application/pdf') }],
  });
  expect(plan.kind).toBe('retry');
  if (plan.kind !== 'retry') throw new Error('unreachable');
  expect(plan.entryId).toBe('e1');
  expect(plan.failed.map((f) => f.name)).toEqual(['b.pdf']);
});

test('receiptSavePlan closes after a failure it cannot retry (no entry id)', () => {
  const plan = receiptSavePlan({ created: true, failed: [{ file: file('a.jpg', 'image/jpeg') }] });
  expect(plan.kind).toBe('closeAfterFailure');
});

test('receiptSavePlan keeps the sheet open when the create was rejected', () => {
  expect(receiptSavePlan({ created: false, failed: [{ file: file('a.jpg', 'image/jpeg') }] })).toEqual({
    kind: 'keepOpen',
  });
});
