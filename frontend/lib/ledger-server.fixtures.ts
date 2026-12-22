// A finch server for screen tests: the real write path over a seeded ledger in
// memory, so a test sees what a press on ✓ did to the books, not only what was sent.

import type { setupDom } from './dom.fixtures';
import { applyMutation } from './db/mutate';
import { insertAttachment, resolveAttachmentTarget } from './db/domain/attachments/queries';
import { seededDb } from './db/core/test-utils';
import { auditLedger } from './db/core/entries';
import { projectState } from './db/state';
import { toWireError } from './i18n-error';
import type { ProjectedState } from './db/core/repo';
import type { Tx } from './store';

/** What goes wrong with one request: refused before it is done, or done with the
 *  answer lost on the way back. */
export type Trouble = 'refused' | 'lost';

export async function ledgerServer(dom: ReturnType<typeof setupDom>) {
  const { exec } = await seededDb();
  /** Every write that reached the server: actions, and receipts as `upload:<name>`. */
  const writes: string[] = [];
  let offline = false;
  let gate: Promise<void> | null = null;
  let trouble: ((write: string) => Trouble | undefined) | null = null;

  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
  const write = async (name: string, run: () => Promise<Record<string, string>>): Promise<Response> => {
    writes.push(name);
    await gate;
    const wrong = trouble?.(name);
    if (wrong === 'refused') return json({ error: { message: 'Refused by the test' } }, 400);
    await exec('SAVEPOINT request');
    let headers: Record<string, string>;
    try {
      headers = await run();
    } catch (err) {
      await exec('ROLLBACK TO request');
      return json({ error: toWireError(err) }, 400);
    } finally {
      await exec('RELEASE request');
    }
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
        const { entryId } = await applyMutation(exec, action, args);
        return entryId ? { 'x-finch-entry-id': entryId } : {} as Record<string, string>;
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
    elsewhere: (action: string, args: Record<string, unknown>) => applyMutation(exec, action, args),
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
