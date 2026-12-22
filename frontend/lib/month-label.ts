// Month and date-range names for charts and period captions, in the user's language.
// Months are `YYYY-MM`, days `YYYY-MM-DD`; both are read as UTC, so the time zone
// never moves them. A month of transactions is headed by `monthHeading` instead.

const at = (date: string) => new Date(`${date.length === 7 ? `${date}-01` : date}T12:00:00Z`);

const format = (locale: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });

/** `Dec`, `12月` */
export const monthShort = (month: string, locale: string) => format(locale, { month: 'short' }).format(at(month));

/** `Dec 2026`, `2026年12月` */
export const monthYear = (month: string, locale: string) =>
  format(locale, { month: 'short', year: 'numeric' }).format(at(month));

/** `Jul – Dec 2026` */
export const monthRange = (from: string, to: string, locale: string) =>
  format(locale, { month: 'short', year: 'numeric' }).formatRange(at(from), at(to));

/** `Dec 14 – 20`, `Nov 30 – Dec 6` */
export const dayRange = (from: string, to: string, locale: string) =>
  format(locale, { month: 'short', day: 'numeric' }).formatRange(at(from), at(to));

/** `Thu, Dec 17` */
export const dayName = (date: string, locale: string) =>
  format(locale, { weekday: 'short', month: 'short', day: 'numeric' }).format(at(date));
