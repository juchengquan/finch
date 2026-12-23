import { create } from 'zustand';
import { API_VERSION_ERROR } from '@/shared/api/version';

// finch was updated on the server while this page stayed open, so its saves are refused
// (shared/api/version.ts). It stays so until the page is loaded again.
//
// lib/api-client.ts notices it, whoever asked. components/update-notice.tsx says it, once
// and for good. So nobody else says anything about a save that failed for this:
// `isOutdated` tells them.

export const useOutdated = create<{ outdated: boolean }>()(() => ({ outdated: false }));

/** Whether an error is that refusal. */
export const isOutdated = (err: unknown): boolean => (err as { code?: unknown } | null | undefined)?.code === API_VERSION_ERROR;
