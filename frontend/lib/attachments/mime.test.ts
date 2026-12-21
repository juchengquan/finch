import { expect, test } from 'bun:test';
import {
  contentDisposition,
  isAllowedAttachmentMime,
  isSafeAttachmentRelPath,
  servedContentType,
} from './mime';

test('isAllowedAttachmentMime ties each kind to its allowed stored types', () => {
  expect(isAllowedAttachmentMime('pdf', 'application/pdf')).toBe(true);
  expect(isAllowedAttachmentMime('pdf', 'text/html')).toBe(false);
  expect(isAllowedAttachmentMime('pdf', 'image/jpeg')).toBe(false);
  for (const mime of ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']) {
    expect(isAllowedAttachmentMime('image', mime)).toBe(true);
  }
  expect(isAllowedAttachmentMime('image', 'text/html')).toBe(false);
  expect(isAllowedAttachmentMime('image', 'application/pdf')).toBe(false);
  expect(isAllowedAttachmentMime('other', 'image/jpeg')).toBe(false);
});

test('isSafeAttachmentRelPath rejects traversal, backslashes, and bad prefixes', () => {
  expect(isSafeAttachmentRelPath('attachments/tx/att.jpg')).toBe(true);
  for (const bad of [
    'attachments/../etc/passwd',
    'attachments/a/../b.jpg',
    '/attachments/a.jpg',
    'other/a.jpg',
    'attachments\\a.jpg',
    'attachments//a.jpg',
    'attachments/./a.jpg',
    'attachments/a.jpg\0',
  ]) {
    expect(isSafeAttachmentRelPath(bad)).toBe(false);
  }
});

test('servedContentType derives from kind and sniffed bytes', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  expect(await servedContentType('image', png)).toBe('image/png');
  expect(await servedContentType('image', Buffer.from('<html>'))).toBe('application/octet-stream');
  expect(await servedContentType('pdf', Buffer.from('<html>'))).toBe('application/pdf');
});

test('contentDisposition keeps an ASCII fallback and RFC 5987 UTF-8 name', () => {
  const cd = contentDisposition('收据.jpg', 'attachment-x.jpg');
  expect(cd).toBe(`inline; filename="__.jpg"; filename*=UTF-8''%E6%94%B6%E6%8D%AE.jpg`);
  expect(contentDisposition('line\r\nbreak".jpg', 'fallback.jpg')).toContain('filename="line__break_.jpg"');
  expect(contentDisposition('', 'attachment-x.jpg')).toContain('filename="attachment-x.jpg"');
});

test('contentDisposition can build an attachment header with the same ASCII/UTF-8 safety', () => {
  const cd = contentDisposition('收据.csv', 'fallback.csv', 'attachment');
  expect(cd).toBe(`attachment; filename="__.csv"; filename*=UTF-8''%E6%94%B6%E6%8D%AE.csv`);
  expect(contentDisposition('line\r\nbreak".csv', 'fallback.csv', 'attachment')).toContain('filename="line__break_.csv"');
});
