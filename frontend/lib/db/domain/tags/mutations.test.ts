import { test, expect } from 'bun:test';
import { applyMutation } from '@/lib/db/mutate';
import { seededAndAudited } from '@/lib/db/core/test-utils';

test('copyTags dedups case-insensitively, updates the dedup set as it goes, and counts new inserts', async () => {
  const exec = await seededAndAudited();
  // Two SOURCE tags differing only in case: a snapshot taken before the loop
  // would let both through.
  await exec("INSERT INTO tags (id,ledger_id,name,created_at,updated_at) VALUES ('src-food-a','personal','Food',datetime('now'),datetime('now'))");
  await exec("INSERT INTO tags (id,ledger_id,name,created_at,updated_at) VALUES ('src-food-b','personal','food',datetime('now'),datetime('now'))");
  await exec("DELETE FROM tags WHERE ledger_id = 'family'");

  const first = await applyMutation(exec, 'copyTags', { fromLedgerId: 'personal', toLedgerId: 'family' });
  const familyRows = await exec("SELECT name FROM tags WHERE ledger_id = 'family'");
  expect(familyRows.filter((r) => String(r.name).toLowerCase() === 'food').length).toBe(1);
  expect(first.count).toBe(familyRows.length);

  const again = await applyMutation(exec, 'copyTags', { fromLedgerId: 'personal', toLedgerId: 'family' });
  expect(again.count).toBe(0);
});

test('copyTags with ids scopes to those tags and reuses an existing match', async () => {
  const exec = await seededAndAudited();
  await exec("INSERT INTO tags (id,ledger_id,name,created_at,updated_at) VALUES ('fam-tax','family','TAX',datetime('now'),datetime('now'))");
  const result = await applyMutation(exec, 'copyTags', {
    fromLedgerId: 'personal',
    toLedgerId: 'family',
    ids: ['tag-tax'],
  });
  // "Tax" matches the target's "TAX" (case-insensitive), so nothing is added.
  expect(result.count).toBe(0);
  expect(
    (await exec("SELECT id FROM tags WHERE ledger_id = 'family' AND lower(name) = 'tax'")).map((r) => String(r.id)),
  ).toEqual(['fam-tax']);
});
