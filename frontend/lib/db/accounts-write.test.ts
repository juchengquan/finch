// Accounts through the write path: net worth, the details, deleting one for good, and
// putting accounts and groups in order.

import { describe, expect, test } from 'bun:test';
import { accountUnused } from '@/shared/account-unused';
import { ACCOUNT_TYPE_VALUES } from '@/shared/account-types';
import { accountOrderChanges, accountSections, moveAccount, moveAccountGroup, withAccountOrder, type AccountSection } from '@/shared/order';
import { withDb } from './core/server';
import { netWorth } from './queries/accounts';
import { ledgerFile } from './ledger-file.fixtures';

const { act, refusal, sql, dump, add, state } = ledgerFile();

const create = (over: Record<string, unknown> = {}) =>
  act('createAccount', { id: 'new', ledgerId: 'personal', name: 'New', type: 'savings', currency: 'USD', ...over });
const accountOf = async (id: string) => (await state()).accounts.find((a) => a.id === id)!;
const worth = () => withDb(({ exec }) => netWorth(exec, 'personal'));

test('a new account of every type counts in net worth, unless it is said not to', async () => {
  let expected = await worth();
  for (const [i, type] of ACCOUNT_TYPE_VALUES.entries()) {
    await create({ id: `n-${type}`, name: type, type, openingBalance: type === 'credit_card' ? -40 : 10 + i });
    expected += type === 'credit_card' ? -40 : 10 + i;
    expect([type, (await accountOf(`n-${type}`)).includeInNetWorth]).toEqual([type, 1]);
  }
  expect(await worth()).toBeCloseTo(expected, 6);
  await create({ id: 'out', name: 'Out', openingBalance: 999, includeInNetWorth: 0 });
  expect((await accountOf('out')).includeInNetWorth).toBe(0);
  expect(await worth()).toBeCloseTo(expected, 6);
});

test('the details are stored, projected, changed and cleared', async () => {
  const details = { institution: 'DBS', accountLast4: '0042', notes: 'joint', statementDay: 5, dueDay: 31, creditLimit: 0 };
  const shown = async () => {
    const { institution, accountLast4, notes, statementDay, dueDay, creditLimit } = await accountOf('new');
    return { institution, accountLast4, notes, statementDay, dueDay, creditLimit };
  };
  const nothing = { institution: null, accountLast4: null, notes: null, statementDay: null, dueDay: null, creditLimit: null };
  await create({ type: 'credit_card', ...details });
  // The zeros in front stay, and a limit of 0 isn't "none".
  expect(await shown()).toEqual(details);
  await act('updateAccount', { id: 'new', patch: { accountLast4: '0001' } });
  expect(await shown()).toEqual({ ...details, accountLast4: '0001' });
  await act('updateAccount', { id: 'new', patch: nothing });
  expect(await shown()).toEqual(nothing);
  await create({ id: 'plain', name: 'Plain' });
  const { institution, creditLimit } = await accountOf('plain');
  expect([institution, creditLimit]).toEqual([null, null]);
});

describe('deleting an account', () => {
  test('goes with its opening balance, whether open or archived', async () => {
    const before = await dump();
    await create({ openingBalance: 250 });
    expect(await refusal('deleteAccount', { id: 'new' })).toBe('done');
    await create({ openingBalance: 250 });
    await act('archiveAccount', { id: 'new' });
    expect(await refusal('deleteAccount', { id: 'new' })).toBe('done');
    const after = await dump();
    for (const table of ['accounts', 'entries', 'postings', 'entries_fts']) expect(after[table]).toEqual(before[table]);
  });

  /** Refused by the server, and not offered by the page: they have to agree. */
  async function refused(code: string) {
    expect(accountUnused(await state(), 'new')).toBe(false);
    const before = await dump();
    expect(await refusal('deleteAccount', { id: 'new' })).toBe(code);
    expect(await dump()).toEqual(before);
  }

  test('is refused while a transaction is on it, posted, pending or a transfer’s other side', async () => {
    await create({ openingBalance: 250 });
    expect(accountUnused(await state(), 'new')).toBe(true);
    const posted = await add({ accountId: 'new' });
    await refused('error.account.hasTransactions');
    await act('deleteTransaction', { id: posted });
    const pending = await add({ accountId: 'new', status: 'pending' });
    await refused('error.account.hasTransactions');
    await act('deleteTransaction', { id: pending });
    await act('createTransfer', { fromAccountId: 'chk', toAccountId: 'new', fromAmount: 5, date: '2026-07-10' });
    await refused('error.account.hasTransactions');
  });

  test('is refused while it has holdings, archived too: they are not deleted along with it', async () => {
    await create({ type: 'investment' });
    await act('createHolding', { id: 'h', accountId: 'new', symbol: 'VTI', shares: 2, costBasis: 100 });
    await refused('error.account.hasHoldings');
    await act('archiveAccount', { id: 'new' });
    await refused('error.account.hasHoldings');
    await act('deleteHolding', { id: 'h' });
    expect(accountUnused(await state(), 'new')).toBe(true);
    expect(await refusal('deleteAccount', { id: 'new' })).toBe('done');
  });

  test('only an archived account with holdings is marked as having them', async () => {
    await create({ type: 'investment' });
    await act('createHolding', { id: 'h', accountId: 'new', symbol: 'VTI', shares: 2, costBasis: 100 });
    await act('archiveAccount', { id: 'chk' });
    const marked = async () => (await state()).accounts.filter((a) => 'archivedHoldings' in a).map((a) => a.id);
    expect(await marked()).toEqual([]);
    await act('archiveAccount', { id: 'new' });
    expect(await marked()).toEqual(['new']);
  });

  test('is refused while a scheduled item uses it: as its account, where a transfer comes from, or for a share', async () => {
    await create({ openingBalance: 250 });
    const uses: Record<string, unknown>[] = [
      { accountId: 'new' }, { type: 'transfer', accountId: 'chk', fromAccountId: 'new' }, { type: 'income', accountId: 'chk' },
    ];
    for (const [i, use] of uses.entries()) {
      await act('createScheduled', { id: `s${i}`, ledgerId: 'personal', name: 'Item', amount: 5, startDate: '2027-01-01', ...use });
      if (use.type === 'income') await act('addScheduledSplit', { templateId: `s${i}`, accountId: 'new', pct: 50 });
      // The opening balance is there still: the refusal takes its delete back.
      await refused('error.account.inUse');
      await act('deleteScheduled', { id: `s${i}` });
    }
    expect(await refusal('deleteAccount', { id: 'new' })).toBe('done');
  });

  test('is refused while a budget or a rule names it, wherever in the rule', async () => {
    await create({ openingBalance: 250 });
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'B', amount: 5, accountIds: ['chk', 'new'] });
    await refused('error.account.inBudget');
    await act('removeBudget', { id: 'b' });
    const leaf = { field: 'account_id', op: 'is', value: 'new' };
    for (const condition of [leaf, { any: [{ field: 'amount', op: 'gt', value: 1 }, { not: { all: [leaf] } }] }, { field: 'account_id', op: 'in', value: ['chk', 'new'] }]) {
      await act('createRule', { id: 'r', ledgerId: 'personal', condition, actions: [{ type: 'mark_reviewed' }] });
      await refused('error.account.inRule');
      await act('deleteRule', { id: 'r' });
    }
    // One on other accounts, or that can't be read, doesn't hold it.
    await act('createBudget', { id: 'b2', ledgerId: 'personal', name: 'B2', amount: 5, accountIds: ['chk'] });
    await act('createRule', { id: 'r2', ledgerId: 'personal', condition: { field: 'merchant', op: 'is', value: 'new' }, actions: [{ type: 'mark_reviewed' }] });
    for (const broken of ['{"all":', 'null']) {
      await sql("UPDATE rules SET condition = ? WHERE id = 'r2'", [broken]);
      expect(accountUnused(await state(), 'new')).toBe(true);
    }
    expect(await refusal('deleteAccount', { id: 'new' })).toBe('done');
  });
});

describe('the order of accounts and groups', () => {
  const mine = async () => {
    const s = await state();
    return {
      groups: s.accountGroups.filter((g) => g.ledgerId === 'personal'),
      accounts: s.accounts.filter((a) => a.ledgerId === 'personal' && a.isActive),
    };
  };
  const sections = async () => { const { groups, accounts } = await mine(); return accountSections(groups, accounts); };
  /** Save an order as the page does, one write per changed row, and give the writes. */
  async function save(next: AccountSection[]) {
    const { groups, accounts } = await mine();
    const changes = accountOrderChanges(next, groups, accounts);
    const shown = withAccountOrder(groups, accounts, changes);
    for (const args of changes.groups) await act('updateAccountGroup', args);
    for (const args of changes.accounts) await act('updateAccount', args);
    // What the page shows meanwhile is what the server lists.
    const after = await mine();
    expect(shown.accounts.map((a) => [a.id, a.groupId, a.groupName, a.sortOrder])).toEqual(after.accounts.map((a) => [a.id, a.groupId, a.groupName, a.sortOrder]));
    expect(shown.groups.map((g) => [g.id, g.sortOrder])).toEqual(after.groups.map((g) => [g.id, g.sortOrder]));
    return changes;
  }

  test('one step at a time, an account goes from the first place to the last and back', async () => {
    await create({ id: 'loose', name: 'Loose' });
    const start = await sections();
    const visited = [JSON.stringify(start)];
    for (const dir of [1, -1] as const) {
      for (;;) {
        const now = await sections();
        const next = moveAccount(now, 'loose', dir);
        if (!next) break;
        await save(next);
        // Saved and read again it is the order that was made.
        expect(await sections()).toEqual(next);
        // Nobody is lost or doubled, and the others keep their order.
        const others = (s: AccountSection[]) => s.map((x) => [x.groupId, x.ids.filter((id) => id !== 'loose')]);
        expect(others(next)).toEqual(others(start));
        visited.push(JSON.stringify(next));
      }
    }
    expect(visited.at(-1)).toBe(visited[0]);
    // Every place in every group, empty ones too.
    const places = start.reduce((n, s) => n + s.ids.filter((id) => id !== 'loose').length + 1, 0);
    expect(new Set(visited).size).toBe(places);
  });

  test('a group moves whole; the accounts without one stay in front', async () => {
    await create({ id: 'loose', name: 'Loose' });
    const start = await sections();
    expect(start[0]).toEqual({ groupId: null, ids: ['loose'] });
    const [, first, second] = start;
    expect(moveAccountGroup(start, first.groupId!, -1)).toBeNull();
    expect(moveAccountGroup(start, start.at(-1)!.groupId!, 1)).toBeNull();
    const next = moveAccountGroup(start, second.groupId!, -1)!;
    expect((await save(next)).accounts).toEqual([]);
    expect(await sections()).toEqual([start[0], second, first, ...start.slice(3)]);
  });

  test('an order that is there already writes nothing, whatever its numbers are', async () => {
    await sql("UPDATE accounts SET sort_order = 7 WHERE ledger_id = 'personal'");
    const { groups, accounts } = await mine();
    expect(accountOrderChanges(await sections(), groups, accounts)).toEqual({ groups: [], accounts: [] });
    // Equal numbers go by name, so moving one has to set them apart.
    const { ids } = (await sections()).find((s) => s.ids.length > 1)!;
    await save(moveAccount(await sections(), ids[1], -1)!);
    expect((await sections()).find((s) => s.ids.includes(ids[0]))!.ids.slice(0, 2)).toEqual([ids[1], ids[0]]);
  });
});
