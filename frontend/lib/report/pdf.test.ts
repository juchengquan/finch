import { test, expect, describe } from 'bun:test';
import { PdfDocument, PAGE_HEIGHT } from './pdf';

const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('latin1');

/** Parse the parts a reader relies on: the trailer, the xref table and every
 *  stream's /Length. Throws (via expect) on a structurally broken file. */
function validatePdf(bytes: Uint8Array): { text: string; pageCount: number } {
  const text = latin1(bytes);
  expect(text.startsWith('%PDF-1.4\n')).toBe(true);
  expect(text.trimEnd().endsWith('%%EOF')).toBe(true);

  const startxref = text.lastIndexOf('startxref');
  expect(startxref).toBeGreaterThan(0);
  const offset = Number(text.slice(startxref + 'startxref'.length).trim().split(/\s/)[0]);
  expect(text.slice(offset, offset + 4)).toBe('xref');

  const xref = text.slice(offset);
  const size = Number(xref.match(/^xref\n0 (\d+)\n/)?.[1]);
  expect(size).toBeGreaterThan(0);
  const entries = [...xref.matchAll(/^(\d{10}) (\d{5}) ([fn]) $/gm)];
  expect(entries.length).toBe(size);
  expect(entries[0][3]).toBe('f');
  for (let id = 1; id < size; id++) {
    const at = Number(entries[id][1]);
    expect(entries[id][3]).toBe('n');
    expect(text.slice(at, at + `${id} 0 obj`.length)).toBe(`${id} 0 obj`);
    expect(text.indexOf('endobj', at)).toBeGreaterThan(at);
  }
  expect(xref).toContain('/Root 1 0 R');
  expect(xref).toContain(`/Size ${size}`);

  // Every stream declares its exact byte length.
  for (const m of text.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)) {
    expect(m[2].length).toBe(Number(m[1]));
  }

  return { text, pageCount: (text.match(/\/Type \/Page[^s]/g) ?? []).length };
}

describe('PdfDocument', () => {
  test('a one-page document is structurally valid', () => {
    const doc = new PdfDocument({ title: 'Test', footerLeft: 'footer' });
    doc.addPage().text(40, 40, 'Hello');
    const { pageCount } = validatePdf(doc.build());
    expect(pageCount).toBe(1);
  });

  test('every page is listed and page numbers know the total', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'one');
    doc.addPage().text(40, 40, 'two');
    doc.addPage().text(40, 40, 'three');
    const { text, pageCount } = validatePdf(doc.build());
    expect(pageCount).toBe(3);
    expect(text).toContain('Page 1 of 3');
    expect(text).toContain('Page 3 of 3');
    expect(text).toContain('/Count 3');
  });

  test('text is escaped and non-WinAnsi characters are replaced, never emitted raw', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'a (b) \\ c');
    const { text } = validatePdf(doc.build());
    expect(text).toContain('(a \\(b\\) \\\\ c)');
  });

  test('typographic punctuation is transliterated and CJK becomes ?', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'Café – “quoted” 中文');
    const { text } = validatePdf(doc.build());
    expect(text).toContain('(Café - "quoted" ??)');
  });

  test('text is placed in the page (the y axis is flipped)', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 100, 'top');
    const { text } = validatePdf(doc.build());
    expect(text).toContain(`40 ${PAGE_HEIGHT - 100} Td`);
    expect(text).toContain('0 0 595.28 841.89');
  });
});
