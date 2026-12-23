import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '@/shared/api/actions';
import { withTrimmedName } from '../_shared/trimmed-name';
import { I18nError } from '@/shared/i18n-error';
import { newId } from '@/shared/ids';
import {
  createCounterparty as qCreateCounterparty,
  updateCounterparty as qUpdateCounterparty,
  deleteCounterparty as qDeleteCounterparty,
  verifyCounterparty as qVerifyCounterparty,
  unverifyCounterparty as qUnverifyCounterparty,
} from './queries';
import type { CounterpartyPatch } from '@/shared/types/counterparties';
import { repointBudgetFilter, repointRuleRefs } from '../_shared/merge-refs';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void>;

const str = (v: unknown) => String(v);

export const handlers = {
  createCounterparty: (exec, args: Args['createCounterparty']) => {
    const name = str(args.name).trim();
    if (!name) throw new I18nError('error.required.merchantName', {}, 'Merchant name is required');
    return qCreateCounterparty(exec, {
      id: str(args.id || newId('cp')),
      name,
    });
  },
  updateCounterparty: (exec, args: Args['updateCounterparty']) => {
    const patch = withTrimmedName(args.patch as CounterpartyPatch | undefined);
    if (patch.name !== undefined && !str(patch.name).trim()) {
      throw new I18nError('error.required.merchantName', {}, 'Merchant name is required');
    }
    return qUpdateCounterparty(exec, str(args.id), patch);
  },
  deleteCounterparty: (exec, args: Args['deleteCounterparty']) =>
    qDeleteCounterparty(exec, str(args.id)),
  verifyCounterparty: (exec, args: Args['verifyCounterparty']) =>
    qVerifyCounterparty(exec, str(args.id)),
  unverifyCounterparty: (exec, args: Args['unverifyCounterparty']) =>
    qUnverifyCounterparty(exec, str(args.id)),
  mergeCounterparty: async (exec, args: Args['mergeCounterparty']) => {
    const sourceId = str(args.sourceId);
    const targetId = str(args.targetId);
    await validateMerge(exec, sourceId, targetId);
    await mergeOne(exec, sourceId, targetId);
    await exec('DELETE FROM counterparties WHERE id = ?', [sourceId]);
  },
  mergeCounterparties: async (exec, args: Args['mergeCounterparties']) => {
    const sourceIds = Array.isArray(args.sourceIds) ? args.sourceIds.map(str) : [];
    const targetId = str(args.targetId);
    if (!sourceIds.length) {
      throw new I18nError('error.invalidArgs', {}, 'mergeCounterparties requires at least one source');
    }
    for (const sourceId of sourceIds) await validateMerge(exec, sourceId, targetId);
    for (const sourceId of sourceIds) await mergeOne(exec, sourceId, targetId);
    for (const sourceId of sourceIds) await exec('DELETE FROM counterparties WHERE id = ?', [sourceId]);
  },
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;

/** Guards for one source → target merge: not-self, both exist. Merchants are
 *  global (no ledger_id), so there is no same-ledger guard. Read-only.
 *  Mirrors FinchCore `Counterparties.validateMerge`. */
async function validateMerge(exec: Exec, source: string, target: string): Promise<void> {
  if (source === target) {
    throw new I18nError('error.counterparty.mergeSelf', {}, 'Cannot merge a merchant into itself');
  }
  for (const id of [source, target]) {
    if ((await exec('SELECT 1 FROM counterparties WHERE id = ?', [id])).length === 0) {
      throw new I18nError('error.notFound.counterparty', {}, 'Merchant does not exist');
    }
  }
}

/** Repoint entries linked to `source` (by counterparty_id), the rules naming
 *  it and the budgets filtering on it onto `target`. No guards, no delete.
 *  Mirrors FinchCore `Counterparties.mergeOne`. */
async function mergeOne(exec: Exec, source: string, target: string): Promise<void> {
  await exec('UPDATE entries SET counterparty_id = ? WHERE counterparty_id = ?', [target, source]);
  await repointRuleRefs(exec, 'counterpartyId', 'counterparty_id', source, target);
  await repointBudgetFilter(exec, 'counterparty_ids', source, target);
}
