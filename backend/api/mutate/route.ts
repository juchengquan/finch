import { queueBackup } from '@/backend/db/backup-queue';
import { withWrite } from '@/backend/db/core/server';
import { applyMutation, isAction, isAmbientCapable, type MutationOutcome } from '@/backend/db/mutate';
import { errorMessage, errorResponse } from '@/backend/api-error';
import { answer, bodyOf, type ApiAnswer, type SentBody } from '@/backend/api-route';
import { SKIPPED_LOCKED_HEADER } from '@/shared/locked-skipped';
import { MUTATION_COUNT_HEADER } from '@/shared/mutation-count';
import { MUTATION_ENTRY_ID_HEADER } from '@/shared/mutation-entry-id';
import { SAVE_HEADER } from '@/shared/saves';
import { UNDO_HEADER } from '@/shared/undo';
import { logFault } from '@/backend/log';

// One write endpoint. Each action runs SQL against the authoritative server DB
// (the DB's triggers maintain balances/summaries); the new full state is
// returned so the client can refresh its cache.
//
// Errors are `{ error: { message, code?, params? } }` (backend/api-error.ts). A
// refusal from the engine (an I18nError: unknown action, duplicate, a missing
// field) is a 400; anything else is a 500.
//
// The SKIPPED_LOCKED_HEADER response header is kept for wire compatibility but
// is never set now: nothing is skipped (#953). The body stays the state, the
// same shape as every other write.
export async function POST(req: Request): Promise<ApiAnswer<'POST /api/mutate'>> {
  let body: SentBody<'POST /api/mutate'>;
  try {
    body = await bodyOf<'POST /api/mutate'>(req);
  } catch {
    return errorMessage('Invalid JSON', 400);
  }
  const action = body?.action;
  if (!body || typeof action !== 'string' || !action) return errorMessage('Missing action', 400);
  // Absent means the user asked. Only 'ambient' is accepted besides, and only
  // for an action the app runs on its own (AMBIENT_CAPABLE): a user's change is
  // always counted for the overwrite warning (design §7.2).
  if ('origin' in body && body.origin !== 'ambient') return errorMessage('Invalid origin', 400);
  const origin = body.origin === 'ambient' ? 'ambient' : 'user';
  if (origin === 'ambient' && !isAmbientCapable(action)) {
    return errorMessage(`"${action}" can't be marked ambient`, 400);
  }
  // Each action checks its own args.
  const args = (body.args ?? {}) as Record<string, unknown>;
  try {
    let outcome: MutationOutcome = { skippedLocked: 0 };
    const state = await withWrite(async (exec) => {
      outcome = await applyMutation(exec, action, args, { origin });
    }, req.headers.get(SAVE_HEADER));
    queueBackup({ opening: origin === 'ambient' });
    return answer<'POST /api/mutate'>(state, {
      [SKIPPED_LOCKED_HEADER]: outcome.skippedLocked > 0 ? String(outcome.skippedLocked) : undefined,
      [MUTATION_COUNT_HEADER]: outcome.count === undefined ? undefined : String(outcome.count),
      [MUTATION_ENTRY_ID_HEADER]: outcome.entryId,
      [UNDO_HEADER]: outcome.undo,
    });
  } catch (err) {
    logFault(`POST /api/mutate (${isAction(action) ? action : 'unknown action'}) failed`, err);
    return errorResponse(err);
  }
}
