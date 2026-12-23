'use client';

import { create } from 'zustand';
import { apiFetch, responseError } from '@/lib/api-client';
import type { RateStatus, RefreshAnswer, RefreshResult } from '@/shared/types/rates';
import { applyServerState, mutationsSettled } from '@/lib/store/hydrate';

// Automatic exchange rates as this tab knows them. The server does the fetching and the
// deciding (lib/rates/refresh.ts); this asks it, and puts the new rates on the page.
// Not in the finance store: none of it is in the ledger.

interface RateUpdates {
  /** null until the server has said. */
  status: RateStatus | null;
  /** Requests under way for the reader ("Refresh now"), not the one on opening. */
  running: number;
  /** What the last of those did. */
  result: RefreshResult | null;
}

export const useRateUpdates = create<RateUpdates>()(() => ({ status: null, running: 0, result: null }));

async function send(method: 'GET' | 'POST' | 'PUT', body?: object): Promise<Response> {
  const res = await apiFetch('rates', {
    method,
    cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw await responseError(res, `${method} /api/rates ${res.status}`);
  return res;
}

async function refresh(force: boolean): Promise<RefreshResult> {
  const { result, status, rates } = (await (await send('POST', force ? { force } : {})).json()) as RefreshAnswer;
  if (rates) applyServerState({ exchangeRates: rates });
  useRateUpdates.setState({ status });
  return result;
}

export async function loadRateStatus(): Promise<void> {
  useRateUpdates.setState({ status: (await (await send('GET')).json()) as RateStatus });
}

/** finch was opened: the server fetches if it is time to. */
export const checkRates = (): Promise<RefreshResult> => refresh(false);

/** "Refresh now". Waits for what is being saved first: a currency just switched on is
 *  only fetched once the server knows about it. */
export async function refreshRatesNow(): Promise<void> {
  useRateUpdates.setState((s) => ({ running: s.running + 1, result: null }));
  try {
    await mutationsSettled();
    const result = await refresh(true);
    useRateUpdates.setState({ result });
  } finally {
    useRateUpdates.setState((s) => ({ running: s.running - 1 }));
  }
}

export async function setAutoRates(auto: boolean): Promise<void> {
  const before = useRateUpdates.getState().status;
  if (before) useRateUpdates.setState({ status: { ...before, auto } });
  try {
    useRateUpdates.setState({ status: (await (await send('PUT', { auto })).json()) as RateStatus });
  } catch (err) {
    useRateUpdates.setState({ status: before });
    throw err;
  }
}
