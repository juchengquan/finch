// The start date + time fields of the scheduled-item form, kept apart from the
// page so their round trip is testable: a template reads into the fields, the
// fields save back to the template, and the same values come out.
//
// start_date is a date ('YYYY-MM-DD') and start_time an optional 'HH:mm'.
// Older web builds wrote the whole datetime-local value into start_date; its
// time part is shown when start_time is unset, so editing such a row does not
// silently drop the time the user picked.
//
// A stored start_time with seconds ('HH:mm:ss', not the documented shape) is
// normalized to 'HH:mm': the form shows the first five characters, and the next
// save writes them back. The seconds are dropped deliberately.

import type { ScheduledTemplate } from '@/shared/types/scheduled';

export interface StartFields {
  /** 'YYYY-MM-DD', or '' when unknown. */
  startDate: string;
  /** 'HH:mm', or '' for unspecified. */
  startTime: string;
}

export function startFieldsFromTemplate(
  t: Pick<ScheduledTemplate, 'startDate'> & { startTime?: string | null },
): StartFields {
  const raw = t.startDate ?? '';
  const legacyTime = raw.includes('T') ? raw.slice(11, 16) : '';
  return {
    startDate: raw.slice(0, 10),
    // A real start_time wins; '00:00' is a real midnight, so only a falsy value
    // falls back. Sliced to 'HH:mm': the form's time input accepts nothing longer,
    // and a stored 'HH:mm:ss' must not blank the field.
    startTime: (t.startTime || legacyTime).slice(0, 5),
  };
}

export function startArgsFromDraft(d: StartFields): { startDate?: string; startTime: string | null } {
  return {
    startDate: d.startDate || undefined,
    startTime: d.startTime || null,
  };
}
