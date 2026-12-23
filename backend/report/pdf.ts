// A minimal PDF writer: just enough of the format to lay out a printable
// report (embedded text font, rules, pagination) with no PDF dependency.
//
// Text is drawn in Noto Sans SC (backend/report/font.ts), subset per document to
// the glyphs actually used and embedded as an Identity-H CID font. Identity-H
// means a text string is a sequence of two-byte glyph ids, so every string is
// written as a hex literal and the content streams stay pure ASCII. A
// /ToUnicode map travels with each font so readers can still copy and search
// the text. CJK, Latin and punctuation all come from the same font.
//
// The base-14 fonts this used to rely on only cover WinAnsi, which is why
// non-Latin names printed as '?'.

import { FontSubset, FontWeight, measureText } from './font';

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
  /** Fill grey, 0 = black, 1 = white. */
  gray?: number;
}

const num = (n: number): string => String(Math.round(n * 100) / 100);

/** A PDF text string: UTF-16BE with a BOM, as hex, so any script survives. */
function pdfTextString(value: string): string {
  const bytes = [0xfe, 0xff];
  for (const unit of value.split('')) {
    const code = unit.charCodeAt(0);
    bytes.push(code >> 8, code & 0xff);
  }
  return `<${bytes.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}>`;
}

/** Bytes as a Latin-1 string: one character, one byte (the writer's output
 *  encoding). Chunked so a large font stream does not overflow the stack. */
function latin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

/** One page's content stream, built from top-left coordinates (y grows
 *  downwards, like CSS) and flipped into PDF's bottom-left space on output. */
export class PdfPage {
  readonly ops: string[] = [];

  constructor(
    readonly index: number,
    private readonly doc: PdfDocument,
  ) {}

  /** Draw `value` with its baseline at `y` (measured from the page top). */
  text(x: number, y: number, value: string, opts: TextOptions = {}): this {
    const size = opts.size ?? 10;
    const weight: FontWeight = opts.bold ? 'bold' : 'regular';
    const font = weight === 'bold' ? 'F2' : 'F1';
    const gray = opts.gray ?? 0;
    const hex = this.doc.encode(value, weight);
    this.ops.push(
      `BT /${font} ${num(size)} Tf ${num(gray)} g ${num(x)} ${num(PAGE_HEIGHT - y)} Td <${hex}> Tj ET`,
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
  private readonly subsets: Record<FontWeight, FontSubset> = {
    regular: new FontSubset('regular'),
    bold: new FontSubset('bold'),
  };

  constructor(meta: PdfMeta = {}) {
    this.meta = meta;
  }

  addPage(): PdfPage {
    const page = new PdfPage(this.pages.length, this);
    this.pages.push(page);
    return page;
  }

  /** Identity-H hex for `value`, drawn from the weight's subset. */
  encode(value: string, weight: FontWeight): string {
    return this.subsets[weight].encode(value);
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
      const width = measureText(label, 7.5);
      page.text(PAGE_WIDTH - 42 - width, y, label, { size: 7.5, gray: 0.45 });
    }
  }

  /** The Type0 font, descendant CID font, descriptor, font file and ToUnicode
   *  CMap for one weight; returns the Type0 object id, or null if unused. */
  private addFont(objects: string[], add: (body: string) => number, weight: FontWeight): number | null {
    const subset = this.subsets[weight];
    if (!subset.used) return null;
    const font = subset.font;
    const upem = font.unitsPerEm;
    const scale = (units: number) => Math.round((units * 1000) / upem);

    const file = subset.build();
    const fileId = add(
      `<< /Length ${file.length} /Length1 ${file.length} >>\nstream\n${latin1(file)}\nendstream`,
    );
    const descriptorId = add(
      `<< /Type /FontDescriptor /FontName /NotoSansSC /Flags 4 ` +
        `/FontBBox [${scale(font.bbox.minX)} ${scale(font.bbox.minY)} ${scale(font.bbox.maxX)} ${scale(font.bbox.maxY)}] ` +
        `/ItalicAngle ${num(font.italicAngle)} /Ascent ${scale(font.ascent)} /Descent ${scale(font.descent)} ` +
        `/CapHeight ${scale(font.capHeight)} /StemV 80 /FontFile2 ${fileId} 0 R >>`,
    );

    // /W groups consecutive glyph ids: [first [w w w] next [w ...]].
    const runs: string[] = [];
    const entries = subset.entries;
    for (let i = 0; i < entries.length; ) {
      let j = i;
      const widths: number[] = [];
      while (j < entries.length && entries[j].gid === entries[i].gid + widths.length) {
        widths.push(entries[j].width);
        j++;
      }
      runs.push(`${entries[i].gid} [${widths.join(' ')}]`);
      i = j;
    }
    const descendantId = add(
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /NotoSansSC ` +
        `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
        `/FontDescriptor ${descriptorId} 0 R /DW 1000 /W [${runs.join(' ')}] /CIDToGIDMap /Identity >>`,
    );

    // gid -> the character it draws, in blocks of at most 100 bfchar entries.
    // The destination is UTF-16BE code units, so an astral character is its
    // surrogate pair (never a 5-6 digit code point).
    const utf16 = (text: string): string => {
      let out = '';
      for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(4, '0');
      return out.toUpperCase();
    };
    const pairs = entries.map(
      (e) => `<${e.gid.toString(16).padStart(4, '0').toUpperCase()}> <${utf16(e.text)}>`,
    );
    const blocks: string[] = [];
    for (let i = 0; i < pairs.length; i += 100) {
      const part = pairs.slice(i, i + 100);
      blocks.push(`${part.length} beginbfchar\n${part.join('\n')}\nendbfchar`);
    }
    const cmap =
      '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
      '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
      '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
      `${blocks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
    const toUnicodeId = add(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);

    return add(
      `<< /Type /Font /Subtype /Type0 /BaseFont /NotoSansSC /Encoding /Identity-H ` +
        `/DescendantFonts [${descendantId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>`,
    );
  }

  build(): Uint8Array {
    this.addFooters();

    const objects: string[] = [''];
    const add = (body: string): number => {
      objects.push(body);
      return objects.length - 1;
    };
    const catalogId = add('<< /Type /Catalog /Pages 2 0 R >>');
    const pagesId = add('');
    const fonts: string[] = [];
    for (const [weight, name] of [['regular', 'F1'], ['bold', 'F2']] as const) {
      const id = this.addFont(objects, add, weight);
      if (id !== null) fonts.push(`/${name} ${id} 0 R`);
    }

    const info: string[] = [];
    if (this.meta.title) info.push(`/Title ${pdfTextString(this.meta.title)}`);
    if (this.meta.author) info.push(`/Author ${pdfTextString(this.meta.author)}`);
    if (this.meta.subject) info.push(`/Subject ${pdfTextString(this.meta.subject)}`);
    info.push('/Producer (finch)');
    const infoId = add(`<< ${info.join(' ')} >>`);

    const kids: string[] = [];
    this.pages.forEach((page) => {
      const content = page.ops.join('\n');
      const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      kids.push(
        `${add(
          `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(PAGE_WIDTH)} ${num(PAGE_HEIGHT)}] ` +
            `/Resources << /Font << ${fonts.join(' ')} >> >> /Contents ${contentId} 0 R >>`,
        )} 0 R`,
      );
    });
    objects[pagesId] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${this.pages.length} >>`;

    const objectCount = objects.length;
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
    const trailer = `trailer\n<< /Size ${objectCount} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    chunks.push(xref, trailer);

    // Every chunk is Latin-1 text: one character, one byte.
    const text = chunks.join('');
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
    return bytes;
  }
}
