// Test-only: structurally validate the PDFs lib/report/pdf.ts emits. Shared by
// the writer's own tests and the export route's, so a route response is
// checked as a real PDF and not just for its magic bytes.

export interface PdfCheck {
  /** The file decoded as Latin-1 (the encoding the writer emits). */
  text: string;
  pageCount: number;
  objectCount: number;
}

export function validatePdf(bytes: Uint8Array): PdfCheck {
  const text = Buffer.from(bytes).toString('latin1');
  const fail = (why: string): never => {
    throw new Error(`invalid PDF: ${why}`);
  };

  if (!text.startsWith('%PDF-1.4\n')) fail('missing %PDF-1.4 header');
  if (!text.trimEnd().endsWith('%%EOF')) fail('missing %%EOF');

  const startxref = text.lastIndexOf('startxref');
  if (startxref < 0) fail('missing startxref');
  const offset = Number(text.slice(startxref + 'startxref'.length).trim().split(/\s/)[0]);
  if (text.slice(offset, offset + 4) !== 'xref') fail(`startxref ${offset} does not point at the xref table`);

  const xref = text.slice(offset);
  const size = Number(xref.match(/^xref\n0 (\d+)\n/)?.[1]);
  if (!Number.isFinite(size) || size < 1) fail('malformed xref header');
  const entries = [...xref.matchAll(/^(\d{10}) (\d{5}) ([fn]) $/gm)];
  if (entries.length !== size) fail(`xref has ${entries.length} entries, header says ${size}`);
  if (entries[0][3] !== 'f') fail('object 0 must be free');
  for (let id = 1; id < size; id++) {
    const at = Number(entries[id][1]);
    if (entries[id][3] !== 'n') fail(`object ${id} is not in use`);
    if (text.slice(at, at + `${id} 0 obj`.length) !== `${id} 0 obj`) {
      fail(`xref entry for object ${id} points at ${at}, not its object`);
    }
    if (text.indexOf('endobj', at) < at) fail(`object ${id} is not terminated`);
  }
  if (!xref.includes('/Root 1 0 R')) fail('trailer has no /Root');
  if (!xref.includes(`/Size ${size}`)) fail('trailer /Size disagrees with the xref');

  for (const m of text.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)) {
    if (m[2].length !== Number(m[1])) fail(`stream declares /Length ${m[1]} but is ${m[2].length} bytes`);
  }

  return {
    text,
    pageCount: (text.match(/\/Type \/Page[^s]/g) ?? []).length,
    objectCount: size,
  };
}
