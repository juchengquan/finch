import { test, expect, describe } from 'bun:test';
import { PdfDocument, PAGE_HEIGHT } from './pdf';
import { reportFont } from './font';
import { validatePdf } from './pdf-test-utils';

describe('PdfDocument', () => {
  test('a one-page document is structurally valid', () => {
    const doc = new PdfDocument({ title: 'Test', footerLeft: 'footer' });
    doc.addPage().text(40, 40, 'Hello');
    expect(validatePdf(doc.build()).pageCount).toBe(1);
  });

  test('every page is listed and page numbers know the total', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'one');
    doc.addPage().text(40, 40, 'two');
    doc.addPage().text(40, 40, 'three');
    const { text, raw, pageCount } = validatePdf(doc.build());
    expect(pageCount).toBe(3);
    expect(text).toContain('Page 1 of 3');
    expect(text).toContain('Page 3 of 3');
    expect(raw).toContain('/Count 3');
  });

  test('non-Latin text is embedded and round-trips, not replaced', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'Café – “quoted” 中文 账户 餐饮');
    const { text, raw } = validatePdf(doc.build());
    expect(text).toContain('Café – “quoted” 中文 账户 餐饮');
    // A real embedded subset: Type0/Identity-H, a TrueType file, a ToUnicode map.
    expect(raw).toContain('/Subtype /Type0');
    expect(raw).toContain('/Encoding /Identity-H');
    expect(raw).toContain('/FontFile2');
    expect(raw).toContain('/ToUnicode');
  });

  test('a non-BMP character round-trips as a UTF-16 surrogate pair', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'before \u{1F100} after');
    const { text, raw } = validatePdf(doc.build());
    expect(text).toContain('before \u{1F100} after');
    // The bfchar destination is UTF-16 code units, so the pair is two 4-digit words.
    expect(raw).toContain('> <D83CDD00>');
  });

  test('/W carries the real advance widths of the subset', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'A 中');
    const font = reportFont('regular');
    const expected = (ch: string) =>
      Math.round((font.glyphForCodePoint(ch.codePointAt(0) ?? 0).advanceWidth * 1000) / font.unitsPerEm);
    const glyphs = validatePdf(doc.build()).glyphs.F1;
    expect(glyphs?.get('A')?.width).toBe(expected('A'));
    expect(glyphs?.get('中')?.width).toBe(expected('中'));
  });

  test('a character the font lacks draws as ? rather than vanishing', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'a\u{e000}b'); // private use, not in Noto Sans SC
    expect(validatePdf(doc.build()).text).toContain('a?b');
  });

  test('control characters become spaces (they would break the text operators)', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 40, 'a\nb\tc');
    expect(validatePdf(doc.build()).text).toContain('a b c');
  });

  test('text is placed in the page (the y axis is flipped)', () => {
    const doc = new PdfDocument();
    doc.addPage().text(40, 100, 'top');
    const { raw } = validatePdf(doc.build());
    expect(raw).toContain(`40 ${PAGE_HEIGHT - 100} Td`);
    expect(raw).toContain('0 0 595.28 841.89');
  });

  test('only the weights actually used are embedded', () => {
    const plain = new PdfDocument();
    plain.addPage().text(40, 40, 'no bold here');
    const one = validatePdf(plain.build()).raw;
    expect(one.match(/\/Subtype \/Type0/g)?.length).toBe(1);

    const both = new PdfDocument();
    both.addPage().text(40, 40, 'plain').text(40, 60, 'bold', { bold: true });
    expect(validatePdf(both.build()).raw.match(/\/Subtype \/Type0/g)?.length).toBe(2);
  });
});
