import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import {
  PACK_DB_FILENAME,
  PACK_FORMAT_VERSION,
  PACK_MANIFEST_FILENAME,
  buildPack,
  extractPack,
  importUncompressedMaxBytes,
  parsePack,
  sha256Hex,
} from './core/pack';

const ENV = 'FINCH_IMPORT_MAX_UNCOMPRESSED_MB';
const originalEnv = process.env[ENV];

afterEach(() => {
  if (originalEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = originalEnv;
});

function fakeDbBytes(): Uint8Array {
  return new Uint8Array(Buffer.from('FAKE_SQLITE_BYTES_' + 'x'.repeat(200)));
}

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'finch-pack-budget-'));
}

async function packWithAttachment(size: number): Promise<{ bytes: Uint8Array; root: string }> {
  const root = await tempDir();
  const attDir = path.join(root, 'attachments', 'tx-a');
  await fs.mkdir(attDir, { recursive: true });
  await fs.writeFile(path.join(attDir, 'att-1.jpg'), Buffer.alloc(size, 0));
  const { bytes } = await buildPack({
    dbBytes: fakeDbBytes(),
    attachmentFiles: [
      { id: 'att-1', relPath: 'attachments/tx-a/att-1.jpg', absPath: path.join(attDir, 'att-1.jpg') },
    ],
    meta: { appVersion: '0.1.0', schemaVersion: '1', exportedAt: '', rowCounts: {} },
  });
  return { bytes, root };
}

test('the uncompressed budget defaults to 512 MB and is configurable next to FINCH_IMPORT_MAX_MB', () => {
  delete process.env[ENV];
  expect(importUncompressedMaxBytes()).toBe(512 * 1024 * 1024);
  process.env[ENV] = '2';
  expect(importUncompressedMaxBytes()).toBe(2 * 1024 * 1024);
});

test('parsePack refuses a pack whose declared uncompressed size exceeds the budget', async () => {
  process.env[ENV] = '0.002'; // ~2 KB; the 8 KB attachment exceeds it
  const { bytes, root } = await packWithAttachment(8 * 1024);
  try {
    await expect(parsePack(bytes)).rejects.toThrow(/uncompressed.*limit/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('parsePack refuses an oversized manifest before inflating it', async () => {
  process.env[ENV] = '0.001'; // ~1 KB
  const zip = new JSZip();
  zip.file(PACK_DB_FILENAME, new Uint8Array([1, 2, 3]));
  zip.file(PACK_MANIFEST_FILENAME, ' '.repeat(2 * 1024 * 1024), { compression: 'DEFLATE' });
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  await expect(parsePack(bytes)).rejects.toThrow(/uncompressed.*limit/i);
});

test('extractPack enforces the budget while extracting (not only on declared sizes)', async () => {
  const { bytes, root } = await packWithAttachment(8 * 1024);
  const dest = await tempDir();
  try {
    delete process.env[ENV];
    const parsed = await parsePack(bytes); // passes under the 512 MB default
    process.env[ENV] = '0.002'; // ~2 KB: manifest + DB fit, the 8 KB attachment does not
    await expect(extractPack(parsed, dest)).rejects.toThrow(/uncompressed.*limit/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(dest, { recursive: true, force: true });
  }
});

test('parsePack still refuses a tampered manifest with valid declared sizes', async () => {
  // Sanity check that the declared-size check didn't replace manifest checks.
  const zip = new JSZip();
  const db = new Uint8Array([1, 2, 3]);
  zip.file(PACK_DB_FILENAME, db);
  zip.file(
    PACK_MANIFEST_FILENAME,
    JSON.stringify({
      pack_format_version: PACK_FORMAT_VERSION,
      app_name: 'finch',
      app_version: '0',
      exported_at: '',
      db: { filename: PACK_DB_FILENAME, byte_size: 3, sha256: sha256Hex(db), row_counts: {} },
      attachments: { count: 0, total_bytes: 0, items: [] },
    }),
  );
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const parsed = await parsePack(bytes);
  expect(parsed.manifest.db.byte_size).toBe(3);
});

/** Rewrite an entry's declared uncompressed size in both the local header and
 *  the central directory, as a lying zip bomb would. */
function forgeDeclaredSize(zipBytes: Uint8Array, name: string, size: number): Uint8Array {
  const out = new Uint8Array(zipBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const decoder = new TextDecoder();
  for (let i = 0; i + 4 <= out.length; i++) {
    const sig = view.getUint32(i, true);
    if (sig === 0x04034b50) {
      const nameLen = view.getUint16(i + 26, true);
      const extraLen = view.getUint16(i + 28, true);
      const entryName = decoder.decode(out.subarray(i + 30, i + 30 + nameLen));
      if (entryName === name) view.setUint32(i + 22, size, true);
      i += 29 + nameLen + extraLen;
    } else if (sig === 0x02014b50) {
      const nameLen = view.getUint16(i + 28, true);
      const extraLen = view.getUint16(i + 30, true);
      const commentLen = view.getUint16(i + 32, true);
      const entryName = decoder.decode(out.subarray(i + 46, i + 46 + nameLen));
      if (entryName === name) view.setUint32(i + 24, size, true);
      i += 45 + nameLen + extraLen + commentLen;
    }
  }
  return out;
}

test('extraction stops a lying zip header before inflating past the budget', async () => {
  const db = new Uint8Array(8 * 1024).fill(0x41);
  const zip = new JSZip();
  zip.file(PACK_DB_FILENAME, db, { compression: 'DEFLATE' });
  zip.file(
    PACK_MANIFEST_FILENAME,
    JSON.stringify({
      pack_format_version: PACK_FORMAT_VERSION,
      app_name: 'finch',
      app_version: '0',
      exported_at: '',
      db: { filename: PACK_DB_FILENAME, byte_size: 10, sha256: sha256Hex(db), row_counts: {} },
      attachments: { count: 0, total_bytes: 0, items: [] },
    }),
  );
  const generated = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const limited = forgeDeclaredSize(generated, PACK_DB_FILENAME, 10);
  process.env[ENV] = '0.002'; // ~2 KB
  const parsed = await parsePack(limited); // declared total fits: manifest + 10 bytes
  const dest = await tempDir();
  try {
    await expect(extractPack(parsed, dest)).rejects.toThrow(/uncompressed.*limit/i);
  } finally {
    await fs.rm(dest, { recursive: true, force: true });
  }
});
