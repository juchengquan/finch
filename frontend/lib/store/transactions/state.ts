// frontend/lib/store/transactions/state.ts — transactions-domain slice of
// the initial state. Pure data; the action creators (added in Task 4)
// live in transactions/actions.ts. `attachments` is part of the
// transactions slice (they're projected off transactions, not their own
// domain). The `scheduled` array lives in scheduled/state.ts; `transfers`
// don't own a state slice (they're two transaction rows sharing a
// `transferGroupId`).

import type { Attachment } from '@/shared/types/attachments';
import type { Tx } from '@/shared/types/transactions';

export const transactionsInitial = {
  transactions: [] as Tx[],
  attachments: [] as Attachment[],
} as const;
