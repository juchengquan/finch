import { test, expect, describe } from 'bun:test';
import { PdfDocument, PAGE_HEIGHT } from './pdf';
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
