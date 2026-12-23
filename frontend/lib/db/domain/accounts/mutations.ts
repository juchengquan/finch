import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '@/shared/api/actions';
import { withTrimmedName } from '../_shared/trimmed-name';
import { I18nError } from '@/shared/i18n-error';
import { isAccountType } from '@/shared/account-types';
import { checkAmount, checkDate } from '../_shared/accepted';
import { newId } from '@/shared/ids';
import { roundToMinorUnits } from '@/shared/round';
import { deleteEntry, postOpening } from '../../core/entries';
import {
  createAccount as qCreateAccount,
  updateAccount as qUpdateAccount,
  archiveAccount as qArchiveAccount,
  unarchiveAccount as qUnarchiveAccount,
  deleteAccount as qDeleteAccount,
} from './queries';
import type { AccountPatch } from '@/shared/types/accounts';
import { assertAccountGroupInLedger } from '../accountGroups/queries';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void>;

const str = (v: unknown) => String(v);

export const handlers = {
  createAccount: async (exec, args: Args['createAccount']) => {
    const ledgerId = str(args.ledgerId || 'personal');
    const name = str(args.name).trim();
    if (!name) throw new I18nError('error.required.accountName', {}, 'Account name is required');
    const type = str(args.type || 'savings');
    if (!isAccountType(type)) throw new I18nError('error.account.unknownType', { type }, `Unknown account type "${type}"`);
    const currency = str(args.currency || 'SGD');
    const openingBalance = Number(args.openingBalance ?? 0);
    checkAmount(openingBalance, currency, { zero: true });
    if (args.openingDate) checkDate(args.openingDate);
    const groupId = args.groupId ? str(args.groupId) : null;
    if (groupId !== null) await assertAccountGroupInLedger(exec, groupId, ledgerId);
    await qCreateAccount(exec, {
      id: str(args.id || newId('acct')),
      ledgerId,
      name,
      type,
      currency,
      groupId,
      openingBalance,
      openingDate: args.openingDate ? str(args.openingDate) : null,
      color: args.color ? str(args.color) : null,
      includeInNetWorth: args.includeInNetWorth == null ? undefined : Number(args.includeInNetWorth) ? 1 : 0,
      icon: args.icon ? str(args.icon) : null,
      notes: args.notes ? str(args.notes) : null,
      statementDay: args.statementDay == null ? null : Number(args.statementDay),
      dueDay: args.dueDay == null ? null : Number(args.dueDay),
      creditLimit: args.creditLimit == null ? null : Number(args.creditLimit),
      institution: args.institution ? str(args.institution) : null,
      accountLast4: args.accountLast4 ? str(args.accountLast4) : null,
    });
  },
  updateAccount: async (exec, args: Args['updateAccount']) => {
    const patch = withTrimmedName(args.patch as AccountPatch | undefined);
    if (patch.name !== undefined && !str(patch.name).trim()) throw new I18nError('error.required.accountName', {}, 'Account name is required');
    if (patch.type !== undefined && !isAccountType(str(patch.type))) {
      throw new I18nError('error.account.unknownType', { type: String(patch.type) }, `Unknown account type "${patch.type}"`);
    }
    // Only a group it moves into: the one it is in already is data as it is, and
    // refusing it would refuse a plain rename.
    if (patch.groupId !== undefined && patch.groupId !== null) {
      const [acct] = await exec('SELECT ledger_id AS ledgerId, group_id AS groupId FROM accounts WHERE id = ?', [str(args.id)]);
      if (acct && acct.groupId !== patch.groupId) {
        await assertAccountGroupInLedger(exec, String(patch.groupId), String(acct.ledgerId));
      }
    }
    await qUpdateAccount(exec, str(args.id), patch);
  },
  // Set/replace/remove the opening entry after creation. Mirrors FinchCore's
  // `Accounts.setOpening`: delete the `open-<id>` entry, re-post it when the
  // amount rounds to non-zero, and keep the old date unless one is given.
  setOpeningBalance: async (exec, args: Args['setOpeningBalance']) => {
    const id = str(args.id);
    const amount = Number(args.amount);
    if (!Number.isFinite(amount)) throw new I18nError('error.invalidArgs', {}, 'Invalid arguments for this action');
    const [acct] = await exec('SELECT ledger_id, currency FROM accounts WHERE id = ?', [id]);
    if (!acct) throw new I18nError('error.notFound.account', {}, 'Account not found');
    checkAmount(amount, String(acct.currency), { zero: true });
    const ledgerId = String(acct.ledger_id);
    const entryId = `open-${id}`;
    const [existing] = await exec('SELECT date FROM entries WHERE id = ?', [entryId]);
    const existingDate = existing?.date == null ? null : String(existing.date);
    if (args.date) checkDate(args.date, existingDate);
    if (existingDate != null) await deleteEntry(exec, entryId);
    if (roundToMinorUnits(amount, String(acct.currency)) !== 0) {
      // An explicit date wins; otherwise keep the opening entry's date, and
      // only fall back to today for an account that never had one. Editing
      // just the amount must not silently re-date the entry to now.
      const date = args.date ? str(args.date) : existingDate ?? new Date().toISOString().slice(0, 10);
      await postOpening(exec, { ledgerId, accountId: id, amount, date });
    }
    await exec("UPDATE accounts SET updated_at = datetime('now') WHERE id = ?", [id]);
  },
  archiveAccount: (exec, args: Args['archiveAccount']) =>
    qArchiveAccount(exec, str(args.id)),
  unarchiveAccount: (exec, args: Args['unarchiveAccount']) =>
    qUnarchiveAccount(exec, str(args.id)),
  deleteAccount: async (exec, args: Args['deleteAccount']) => {
    try {
      await qDeleteAccount(exec, str(args.id));
    } catch (err) {
      if (/FOREIGN KEY constraint failed/i.test(String((err as Error)?.message ?? err))) {
        throw new I18nError('error.account.inUse', {}, 'Account is in use by a scheduled item — archive it instead');
      }
      throw err;
    }
  },
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;
