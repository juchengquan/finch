import { expect, test } from 'bun:test';
import { seededDb } from '@/backend/db/core/test-utils';
import { applyMutation } from '@/backend/db/mutate';

async function start() {
  const { exec } = await seededDb();
  for (const id of ['g1', 'g2']) await applyMutation(exec, 'createAccountGroup', { id, ledgerId: 'personal', name: id });
  const groups = async () => (await exec("SELECT id, sort_order AS place FROM account_groups WHERE id IN ('g1', 'g2') ORDER BY id")).map((r) => [r.id, r.place]);
  const accounts = async () => (await exec("SELECT id, group_id AS inside, sort_order AS place FROM accounts WHERE id IN ('chk', 'sav') ORDER BY id")).map((r) => [r.id, r.inside, r.place]);
  return { exec, groups, accounts };
}

test('setAccountOrder: groups and accounts in one write; an account can change group with it', async () => {
  const { exec, groups, accounts } = await start();
  const inside = (await accounts())[0][1];
  await applyMutation(exec, 'setAccountOrder', {
    groups: [{ id: 'g2', patch: { sortOrder: 3 } }, { id: 'g1', patch: { sortOrder: 4 } }],
    accounts: [{ id: 'chk', patch: { sortOrder: 7 } }, { id: 'sav', patch: { sortOrder: 8, groupId: 'g2' } }],
  });
  expect(await groups()).toEqual([['g1', 4], ['g2', 3]]);
  // Without a group given it stays in its own.
  expect(await accounts()).toEqual([['chk', inside, 7], ['sav', 'g2', 8]]);
});

test('setAccountOrder: a place that is no number is refused before anything is written', async () => {
  const { exec, groups, accounts } = await start();
  const before = [await groups(), await accounts()];
  await expect(applyMutation(exec, 'setAccountOrder', {
    groups: [{ id: 'g2', patch: { sortOrder: 0 } }],
    accounts: [{ id: 'chk', patch: { sortOrder: NaN } }],
  })).rejects.toThrow('sortOrder');
  expect([await groups(), await accounts()]).toEqual(before);
});

test('setAccountOrder: a group deleted elsewhere is refused in words, and nothing is written', async () => {
  const { exec, groups, accounts } = await start();
  await applyMutation(exec, 'deleteAccountGroup', { id: 'g2' });
  const before = [await groups(), await accounts()];
  await expect(applyMutation(exec, 'setAccountOrder', {
    groups: [{ id: 'g1', patch: { sortOrder: 5 } }],
    accounts: [{ id: 'chk', patch: { sortOrder: 1, groupId: 'g2' } }],
  })).rejects.toMatchObject({ code: 'error.notFound.accountGroup' });
  expect([await groups(), await accounts()]).toEqual(before);
});

test('setAccountOrder: another ledger’s group is not this account’s to join', async () => {
  const { exec, accounts } = await start();
  await applyMutation(exec, 'createAccountGroup', { id: 'elsewhere', ledgerId: 'family', name: 'Elsewhere' });
  const before = await accounts();
  await expect(applyMutation(exec, 'setAccountOrder', {
    groups: [], accounts: [{ id: 'chk', patch: { sortOrder: 1, groupId: 'elsewhere' } }],
  })).rejects.toMatchObject({ code: 'error.notFound.accountGroup' });
  expect(await accounts()).toEqual(before);
});

test('updateAccount: a change into a group that is gone is refused', async () => {
  const { exec, accounts } = await start();
  const before = await accounts();
  await expect(applyMutation(exec, 'updateAccount', { id: 'chk', patch: { name: 'Renamed', groupId: 'no-such-group' } }))
    .rejects.toMatchObject({ code: 'error.notFound.accountGroup' });
  expect(await accounts()).toEqual(before);
});

test('createAccount: a group that is gone or another ledger’s is refused in words, and nothing is written', async () => {
  const { exec } = await start();
  await applyMutation(exec, 'createAccountGroup', { id: 'elsewhere', ledgerId: 'family', name: 'Elsewhere' });
  const base = { id: 'new', ledgerId: 'personal', name: 'New', type: 'cash', currency: 'USD', openingBalance: 0 };
  for (const groupId of ['no-such-group', 'elsewhere']) {
    await expect(applyMutation(exec, 'createAccount', { ...base, groupId })).rejects.toMatchObject({ code: 'error.notFound.accountGroup' });
  }
  expect(Number((await exec("SELECT COUNT(*) AS n FROM accounts WHERE id = 'new'"))[0].n)).toBe(0);
  // Its own ledger's group is fine.
  await applyMutation(exec, 'createAccount', { ...base, groupId: 'g1' });
  expect(Number((await exec("SELECT COUNT(*) AS n FROM accounts WHERE id = 'new'"))[0].n)).toBe(1);
});

test('updateAccount: the group an account is already in is not refused, even one of another ledger', async () => {
  const { exec, accounts } = await start();
  await applyMutation(exec, 'createAccountGroup', { id: 'elsewhere', ledgerId: 'family', name: 'Elsewhere' });
  // As an older app could have left it: no change of group, so nothing to validate.
  await exec("UPDATE accounts SET group_id = 'elsewhere' WHERE id = 'chk'");
  await applyMutation(exec, 'updateAccount', { id: 'chk', patch: { name: 'Renamed', groupId: 'elsewhere' } });
  expect((await accounts()).find(([id]) => id === 'chk')).toEqual(['chk', 'elsewhere', 0]);
});
