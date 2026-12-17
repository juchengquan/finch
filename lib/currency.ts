// ISO 4217 minor units — mirror of FinchCore's Currencies.minorUnitExceptions.
// The two tables are pinned together by a parity fixture (export-fixtures.ts →
// ios/FinchCore/Tests/ParityTests/Fixtures/currency-minor-units.json); change
// one side without the other and CurrencyParityTests goes red.
//
// Only the exceptions are listed; absence means 2, the ISO default. Codes are
// restricted to the app's pickable set (FinchCore Currencies.iso).
export const MINOR_UNIT_EXCEPTIONS: Record<string, number> = {
  // 0-decimal currencies
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0,
  PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  // 3-decimal currencies
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
};

/** Fraction digits for an ISO 4217 code; absent ⇒ 2 (the ISO default). */
export function minorUnits(currency: string): number {
  return MINOR_UNIT_EXCEPTIONS[currency] ?? 2;
}

/** The most fraction digits any currency has (3: BHD, KWD, …). Every stored
 *  amount has at most this many decimals, so a sum of them is exact here. */
export const FINEST_MINOR_UNITS = Math.max(2, ...Object.values(MINOR_UNIT_EXCEPTIONS));

/** SQL for the digits an account's cached balance is kept to, given the SQL
 *  `column` holding its currency: the currency's minor units, never fewer than 2
 *  (#926). `CASE WHEN c IN ('BHD',…) THEN 3 ELSE 2 END`, built from the table
 *  above, so the audit and the re-derive compare and store a balance at exactly
 *  the precision `recomputeAccountFromPostings` keeps it. Mirror of FinchCore's
 *  `Currencies.balanceDigitsSQL(_:)`; both build the same text. */
export function balanceDigitsSql(column: string): string {
  const byDigits = new Map<number, string[]>();
  for (const [code, digits] of Object.entries(MINOR_UNIT_EXCEPTIONS)) {
    if (digits > 2) byDigits.set(digits, [...(byDigits.get(digits) ?? []), code]);
  }
  if (byDigits.size === 0) return '2';
  const whens = [...byDigits.entries()].sort(([a], [b]) => a - b)
    .map(([digits, codes]) => `WHEN ${column} IN (${codes.sort().map((c) => `'${c}'`).join(',')}) THEN ${digits}`);
  return `CASE ${whens.join(' ')} ELSE 2 END`;
}

/** Half the currency's smallest unit — 0.5 for JPY, 0.005 for USD, 0.0005 for
 *  BHD: the most two figures in that currency can differ by and still be the
 *  same amount once each is rounded to it. Mirror of FinchCore's
 *  `Currencies.halfMinorUnit(for:)`; dividing by an exact power of ten gives
 *  the same double on both sides, and 0.005 exactly for two-decimal codes. */
export function halfMinorUnit(currency: string): number {
  return 0.5 / 10 ** minorUnits(currency);
}
