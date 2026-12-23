import { answer, type ApiAnswer } from '@/backend/api-route';
import { ledgerStatus, backendVersion } from '@/backend/db/core/server';
import { API_VERSION } from '@/shared/api/version';

// GET /api/health: the program, and whether it has the ledger open. For a health check,
// not for data: nothing of the ledger is in it, and it never opens the ledger itself.
export async function GET(): Promise<ApiAnswer<'GET /api/health'>> {
  const ledger = await ledgerStatus();
  return answer<'GET /api/health'>({ app: 'finch', version: backendVersion(), apiVersion: API_VERSION, ledger });
}
