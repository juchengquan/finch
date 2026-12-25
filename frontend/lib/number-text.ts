// What a typed number means. A field reads itself on every key, so each of these also has to
// make sense of a number that is still being typed. The result has a point or nothing: what
// `parseFloat` and `Number` take. The fields that use them are in components/ui/number-input.tsx.

/** "1,234", "1,234,567", "12,34,567". Nobody groups after a leading zero. */
const COMMA_GROUPS = /^[1-9]\d{0,2}(,\d{2,3})*,\d{3}$/;
const POINT_GROUPS = /^[1-9]\d{0,2}(\.\d{3})+$/;
/** "1.234.", which may be on its way to "1.234.567,89", also after a zero that was in the field. */
const POINT_GROUPS_BEGUN = /^0*[1-9]\d{0,2}(\.\d{3})+\./;

/** What a Chinese keyboard types: "１０，５０", "－", "。". */
const halfWidth = (typed: string) =>
  typed.replace(/[０-９，．－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/。/g, '.');

/** The digits and signs of a typed text, without the point of "Rs." or "kr.". */
const numberSigns = (typed: string) => halfWidth(typed).replace(/(\p{L})\./gu, '$1').replace(/[^0-9.,]/g, '');

const bare = (text: string) => text.replace(/[.,]/g, '');

/** `text` is digits and signs, never two signs in a row. Taking a sign away must not make
 *  thousands that nobody typed ("1,2,50" is not 1,250), so what follows a sign too many is
 *  only ever added as further decimals. */
function meaning(text: string, loneCommaGroups: boolean): string {
  const last = Math.max(text.lastIndexOf(','), text.lastIndexOf('.'));
  if (last < 0) return text;
  // One sign may be the decimal one: always a point, and a comma where `loneCommaGroups` is off.
  const several = text.search(/[.,]/) !== last;
  if (COMMA_GROUPS.test(text) && (several || loneCommaGroups)) return bare(text);
  if (POINT_GROUPS.test(text) && several) return bare(text);
  const before = text.slice(0, last);
  const after = text.slice(last + 1);
  // Thousands before it make the last sign the decimal one. Where they may be decimals
  // themselves ("1.234.", a rate of "1,234,"), it takes a digit after it too. A rate of
  // "1.085.0" has one point too many, not thousands.
  const rateDecimals = !loneCommaGroups && text[last] === '.' && /^\d+\.\d+$/.test(before);
  const thousands = COMMA_GROUPS.test(before) || (POINT_GROUPS.test(before) && !rateDecimals);
  const surely = after !== '' || (loneCommaGroups && !(text[last] === '.' && before.includes('.')));
  if (bare(before) === before || (thousands && surely)) return `${bare(before)}.${after}`;
  return meaning(before, loneCommaGroups) + after;
}

function read(typed: string, loneCommaGroups: boolean): string {
  let text = numberSigns(typed)
    // Of signs in a row the last one counts, and one in front only where no other follows.
    .replace(/[.,]+(?=[.,])/g, '')
    .replace(/^[.,](?=\d+[.,]\d)/, '');
  // Typed after a zero that was in the field: "01,234".
  if (/,|\..*\./.test(text)) text = text.replace(/^0+(?=\d)/, '');
  return meaning(text, loneCommaGroups);
}

/** What a field shows of a typed text that means `meant`: a comma, and points that group
 *  thousands, stay as typed, since the next key can change what they are. Otherwise the field
 *  shows exactly what it takes. */
export function shownNumber(typed: string, meant: string): string {
  const signs = numberSigns(typed);
  return signs.includes(',') || POINT_GROUPS_BEGUN.test(signs) ? (meant.startsWith('-') ? '-' : '') + signs : meant;
}

/** An amount. One comma with exactly three digits after it groups thousands: 1,234 is 1234. */
export const cleanAmount = (text: string) => read(text, true);

/** The same for a balance, which may be negative. Its field is a text field: a phone's
 *  number pad has no minus. */
export const cleanBalance = (text: string) => (/^\s*[-−]/.test(halfWidth(text)) ? '-' : '') + cleanAmount(text);

/** A rate or a percentage, where one comma is always the decimal sign: 1,234 is 1.234. */
export const cleanDecimal = (text: string) => read(text, false);
