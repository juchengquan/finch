// What a typed number means. A field reads itself on every key, so each of these also has to
// make sense of a number that is still being typed. The result has a point or nothing: what
// `parseFloat` and `Number` take. The fields that use them are in components/ui/number-input.tsx.

/** "1,234", "1,234,567", "12,34,567". Nobody groups after a leading zero. */
const COMMA_GROUPS = /^[1-9]\d{0,2}(,\d{2,3})*,\d{3}$/;
const POINT_GROUPS = /^[1-9]\d{0,2}(\.\d{3})+$/;

/** The digits and signs of a typed text. A Chinese keyboard's "，" and "．" are the same signs. */
export const numberSigns = (typed: string) => typed.normalize('NFKC').replace(/[^0-9.,]/g, '');

const bare = (text: string) => text.replace(/[.,]/g, '');

function read(typed: string, loneCommaGroups: boolean): string {
  let text = numberSigns(typed);
  // Typed after a zero that was in the field: "01,234".
  if (text.includes(',')) text = text.replace(/^0+(?=\d)/, '');
  for (;;) {
    const last = Math.max(text.lastIndexOf(','), text.lastIndexOf('.'));
    if (last < 0) return text;
    if (COMMA_GROUPS.test(text) && (loneCommaGroups || text.indexOf(',') !== last)) return bare(text);
    const before = text.slice(0, last);
    const after = text.slice(last + 1);
    // Thousands before it make the last sign the decimal one. For a rate they may be its
    // decimals ("1.234"), so there it takes a digit after it too.
    const thousands = COMMA_GROUPS.test(before) || (text[last] === ',' && POINT_GROUPS.test(before));
    if (bare(before) === before || (thousands && (loneCommaGroups || after))) return `${bare(before)}.${after}`;
    // A sign too many: "10.50,", "1.2.3".
    text = before + after;
  }
}

/** An amount. One comma with exactly three digits after it groups thousands: 1,234 is 1234. */
export const cleanAmount = (text: string) => read(text, true);

/** The same for a balance, which may be negative. Its field is a text field: a phone's
 *  number pad has no minus. */
export const cleanBalance = (text: string) => (text.trimStart().startsWith('-') ? '-' : '') + cleanAmount(text);

/** A rate or a percentage, where one comma is always the decimal sign: 1,234 is 1.234. */
export const cleanDecimal = (text: string) => read(text, false);
