// Minimal RFC 4180 CSV builder. Fields containing a comma, double-quote, CR or LF
// are wrapped in double-quotes with internal quotes doubled; rows are CRLF-joined
// (Excel/Sheets friendly).

export interface CsvColumn {
  key: string;
  label: string;
}

function escapeField(value: unknown): string {
  if (value == null) return '';
  const s = String(value);
  // Guard against spreadsheet formula injection in free-text cells (anything a
  // user can type): a string starting with =, +, - or @ is prefixed with a
  // single quote so Excel/Sheets treat it as text. Numeric columns stay
  // numbers: -20 cannot inject a formula, and prefixing it would turn amounts
  // into text for spreadsheet/data consumers.
  const safe = typeof value === 'string' && /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: Record<string, unknown>[], columns: CsvColumn[]): string {
  const header = columns.map((c) => escapeField(c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => escapeField(r[c.key])).join(','));
  return [header, ...body].join('\r\n') + '\r\n';
}
