// A minimal PDF writer: just enough of the format to lay out a printable
// report (text in the base-14 fonts, rules) with no dependency.
//
// The base-14 fonts are built into every PDF viewer, so nothing is embedded:
// F1 Helvetica, F2 Helvetica-Bold, F3 Courier, F4 Courier-Bold. Courier is
// monospaced, which is what makes the report's columns line up without a font
// metrics table.
//
// Text is written as WinAnsi (Latin-1) literal strings. Characters outside it
// cannot be drawn by a base-14 font anyway, so they become '?' (common
// typographic punctuation is transliterated first). A Unicode report would
// need an embedded font, which is deliberately out of scope here.

/** A4, in points. */
export const PAGE_WIDTH = 595.28;
export const PAGE_HEIGHT = 841.89;

export interface PdfMeta {
  title?: string;
  author?: string;
  subject?: string;
  /** Left side of every page's footer; the right side is "Page i of n". */
  footerLeft?: string;
}

export interface TextOptions {
  size?: number;
  bold?: boolean;
  mono?: boolean;
  monoBold?: boolean;
  /** Fill grey, 0 = black, 1 = white. */
  gray?: number;
}

const num = (n: number): string => String(Math.round(n * 100) / 100);

/** Common typographic characters as their ASCII look-alikes, then anything
 *  the WinAnsi encoding can carry as-is, then '?'. */
function pdfText(value: string): string {
  let out = '';
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x2018 || cp === 0x2019) out += "'";
    else if (cp === 0x201c || cp === 0x201d) out += '"';
    else if (cp === 0x2013 || cp === 0x2014) out += '-';
    else if (cp === 0x2026) out += '...';
    else if (cp === 0x00a0) out += ' ';
    else if (cp === 0x00b7 || cp === 0x2022) out += '-';
    else if (cp >= 32 && cp <= 255) out += String.fromCharCode(cp);
    else out += '?';
  }
  return out.replace(/[\r\n\t]/g, ' ');
}

function pdfString(value: string): string {
  return `(${pdfText(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')})`;
}

/** One page's content stream, built from top-left coordinates (y grows
 *  downwards, like CSS) and flipped into PDF's bottom-left space on output. */
export class PdfPage {
  readonly ops: string[] = [];

  constructor(readonly index: number) {}

  /** Draw `value` with its baseline at `y` (measured from the page top). */
  text(x: number, y: number, value: string, opts: TextOptions = {}): this {
    const size = opts.size ?? 10;
    const font = opts.monoBold ? 'F4' : opts.mono ? 'F3' : opts.bold ? 'F2' : 'F1';
    const gray = opts.gray ?? 0;
    this.ops.push(
      `BT /${font} ${num(size)} Tf ${num(gray)} g ${num(x)} ${num(PAGE_HEIGHT - y)} Td ${pdfString(value)} Tj ET`,
    );
    return this;
  }

  /** A horizontal rule at `y`. */
  rule(x1: number, y: number, x2: number, opts: { width?: number; gray?: number } = {}): this {
    const gray = opts.gray ?? 0.6;
    this.ops.push(
      `${num(gray)} G ${num(opts.width ?? 0.5)} w ${num(x1)} ${num(PAGE_HEIGHT - y)} m ${num(x2)} ${num(PAGE_HEIGHT - y)} l S`,
    );
    return this;
  }
}

export class PdfDocument {
  readonly pages: PdfPage[] = [];
  private readonly meta: PdfMeta;

  constructor(meta: PdfMeta = {}) {
    this.meta = meta;
  }

  addPage(): PdfPage {
    const page = new PdfPage(this.pages.length);
    this.pages.push(page);
    return page;
  }

  /** The footer is drawn here, not by the caller, because only now is the
   *  page count known. */
  private addFooters(): void {
    const total = this.pages.length;
    for (const page of this.pages) {
      const y = PAGE_HEIGHT - 36;
      page.rule(42, y - 8, PAGE_WIDTH - 42, { gray: 0.75, width: 0.5 });
      if (this.meta.footerLeft) page.text(42, y, this.meta.footerLeft, { size: 7.5, gray: 0.45 });
      const label = `Page ${page.index + 1} of ${total}`;
      // Courier is 600/1000 em wide, so the right edge is exact.
      const width = label.length * 7.5 * 0.6;
      page.text(PAGE_WIDTH - 42 - width, y, label, { size: 7.5, mono: true, gray: 0.45 });
    }
  }

  build(): Uint8Array {
    this.addFooters();

    // 1 catalog, 2 pages, 3-6 fonts, 7 info, then two objects per page.
    const objects: string[] = [];
    const pageObject = (i: number) => 8 + i * 2;
    const contentObject = (i: number) => 9 + i * 2;

    objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objects[2] =
      `<< /Type /Pages /Kids [${this.pages.map((_, i) => `${pageObject(i)} 0 R`).join(' ')}] /Count ${this.pages.length} >>`;
    objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    objects[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>';
    objects[6] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>';
    const info: string[] = [];
    if (this.meta.title) info.push(`/Title ${pdfString(this.meta.title)}`);
    if (this.meta.author) info.push(`/Author ${pdfString(this.meta.author)}`);
    if (this.meta.subject) info.push(`/Subject ${pdfString(this.meta.subject)}`);
    info.push('/Producer (finch)');
    objects[7] = `<< ${info.join(' ')} >>`;

    this.pages.forEach((page, i) => {
      const content = page.ops.join('\n');
      objects[pageObject(i)] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PAGE_WIDTH)} ${num(PAGE_HEIGHT)}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${contentObject(i)} 0 R >>`;
      objects[contentObject(i)] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
    });

    const objectCount = objects.length; // ids 0..objectCount-1
    const chunks: string[] = ['%PDF-1.4\n'];
    const offsets: number[] = [];
    let pos = chunks[0].length;
    for (let id = 1; id < objectCount; id++) {
      offsets[id] = pos;
      const chunk = `${id} 0 obj\n${objects[id]}\nendobj\n`;
      chunks.push(chunk);
      pos += chunk.length;
    }
    const xrefOffset = pos;
    let xref = `xref\n0 ${objectCount}\n0000000000 65535 f \n`;
    for (let id = 1; id < objectCount; id++) {
      xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    }
    const trailer = `trailer\n<< /Size ${objectCount} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    chunks.push(xref, trailer);

    // Every chunk is Latin-1 text: one character, one byte.
    const text = chunks.join('');
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
    return bytes;
  }
}
