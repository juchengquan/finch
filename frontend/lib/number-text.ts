// What a typed number means. A field reads itself on every key, so each of these also has to
// make sense of a number that is still being typed. The result has a point or nothing: what
// `parseFloat` and `Number` take. The fields that use them are in components/ui/number-input.tsx.

/** "1,234", "1,234,567", "12,34,567". Nobody groups after a leading zero. */
const GROUPED = /^[1-9]\d{0,2}(,\d{2,3})*,\d{3}$/;
/** On the way to a second group: "1,234,", "1,234,5". */
const GROUPING = /^[1-9]\d{0,2}(,\d{3})+,\d*$/;

function read(typed: string, loneCommaGroups: boolean): string {
  const text = typed.replace(/[^0-9.,]/g, '');
  const commas = text.split(',').length - 1;
  const points = text.split('.').length - 1;
  let decimal = '.';
  if (commas && points) {
    // The last sign, unless it is there more often than a decimal sign can be.
    decimal = text.lastIndexOf(',') > text.lastIndexOf('.') ? (commas === 1 ? ',' : '.') : (points === 1 ? '.' : ',');
  } else if (commas) {
    const groups = commas === 1 ? loneCommaGroups && GROUPED.test(text) : GROUPED.test(text) || GROUPING.test(text);
    decimal = groups ? '.' : ',';
  }
  const [whole, ...rest] = text.split(decimal);
  const digits = (part: string) => part.replace(/[.,]/g, '');
  return digits(whole) + (rest.length ? `.${digits(rest.join(''))}` : '');
}

/** An amount. One comma with exactly three digits after it groups thousands: 1,234 is 1234. */
export const cleanAmount = (text: string) => read(text, true);

/** The same for a balance, which may be negative. Its field is a text field: a phone's
 *  number pad has no minus. */
export const cleanBalance = (text: string) => (text.trimStart().startsWith('-') ? '-' : '') + cleanAmount(text);

/** A rate or a percentage, where one comma is always the decimal sign: 1,234 is 1.234. */
export const cleanDecimal = (text: string) => read(text, false);
