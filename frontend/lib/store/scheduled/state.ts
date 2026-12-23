// frontend/lib/store/scheduled/state.ts — scheduled-domain slice of the
// initial state. Pure data; the action creators (added in Task 4) live
// in scheduled/actions.ts.

import type { ScheduledTemplate } from '@/shared/types/scheduled';

export const scheduledInitial = {
  scheduled: [] as ScheduledTemplate[],
  scheduledSkips: {} as Record<string, string[]>,
} as const;
