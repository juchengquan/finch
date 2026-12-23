// Test-only: structurally validate the PDFs backend/report/pdf.ts emits. Shared by
// the writer's own tests and the export route's, so a route response is
// checked as a real PDF and not just for its magic bytes.
//
// Text is hex-encoded glyph ids (Identity-H), so the visible text is recovered
// the way a reader does it: each font's /ToUnicode CMap, applied to the text
// operators that name that font.

export interface PdfCheck {
  /** The file decoded as Latin-1 (the encoding the writer emits). */
  raw: string;
  /** The text a reader would show, one line per drawn string. */
  text: string;
  /** Per font resource (/F1, /F2...): each drawn character's glyph id and the
   *  width /W gives it, in 1000/em units. */
  glyphs: Record<string, Map<string, { gid: number; width: number }>>;
  pageCount: number;
  objectCount: number;
}

/** UTF-16BE hex (as a bfchar destination, surrogate pairs included) to text. */
function utf16be(hex: string): string {
  let out = '';
  for (let i = 0; i < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return out;
}

export function validatePdf(bytes: Uint8Array): PdfCheck {
  const raw = Buffer.from(bytes).toString('latin1');
  const fail = (why: string): never => {
    throw new Error(`invalid PDF: ${why}`);
  };

  if (!raw.startsWith('%PDF-1.4\n')) fail('missing %PDF-1.4 header');
  if (!raw.trimEnd().endsWith('%%EOF')) fail('missing %%EOF');

  const startxref = raw.lastIndexOf('startxref');
  if (startxref < 0) fail('missing startxref');
  const offset = Number(raw.slice(startxref + 'startxref'.length).trim().split(/\s/)[0]);
  if (raw.slice(offset, offset + 4) !== 'xref') fail(`startxref ${offset} does not point at the xref table`);

  const xref = raw.slice(offset);
  const size = Number(xref.match(/^xref\n0 (\d+)\n/)?.[1]);
  if (!Number.isFinite(size) || size < 1) fail('malformed xref header');
  const entries = [...xref.matchAll(/^(\d{10}) (\d{5}) ([fn]) $/gm)];
  if (entries.length !== size) fail(`xref has ${entries.length} entries, header says ${size}`);
  if (entries[0][3] !== 'f') fail('object 0 must be free');
  const offsets: number[] = [];
  for (let id = 1; id < size; id++) {
    const at = Number(entries[id][1]);
    offsets[id] = at;
    if (entries[id][3] !== 'n') fail(`object ${id} is not in use`);
    if (raw.slice(at, at + `${id} 0 obj`.length) !== `${id} 0 obj`) {
      fail(`xref entry for object ${id} points at ${at}, not its object`);
    }
  }
  if (!xref.includes('/Root 1 0 R')) fail('trailer has no /Root');
  if (!xref.includes(`/Size ${size}`)) fail('trailer /Size disagrees with the xref');

  // Object bodies, sliced by the xref offsets so binary streams cannot confuse
  // the boundaries.
  const objects: string[] = [];
  for (let id = 1; id < size; id++) {
    const end = id + 1 < size ? offsets[id + 1] : raw.lastIndexOf('xref');
    objects[id] = raw.slice(offsets[id], end);
  }

  /** A stream's bytes, read through its declared /Length. */
  const streamOf = (body: string): string | null => {
    const head = body.match(/<<([\s\S]*?)>>\nstream\n/);
    if (!head) return null;
    const length = Number(head[1].match(/\/Length (\d+)/)?.[1]);
    if (!Number.isFinite(length)) fail('stream without a /Length');
    const start = (head.index ?? 0) + head[0].length;
    const data = body.slice(start, start + length);
    if (body.slice(start + length, start + length + '\nendstream'.length) !== '\nendstream') {
      fail(`stream declares /Length ${length} but does not end there`);
    }
    return data;
  };

  // font object id -> its ToUnicode object id
  const toUnicode = new Map<number, number>();
  // font object id -> its CIDFont descendant object id
  const descendants = new Map<number, number>();
  // CIDFont object id -> gid widths from /W (missing ids use /DW)
  const widths = new Map<number, Map<number, number>>();
  const defaultWidth = new Map<number, number>();
  // ToUnicode object id -> gid -> text
  const cmaps = new Map<number, Map<number, string>>();
  for (let id = 1; id < size; id++) {
    const body = objects[id] ?? '';
    if (/\/Type \/Font\b/.test(body) && /\/Subtype \/Type0/.test(body)) {
      const tu = body.match(/\/ToUnicode (\d+) 0 R/)?.[1];
      if (tu) toUnicode.set(id, Number(tu));
      const desc = body.match(/\/DescendantFonts \[(\d+) 0 R\]/)?.[1];
      if (desc) descendants.set(id, Number(desc));
    }
    if (/\/Subtype \/CIDFontType2/.test(body)) {
      const map = new Map<number, number>();
      const w = body.match(/\/W \[([\s\S]*?)\] \/CIDToGIDMap/)?.[1] ?? '';
      for (const run of w.matchAll(/(\d+) \[([\d ]*)\]/g)) {
        const first = Number(run[1]);
        run[2]
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .forEach((width, i) => map.set(first + i, Number(width)));
      }
      widths.set(id, map);
      const dw = body.match(/\/DW (\d+)/)?.[1];
      if (dw) defaultWidth.set(id, Number(dw));
    }
    if (body.includes('begincmap')) {
      const map = new Map<number, string>();
      for (const block of body.matchAll(/beginbfchar\n([\s\S]*?)\nendbfchar/g)) {
        for (const pair of block[1].matchAll(/<([0-9a-fA-F]+)> <([0-9a-fA-F]+)>/g)) {
          map.set(parseInt(pair[1], 16), utf16be(pair[2]));
        }
      }
      cmaps.set(id, map);
    }
  }

  // /F1 -> font object id, from the page resources.
  const resources = new Map<string, number>();
  for (let id = 1; id < size; id++) {
    for (const block of (objects[id] ?? '').matchAll(/\/Font <<([^>]*)>>/g)) {
      for (const res of block[1].matchAll(/\/(F\d+) (\d+) 0 R/g)) resources.set(res[1], Number(res[2]));
    }
  }

  const lines: string[] = [];
  const glyphs: Record<string, Map<string, { gid: number; width: number }>> = {};
  for (let id = 1; id < size; id++) {
    const body = objects[id] ?? '';
    const stream = streamOf(body);
    if (!stream || !stream.includes(' Tj')) continue;
    for (const op of stream.matchAll(/\/(F\d+) [\d.]+ Tf [\d.]+ g [\d.-]+ [\d.-]+ Td <([0-9A-Fa-f]*)> Tj/g)) {
      const fontId = resources.get(op[1]);
      const cmap = fontId ? cmaps.get(toUnicode.get(fontId) ?? -1) : undefined;
      if (!cmap) fail(`text uses /${op[1]} but no font ToUnicode map is reachable`);
      const descendant = fontId ? descendants.get(fontId) : undefined;
      const perFont = (glyphs[op[1]] ??= new Map());
      let line = '';
      for (let i = 0; i < op[2].length; i += 4) {
        const gid = parseInt(op[2].slice(i, i + 4), 16);
        const ch = cmap?.get(gid) ?? fail(`glyph ${gid} has no ToUnicode entry`);
        const width =
          (descendant === undefined ? undefined : widths.get(descendant)?.get(gid)) ??
          (descendant === undefined ? undefined : defaultWidth.get(descendant)) ??
          1000;
        perFont.set(ch, { gid, width });
        line += ch;
      }
      lines.push(line);
    }
  }

  return {
    raw,
    text: lines.join('\n'),
    glyphs,
    pageCount: (raw.match(/\/Type \/Page[^s]/g) ?? []).length,
    objectCount: size,
  };
}
