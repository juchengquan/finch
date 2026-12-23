import { expect, test } from 'bun:test';
import { seededDb } from '@/lib/db/core/test-utils';
import { applyMutation } from '@/lib/db/mutate';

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
