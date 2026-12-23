import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '@/shared/api/actions';
import { withTrimmedName } from '../_shared/trimmed-name';
import { I18nError } from '@/shared/i18n-error';
import { newId } from '@/shared/ids';
import {
  createAccountGroup as qCreateAccountGroup,
  updateAccountGroup as qUpdateAccountGroup,
  deleteAccountGroup as qDeleteAccountGroup,
  assertAccountGroupInLedger,
} from './queries';
import { updateAccount as qUpdateAccount } from '../accounts/queries';
import type { AccountGroupPatch } from '@/shared/types/accountGroups';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void>;

const str = (v: unknown) => String(v);

export const handlers = {
  createAccountGroup: (exec, args: Args['createAccountGroup']) => {
    const name = str(args.name).trim();
    if (!name) throw new I18nError('error.required.groupName', {}, 'Group name is required');
    return qCreateAccountGroup(exec, {
      id: str(args.id || newId('ag')),
      ledgerId: str(args.ledgerId || 'personal'),
      name,
      color: args.color ?? null,
    });
  },
  updateAccountGroup: (exec, args: Args['updateAccountGroup']) => {
    const patch = withTrimmedName(args.patch as AccountGroupPatch | undefined);
    if (patch.name !== undefined && !str(patch.name).trim()) {
      throw new I18nError('error.required.groupName', {}, 'Group name is required');
    }
    return qUpdateAccountGroup(exec, str(args.id), patch);
  },
  /** Groups and accounts in another order, in one write: all of it or nothing. An
   *  account that goes to another group carries that too. */
  setAccountOrder: async (exec, args: Args['setAccountOrder']) => {
    const groups = Array.isArray(args.groups) ? args.groups : [];
    const accounts = Array.isArray(args.accounts) ? args.accounts : [];
    // Before anything is written: at the SQL bind it would fail halfway through.
    if ([...groups, ...accounts].some(({ patch }) => !Number.isFinite(patch?.sortOrder))) {
      throw new I18nError('error.invalidArgs', {}, 'sortOrder must be a finite number');
    }
    // A group deleted elsewhere, or another ledger's: refused in words, before the
    // first write, not by the database halfway through.
    for (const { id, patch } of accounts) {
      if (patch.groupId === undefined || patch.groupId === null) continue;
      const [acct] = await exec('SELECT ledger_id AS ledgerId FROM accounts WHERE id = ?', [str(id)]);
      if (acct) await assertAccountGroupInLedger(exec, str(patch.groupId), String(acct.ledgerId));
    }
    for (const { id, patch } of groups) await qUpdateAccountGroup(exec, str(id), { sortOrder: patch.sortOrder });
    for (const { id, patch: { sortOrder, groupId } } of accounts) {
      await qUpdateAccount(exec, str(id), { sortOrder, ...(groupId !== undefined && { groupId }) });
    }
  },
  deleteAccountGroup: (exec, args: Args['deleteAccountGroup']) =>
    qDeleteAccountGroup(exec, str(args.id)),
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;
