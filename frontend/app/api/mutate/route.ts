import { NextResponse } from 'next/server';
import { queueBackup } from '@/lib/db/backup-queue';
import { withWrite } from '@/lib/db/core/server';
import { applyMutation, isAmbientCapable, type MutationOutcome } from '@/lib/db/mutate';
import { errorMessage, errorResponse } from '@/lib/api-error';
import { SKIPPED_LOCKED_HEADER } from '@/lib/locked-skipped';
import { MUTATION_COUNT_HEADER } from '@/lib/mutation-count';
import { MUTATION_ENTRY_ID_HEADER } from '@/lib/mutation-entry-id';
import { UNDO_HEADER } from '@/lib/undo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Body = { action: string; args?: Record<string, unknown>; origin?: unknown };

// One write endpoint. Each action runs SQL against the authoritative server DB
// (the DB's triggers maintain balances/summaries); the new full state is
// returned so the client can refresh its cache.
//
// Errors are `{ error: { message, code?, params? } }` (lib/api-error.ts). A
// refusal from the engine (an I18nError: unknown action, duplicate, a missing
// field) is a 400; anything else is a 500.
//
// The SKIPPED_LOCKED_HEADER response header is kept for wire compatibility but
// is never set now: nothing is skipped (#953). The body stays the state, the
// same shape as every other write.
export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return errorMessage('Invalid JSON', 400);
  }
  if (typeof body?.action !== 'string' || !body.action) return errorMessage('Missing action', 400);
  // Absent means the user asked. Only 'ambient' is accepted besides, and only
  // for an action the app runs on its own (AMBIENT_CAPABLE): a user's change is
  // always counted for the overwrite warning (design §7.2).
  if ('origin' in body && body.origin !== 'ambient') return errorMessage('Invalid origin', 400);
  const origin = body.origin === 'ambient' ? 'ambient' : 'user';
  if (origin === 'ambient' && !isAmbientCapable(body.action)) {
    return errorMessage(`"${body.action}" can't be marked ambient`, 400);
  }
  try {
    let outcome: MutationOutcome = { skippedLocked: 0 };
    const state = await withWrite(async (exec) => {
      outcome = await applyMutation(exec, body.action, body.args ?? {}, { origin });
    });
    // What the app does by itself on opening isn't a change worth a backup.
    if (origin === 'user') queueBackup();
    const res = NextResponse.json(state);
    if (outcome.skippedLocked > 0) res.headers.set(SKIPPED_LOCKED_HEADER, String(outcome.skippedLocked));
    if (outcome.count !== undefined) res.headers.set(MUTATION_COUNT_HEADER, String(outcome.count));
    if (outcome.entryId !== undefined) res.headers.set(MUTATION_ENTRY_ID_HEADER, outcome.entryId);
    if (outcome.undo !== undefined) res.headers.set(UNDO_HEADER, outcome.undo);
    return res;
  } catch (err) {
    console.error(`POST /api/mutate (${body.action}) failed`, err);
    return errorResponse(err);
  }
}
