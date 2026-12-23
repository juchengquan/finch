// backend/db/domain/_shared/manual-order.ts — read-modify-write helpers for the
// manual-order and tracked-currency app_state keys. These are native-first
// keys (no schema column): the native app and the web share them in one DB.
import { getAppState, setAppState } from '../_app/appState';
import { normalizeTrackedCurrencies } from '@/shared/currencies';
import type { Exec } from '../../core/repo';

export const BUDGET_ORDER_KEY = 'budgetOrderByLedger';
export const LEDGER_ORDER_KEY = 'ledgerOrder';
export const TRACKED_CURRENCIES_KEY = 'fxTrackedCurrencies';

/** Parse a JSON value, returning null on absence or malformed text. */
function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** The per-ledger budget order, merged one ledger at a time (like the native
 *  setter) so a concurrent edit to another ledger isn't clobbered. */
export async function setBudgetOrder(exec: Exec, ledgerId: string, budgetIds: string[]): Promise<void> {
  const parsed = parseJson(await getAppState(exec, BUDGET_ORDER_KEY));
  const map: Record<string, string[]> =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>).filter(
            (entry): entry is [string, string[]] => Array.isArray(entry[1]),
          ),
        )
      : {};
  map[ledgerId] = budgetIds;
  await setAppState(exec, BUDGET_ORDER_KEY, JSON.stringify(map));
}

/** The global ledger order: one flat id list, stored verbatim (stale ids are
 *  tolerated on read, exactly like the native `LedgerOrder.sorted`). */
export async function setLedgerOrder(exec: Exec, ledgerIds: string[]): Promise<void> {
  await setAppState(exec, LEDGER_ORDER_KEY, JSON.stringify(ledgerIds));
}

/** Persist the tracked FX currencies. Normalises exactly like the native
 *  setter (trim, uppercase, no USD, de-duped, sorted); an empty list is a real
 *  value ("track nothing"), distinct from never having set the key. */
export async function setTrackedCurrencies(exec: Exec, codes: string[]): Promise<void> {
  await setAppState(exec, TRACKED_CURRENCIES_KEY, JSON.stringify(normalizeTrackedCurrencies(codes)));
}
