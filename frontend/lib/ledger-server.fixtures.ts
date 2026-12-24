// A finch server for screen tests: the real write path over a seeded ledger in
// memory, so a test sees what a press on ✓ did to the books, not only what was sent.

import os from 'node:os';
import path from 'node:path';
import type { setupDom } from './dom.fixtures';
import { applyMutation } from '@/backend/db/mutate';
import { insertAttachment, resolveAttachmentTarget } from '@/backend/db/domain/attachments/queries';
import { commitUndo, discardUndo, planUndo, undoMark } from '@/backend/db/domain/_shared/undo-offer';
import { seededDb } from '@/backend/db/core/test-utils';
import { auditLedger } from '@/backend/db/core/entries';
import { projectState } from '@/backend/db/state';
import { stampState, stateStampHeaders } from '@/backend/db/core/state-stamp';
import { toWireError } from '@/shared/i18n-error';
import { MUTATION_COUNT_HEADER } from '@/shared/mutation-count';
import { MUTATION_ENTRY_ID_HEADER } from '@/shared/mutation-entry-id';
import { UNDO_HEADER } from '@/shared/undo';
import type { ProjectedState } from '@/shared/types/state';
import type { Tx } from '@/shared/types/transactions';

/** What goes wrong with one request: refused before it is done, or done with the
 *  answer lost on the way back; or finch was updated, and the page is an older one. */
export type Trouble = 'refused' | 'lost' | 'outdated';

/** What the backend answers a write of a page from another version of the API. */
export const outdatedAnswer = () =>
  new Response(JSON.stringify({ error: { code: 'error.apiVersion', params: {}, message: 'finch was updated: from the server' } }), { status: 409, headers: { 'x-finch-api': '2' } });

export async function ledgerServer(dom: ReturnType<typeof setupDom>) {
  const { exec } = await seededDb();
  /** Only for the note of receipts to remove, which an undo offer keeps beside it. */
  const file = path.join(os.tmpdir(), `finch-test-${process.pid}-${Math.random().toString(36).slice(2)}.sqlite3`);
  /** Every write that reached the server: actions, and receipts as `upload:<name>`. */
  const writes: string[] = [];
  let offline = false;
  let gate: Promise<void> | null = null;
  let trouble: ((write: string) => Trouble | undefined) | null = null;

  // A state from this test server carries its stamp, as the real one does.
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => {
    const state = body !== null && typeof body === 'object' && 'transactions' in body ? stampState(body) : body;
    return new Response(JSON.stringify(state), { status, headers: { ...stateStampHeaders(state), ...headers } });
  };
  const write = async (name: string, run: () => Promise<Record<string, string>>): Promise<Response> => {
    writes.push(name);
    await gate;
    const wrong = trouble?.(name);
    if (wrong === 'refused') return json({ error: { message: 'Refused by the test' } }, 400);
    if (wrong === 'outdated') return outdatedAnswer();
    const before = await undoMark(exec);
    await exec('SAVEPOINT request');
    let headers: Record<string, string>;
    try {
      headers = await run();
    } catch (err) {
      await exec('ROLLBACK TO request');
      discardUndo(exec);
      return json({ error: toWireError(err) }, 400);
    } finally {
      await exec('RELEASE request');
    }
    // As `withWrite` does around every write.
    await commitUndo(exec, file, await planUndo(exec, file, before));
    if (wrong === 'lost') throw new TypeError('Failed to fetch');
    return json(await projectState(exec), 200, headers);
  };

  const connect = () => dom.serve(async (path, init) => {
    if (path === 'state') {
      if (offline) throw new TypeError('Failed to fetch');
      return json(await projectState(exec));
    }
    if (path === 'mutate') {
      const { action, args } = JSON.parse(String(init!.body)) as { action: string; args: Record<string, unknown> };
      return write(action, async () => {
        const { entryId, count, undo } = await applyMutation(exec, action, args);
        return {
          ...(entryId && { [MUTATION_ENTRY_ID_HEADER]: entryId }),
          ...(count !== undefined && { [MUTATION_COUNT_HEADER]: String(count) }),
          ...(undo && { [UNDO_HEADER]: undo }),
        };
      });
    }
    if (path === 'attachments') {
      const form = init!.body as FormData;
      const file = form.get('file') as File;
      return write(`upload:${file.name}`, async () => {
        const target = (await resolveAttachmentTarget(exec, String(form.get('transactionId'))))!;
        const id = String(form.get('id'));
        if ((await exec('SELECT 1 FROM entry_attachments WHERE id = ?', [id])).length > 0) return {}; // as the route does
        await insertAttachment(exec, {
          id, ledgerId: target.ledgerId, transactionId: target.entryId, kind: 'image',
          relPath: `attachments/x/${file.name}`, mimeType: 'image/jpeg', byteSize: 1, sha256: 'x', originalFilename: file.name,
        });
        return {};
      });
    }
    return undefined;
  });
  connect();

  const state = (): Promise<ProjectedState> => projectState(exec);
  return {
    exec,
    writes,
    state,
    /** Have a write go wrong; null to stop. */
    breaks(rule: typeof trouble) { trouble = rule; },
    /** Writes wait; returns what lets them go on. */
    hold(): () => void {
      let go = () => {};
      gate = new Promise((resolve) => { go = resolve; });
      return () => { gate = null; go(); };
    },
    /** Answer again, after a test cut the line with its own `dom.serve`. */
    connect,
    /** The state can't be read. */
    offline(on: boolean) { offline = on; },
    /** Do something from another tab: the screen under test doesn't hear of it. */
    async elsewhere(action: string, args: Record<string, unknown>) {
      const before = await undoMark(exec);
      const outcome = await applyMutation(exec, action, args);
      await commitUndo(exec, file, await planUndo(exec, file, before));
      return outcome;
    },
    /** Put the ledger on screen, as the first load does. */
    async load() { dom.setStore({ ...(await state()) }); },
    async find(match: (t: Tx) => boolean): Promise<Tx> {
      const tx = (await state()).transactions.find(match);
      if (!tx) throw new Error('no such transaction');
      return tx;
    },
    /** The books are in order. */
    async audit() { return (await Promise.all(['personal', 'family'].map((l) => auditLedger(exec, l, { checkBalances: true })))).flat(); },
  };
}
