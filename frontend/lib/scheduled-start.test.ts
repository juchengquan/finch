import { test, expect } from 'bun:test';
import { startFieldsFromTemplate, startArgsFromDraft } from './scheduled-start';

test('a template with a start_time round-trips through the form fields', () => {
  const fields = startFieldsFromTemplate({ startDate: '2026-06-03', startTime: '09:30' });
  expect(fields).toEqual({ startDate: '2026-06-03', startTime: '09:30' });
  expect(startArgsFromDraft(fields)).toEqual({ startDate: '2026-06-03', startTime: '09:30' });
});

test('a legacy datetime in start_date shows its time when start_time is null', () => {
  // Before start_time was read, the form wrote the whole datetime-local value
  // into start_date. The time part is what the user picked, so show it.
  expect(startFieldsFromTemplate({ startDate: '2026-06-03T18:45', startTime: null }))
    .toEqual({ startDate: '2026-06-03', startTime: '18:45' });
  // A real start_time wins over the legacy time part.
  expect(startFieldsFromTemplate({ startDate: '2026-06-03T18:45', startTime: '07:15' }))
    .toEqual({ startDate: '2026-06-03', startTime: '07:15' });
  // A stored value with seconds still fits the form's HH:mm input.
  expect(startFieldsFromTemplate({ startDate: '2026-06-03', startTime: '07:15:30' }))
    .toEqual({ startDate: '2026-06-03', startTime: '07:15' });
});

test('a date-only template has no time, and an empty time saves as null', () => {
  expect(startFieldsFromTemplate({ startDate: '2026-06-03' })).toEqual({ startDate: '2026-06-03', startTime: '' });
  expect(startArgsFromDraft({ startDate: '2026-06-03', startTime: '' })).toEqual({ startDate: '2026-06-03', startTime: null });
  // '00:00' is a real midnight, not "unset" (NULL is the documented unset).
  expect(startArgsFromDraft({ startDate: '2026-06-03', startTime: '00:00' })).toEqual({ startDate: '2026-06-03', startTime: '00:00' });
});
