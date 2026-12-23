// The report's embedded text font: Noto Sans SC, an OFL-licensed CJK-capable
// family (report/fonts/). The file is a variable font whose default
// instance is Thin, so even "regular" asks for wght 400 explicitly.
//
// A PDF cannot use a 17 MB font as-is: every document embeds only the glyphs it
// draws. Subset assigns each used character a new glyph id in the embedded
// subset, and remembers the original advance width and code point so the
// writer can emit the /W array and a /ToUnicode map.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as fontkit from 'fontkit';

export type FontWeight = 'regular' | 'bold';

const WEIGHT_AXIS: Record<FontWeight, number> = { regular: 400, bold: 700 };

/** Where the font file is. By default beside the process's working folder: that is
 *  frontend/ for the web server and backend/ for the tests. The backend program can be
 *  started from anywhere, and says where it is itself (server/main.ts). */
let fontFolder = path.join(process.cwd(), '../backend/report/fonts');

export function setReportFontFolder(folder: string): void {
  fontFolder = folder;
}

export function reportFontFile(): string {
  return path.join(fontFolder, 'NotoSansSC.ttf');
}

let base: fontkit.Font | null = null;
const instances = new Map<FontWeight, fontkit.Font>();

function baseFont(): fontkit.Font {
  if (!base) base = fontkit.create(readFileSync(reportFontFile())) as fontkit.Font;
  return base;
}

/** The font instance for one weight. Parsed once per process, then cached. */
export function reportFont(weight: FontWeight = 'regular'): fontkit.Font {
  let font = instances.get(weight);
  if (!font) {
    font = baseFont().getVariation({ wght: WEIGHT_AXIS[weight] });
    instances.set(weight, font);
  }
  return font;
}

/** The code point the font can actually draw for `cp`: control characters
 *  become a space, and anything the font lacks becomes '?'. Shared by
 *  measurement and subsetting so a cell is as wide as it looks. */
function drawableCodePoint(font: fontkit.Font, cp: number): number {
  if (cp < 32) return 32;
  return font.hasGlyphForCodePoint(cp) ? cp : 0x3f;
}

/** Width of `text` at `size` points, in points. */
export function measureText(text: string, size: number, weight: FontWeight = 'regular'): number {
  const font = reportFont(weight);
  let units = 0;
  for (const ch of text) units += font.glyphForCodePoint(drawableCodePoint(font, ch.codePointAt(0) ?? 0)).advanceWidth;
  return (units * size) / font.unitsPerEm;
}

export interface SubsetGlyph {
  gid: number;
  /** In 1000/em PDF glyph space. */
  width: number;
  /** The character this glyph stands for, for /ToUnicode. */
  text: string;
}

/** One weight's glyph subset for one document. */
export class FontSubset {
  readonly font: fontkit.Font;
  private readonly subset: fontkit.Subset;
  private readonly gids = new Map<number, number>();
  private readonly glyphs = new Map<number, SubsetGlyph>();

  constructor(readonly weight: FontWeight) {
    this.font = reportFont(weight);
    this.subset = this.font.createSubset();
    // Glyph 0 (notdef) must be CID 0 in an Identity-H font.
    this.subset.includeGlyph(this.font.getGlyph(0));
  }

  /** True once anything beyond notdef has been drawn. */
  get used(): boolean {
    return this.glyphs.size > 0;
  }

  /** The subset's glyphs, in glyph-id order. */
  get entries(): SubsetGlyph[] {
    return [...this.glyphs.values()].sort((a, b) => a.gid - b.gid);
  }

  private gidFor(codePoint: number): number {
    const known = this.gids.get(codePoint);
    if (known !== undefined) return known;
    const font = this.font;
    const cp = drawableCodePoint(font, codePoint);
    const glyph = font.glyphForCodePoint(cp);
    const gid = this.subset.includeGlyph(glyph);
    this.gids.set(codePoint, gid);
    if (!this.glyphs.has(gid)) {
      this.glyphs.set(gid, {
        gid,
        width: Math.round((glyph.advanceWidth * 1000) / font.unitsPerEm),
        text: String.fromCodePoint(cp),
      });
    }
    return gid;
  }

  /** `value` as Identity-H hex: two bytes per glyph id. */
  encode(value: string): string {
    let out = '';
    for (const ch of value) {
      const gid = this.gidFor(ch.codePointAt(0) ?? 0);
      out += gid.toString(16).padStart(4, '0');
    }
    return out.toUpperCase();
  }

  /** The embedded TrueType bytes. */
  build(): Uint8Array {
    return this.subset.encode();
  }
}
