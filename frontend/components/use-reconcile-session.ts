'use client';

import { useMemo } from 'react';
import { useStored } from '@/components/use-stored';
import {
  LEDGER_COPY_KEY, endSession, parseSession, sessionKey, startSession, updateSession, type ReconcileSession,
} from '@/lib/reconcile-session';

/** An account's open reconcile session, or null (lib/reconcile-session.ts). */
export function useReconcileSession(account: { id: string; isActive: boolean }) {
  const [raw] = useStored('sessionStorage', sessionKey(account.id));
  const [copy] = useStored('localStorage', LEDGER_COPY_KEY);
  return {
    session: useMemo(() => parseSession(raw, copy), [raw, copy]),
    start: () => startSession(account),
    update: (typed: ReconcileSession) => updateSession(account.id, typed),
    end: () => endSession(account.id),
  };
}
