import { test, expect } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited, seededDb } from '@/backend/db/core/test-utils';
import type { Exec } from '@/backend/db/core/repo';
import { listScheduled } from '@/backend/db/queries/scheduled';
import { projectState } from '@/backend/db/state';
import { scheduledPostedMap } from '@/shared/select';
import { startFieldsFromTemplate } from '@/lib/scheduled-start';
import { openDb, execFor } from '@/backend/db/core/driver';
import { buildPack, parsePack, extractPack } from '@/backend/db/core/pack';
import { auditLedger } from '@/backend/db/core/entries';

const balanceOf = async (exec: Exec, id: string) =>
  Number((await exec('SELECT current_balance AS b FROM accounts WHERE id = ?', [id]))[0].b);

const installmentPaidOf = async (exec: Exec, id: string) => {
  const all = await listScheduled(exec, 'personal');
  return all.find((t) => t.id === id)?.installmentPaid ?? -1;
};

test('postScheduled posts a resolvable expense template as a transaction', async () => {
  const exec = await seededAndAudited();
  // rt-spotify: $11.99 expense on "Amex Gold" → account cc.
  const ccBefore = await balanceOf(exec, 'cc');
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-spotify' });
  expect(await balanceOf(exec, 'cc')).toBeCloseTo(ccBefore - 11.99, 2);
  // §2: entries replaces transactions; amount is on the account posting.
  const rows = await exec(
    "SELECT e.kind, p.amount FROM entries e JOIN postings p ON p.entry_id = e.id WHERE e.description = 'Spotify Premium' AND p.account_id IS NOT NULL",
  );
  expect(rows.length).toBe(1);
  expect(Number(rows[0].amount)).toBeCloseTo(-11.99, 2);
  expect(String(rows[0].kind)).toBe('expense');
});

test('postScheduled with an explicit date uses it for both date and occurrence_date', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-spotify', date: '2026-07-15' });
  const [row] = await exec(
    "SELECT date, occurrence_date FROM entries WHERE source_template_id = 'rt-spotify'",
  );
  expect(String(row.date)).toBe('2026-07-15');
  expect(String(row.occurrence_date)).toBe('2026-07-15');
});

test('postScheduled with a separate occurrenceDate keeps date and occurrence_date distinct', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'postScheduled', {
    templateId: 'rt-spotify', date: '2026-07-21', occurrenceDate: '2026-07-15',
  });
  const [row] = await exec(
    "SELECT date, occurrence_date FROM entries WHERE source_template_id = 'rt-spotify'",
  );
  expect(String(row.date)).toBe('2026-07-21');
  expect(String(row.occurrence_date)).toBe('2026-07-15');
});

// Parity guard: no date argument must behave exactly as before — stamp the
// wall clock — with occurrence_date resolving to that same value.
test('postScheduled without a date argument stamps today for both date and occurrence_date', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-spotify' });
  const [row] = await exec(
    "SELECT date, occurrence_date FROM entries WHERE source_template_id = 'rt-spotify'",
  );
  expect(String(row.date)).toBe(String(row.occurrence_date));
});

test('generateDueScheduled stamps occurrence_date to the generated occurrence date', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const rows = await exec(
    "SELECT date, occurrence_date FROM entries WHERE source_template_id IS NOT NULL",
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) expect(String(r.occurrence_date)).toBe(String(r.date));
});

test('generateDueScheduled does not regenerate an occurrence posted under a different transaction date', async () => {
  const exec = await seededAndAudited();
  // rt-spotify is monthly on day 22; pay the 2026-05-22 occurrence late, on
  // 2026-05-25, exactly as a user would from the "Post now" sheet.
  await applyMutation(exec, 'postScheduled', {
    templateId: 'rt-spotify', date: '2026-05-25', occurrenceDate: '2026-05-22',
  });
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const rows = await exec(
    "SELECT date, occurrence_date FROM entries WHERE source_template_id = 'rt-spotify'",
  );
  // Resolution keys on occurrence_date ?? date, so the "already posted" set
  // must too — otherwise this regenerates a duplicate 2026-05-22 entry.
  expect(rows.length).toBe(1);
  expect(String(rows[0].date)).toBe('2026-05-25');
  expect(String(rows[0].occurrence_date)).toBe('2026-05-22');
});

test('postScheduled stamps the template category onto the posted transaction', async () => {
  const exec = await seededAndAudited();
  // Build a template that has a category set, then post it manually. The
  // posted row should carry that category — earlier the manual-post path
  // hard-coded category_id to NULL while autopost preserved it.
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-cat', name: 'Coffee subscription', type: 'expense', frequency: 'monthly',
    dayOfMonth: 1, accountId: 'cc', amount: 12, category: 'food',
  });
  await applyMutation(exec, 'postScheduled', { templateId: 'sch-cat' });
  // §2: category is on the category posting (account_id IS NULL); entry carries source_template_id.
  const [row] = await exec(
    "SELECT p.category_id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.source_template_id = 'sch-cat' AND p.account_id IS NULL AND p.category_id IS NOT NULL LIMIT 1",
  );
  expect(String(row.category_id)).toBe('food');
});

test('postScheduled posts to the template\'s linked account', async () => {
  const exec = await seededAndAudited();
  // rt-rent: $1850 expense on Chase Checking (chk).
  const chkBefore = await balanceOf(exec, 'chk');
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-rent' });
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chkBefore - 1850, 2);
});

test('postScheduled splits income across its linked accounts', async () => {
  const exec = await seededAndAudited();
  // rt-salary: $5800 income split 60/25/15 across Chase Checking / Marcus Savings / Fidelity Brokerage.
  const chkBefore = await balanceOf(exec, 'chk');
  const savBefore = await balanceOf(exec, 'sav');
  const invBefore = await balanceOf(exec, 'inv');
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-salary' });
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chkBefore + 5800 * 0.60, 2);
  expect(await balanceOf(exec, 'sav')).toBeCloseTo(savBefore + 5800 * 0.25, 2);
  expect(await balanceOf(exec, 'inv')).toBeCloseTo(invBefore + 5800 * 0.15, 2);
});

test('postScheduled posts a split income template as ONE entry with an account leg per split', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-salary' });

  const entries = await exec("SELECT id FROM entries WHERE source_template_id = 'rt-salary'");
  expect(entries.length).toBe(1);

  const legs = await exec(
    `SELECT p.account_id, p.amount, p.memo FROM postings p
       JOIN entries e ON e.id = p.entry_id
      WHERE e.source_template_id = 'rt-salary' AND p.account_id IS NOT NULL
      ORDER BY p.sort_order`,
  );
  expect(legs.length).toBe(3);
  // Each split's own `description` ("label") has no per-row home on a single
  // entry any more — it is carried onto that leg's memo, reproducing EXACTLY
  // the string the old per-split loop used to stamp as that row's own
  // description ("${desc} · ${label}"; rt-salary has no template description,
  // so desc falls back to its name, "Acme · salary").
  expect(legs.map((l) => String(l.memo))).toEqual([
    'Acme · salary · Daily spending',
    'Acme · salary · Savings sweep',
    'Acme · salary · Auto-invest',
  ]);
  expect(Number(legs[0].amount)).toBeCloseTo(5800 * 0.6, 2);
  expect(Number(legs[1].amount)).toBeCloseTo(5800 * 0.25, 2);
  expect(Number(legs[2].amount)).toBeCloseTo(5800 * 0.15, 2);
});

test('postScheduled split: a split with no label gets no memo (no dangling separator)', async () => {
  const exec = await seededAndAudited();
  await exec("UPDATE scheduled_splits SET description = NULL WHERE template_id = 'rt-salary'");
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-salary' });
  const legs = await exec(
    `SELECT p.memo FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE e.source_template_id = 'rt-salary' AND p.account_id IS NOT NULL
      ORDER BY p.sort_order`,
  );
  expect(legs.map((l) => l.memo)).toEqual([null, null, null]);
});

test('postScheduled split: amount_abs overrides amount_pct when both are set', async () => {
  const exec = await seededAndAudited();
  await exec("UPDATE scheduled_splits SET amount_abs = 999 WHERE id = 'rt-salary-s0'");
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-salary' });
  const [leg] = await exec(
    `SELECT p.amount FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE e.source_template_id = 'rt-salary' AND p.account_id = 'chk'`,
  );
  expect(Number(leg.amount)).toBeCloseTo(999, 2);
});

test('postScheduled: every split resolving to zero still throws error.scheduled.noSplits', async () => {
  const exec = await seededAndAudited();
  await exec("UPDATE scheduled_splits SET amount_pct = 0, amount_abs = NULL WHERE template_id = 'rt-salary'");
  await expect(applyMutation(exec, 'postScheduled', { templateId: 'rt-salary' })).rejects.toThrow(
    'No split amounts to post',
  );
  const entries = await exec("SELECT id FROM entries WHERE source_template_id = 'rt-salary'");
  expect(entries.length).toBe(0);
});

test('updateScheduledSplit updates the nth split by sort order', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'updateScheduledSplit', { templateId: 'rt-salary', index: 1, pct: 30 });
  const rows = await exec("SELECT amount_pct FROM scheduled_splits WHERE template_id = 'rt-salary' ORDER BY sort_order");
  expect(Number(rows[0].amount_pct)).toBe(60); // unchanged
  expect(Number(rows[1].amount_pct)).toBe(30); // updated
});

test('deleteScheduled removes the template and cascades its splits', async () => {
  const exec = await seededAndAudited();
  expect(Number((await exec("SELECT COUNT(*) AS n FROM scheduled_splits WHERE template_id = 'rt-salary'"))[0].n)).toBeGreaterThan(0);
  await applyMutation(exec, 'deleteScheduled', { id: 'rt-salary' });
  expect(Number((await exec("SELECT COUNT(*) AS n FROM scheduled_templates WHERE id = 'rt-salary'"))[0].n)).toBe(0);
  expect(Number((await exec("SELECT COUNT(*) AS n FROM scheduled_splits WHERE template_id = 'rt-salary'"))[0].n)).toBe(0);
});

test('updateScheduled saves account changes and a transfer\'s from account', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'updateScheduled', { id: 'rt-spotify', patch: { accountId: 'sav' } });
  let t = (await listScheduled(exec, 'personal')).find((r) => r.id === 'rt-spotify')!;
  expect(t.accountId).toBe('sav');
  expect(t.account).toBe('Marcus Savings');

  await applyMutation(exec, 'updateScheduled', {
    id: 'rt-sweep', patch: { accountId: 'chk', fromAccountId: 'sav' },
  });
  t = (await listScheduled(exec, 'personal')).find((r) => r.id === 'rt-sweep')!;
  expect(t.accountId).toBe('chk');
  expect(t.account).toBe('Chase Checking');
  expect(t.fromAccountId).toBe('sav');
  expect(t.from).toBe('Marcus Savings');
});

test('updateScheduled silently skips unknown keys without throwing a SQL error', async () => {
  const exec = await seededAndAudited();
  // A stray patch key (typo, stale field name) used to become `undefined = ?`
  // in SQL and throw "near '=': syntax error". The query should ignore it and
  // apply the known fields cleanly.
  await applyMutation(exec, 'updateScheduled', {
    id: 'rt-spotify',
    patch: { name: 'Spotify Family', unknownField: 'noise', anotherTypo: 42 },
  });
  const [r] = await exec("SELECT name FROM scheduled_templates WHERE id = 'rt-spotify'");
  expect(String(r.name)).toBe('Spotify Family');
});

test('createScheduled inserts a template that lists and posts', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'rt-new', ledgerId: 'personal', name: 'Netflix', type: 'expense',
    amount: 19.99, frequency: 'monthly', dayOfMonth: 9, accountId: 'cc', autoPost: true, weekDay: null, color: null,
  });
  const t = (await listScheduled(exec, 'personal')).find((r) => r.id === 'rt-new')!;
  expect(t.name).toBe('Netflix');
  expect(t.amount).toBeCloseTo(19.99, 2);
  expect(t.frequency).toBe('monthly');
  expect(t.account).toBe('Amex Gold');
  const ccBefore = await balanceOf(exec, 'cc');
  await applyMutation(exec, 'postScheduled', { templateId: 'rt-new' });
  expect(await balanceOf(exec, 'cc')).toBeCloseTo(ccBefore - 19.99, 2);

  await expect(applyMutation(exec, 'createScheduled', { name: 'X', type: 'expense', frequency: 'monthly', accountId: '' })).rejects.toThrow();
  await expect(applyMutation(exec, 'createScheduled', { name: 'Y', type: 'nope', accountId: 'cc' })).rejects.toThrow();
});

test('createScheduled and updateScheduled keep start_time through the projection', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-time', ledgerId: 'personal', name: 'Standup', type: 'expense',
    amount: 5, frequency: 'monthly', dayOfMonth: 3, accountId: 'cc',
    startDate: '2026-06-03', startTime: '09:30',
  });
  const read = async () => (await listScheduled(exec, 'personal')).find((r) => r.id === 'sch-time')!;
  let t = await read();
  // The date stays a date; the time lives in its own column.
  expect(t.startDate).toBe('2026-06-03');
  expect(t.startTime).toBe('09:30');

  await applyMutation(exec, 'updateScheduled', { id: 'sch-time', patch: { startTime: '18:45' } });
  t = await read();
  expect(t.startDate).toBe('2026-06-03');
  expect(t.startTime).toBe('18:45');

  // Clearing from the form sends '', which must land as NULL (unset), not ''.
  await applyMutation(exec, 'updateScheduled', { id: 'sch-time', patch: { startTime: '' } });
  t = await read();
  expect(t.startTime ?? null).toBe(null);
  expect((await exec("SELECT start_time FROM scheduled_templates WHERE id = 'sch-time'"))[0].start_time).toBe(null);

  // A non-time is refused rather than stored: the native app parses this column.
  await expect(applyMutation(exec, 'updateScheduled', { id: 'sch-time', patch: { startTime: '9:30' } })).rejects.toThrow();
  await expect(applyMutation(exec, 'createScheduled', {
    name: 'Bad time', type: 'expense', frequency: 'monthly', accountId: 'cc', startTime: '25:00',
  })).rejects.toThrow();
});

test('clearing a legacy start_date time sticks, and a date edit persists', async () => {
  const exec = await seededAndAudited();
  // An old web row kept the whole datetime in start_date, with no start_time.
  await exec("UPDATE scheduled_templates SET start_date = '2026-06-03T18:45', start_time = NULL WHERE id = 'rt-spotify'");
  const read = async () => (await listScheduled(exec, 'personal')).find((r) => r.id === 'rt-spotify')!;
  expect(startFieldsFromTemplate(await read()).startTime).toBe('18:45');

  // Clearing the time must also strip it from start_date, or the legacy
  // fallback would show it again on the next edit.
  await applyMutation(exec, 'updateScheduled', { id: 'rt-spotify', patch: { startTime: null } });
  let t = await read();
  expect(t.startDate).toBe('2026-06-03');
  expect(startFieldsFromTemplate(t).startTime).toBe('');

  // The date field is editable too (it used to be dropped by the column map).
  await applyMutation(exec, 'updateScheduled', { id: 'rt-spotify', patch: { startDate: '2026-07-01' } });
  t = await read();
  expect(t.startDate).toBe('2026-07-01');
});

test('postScheduled posts at the template start_time, and an explicit time wins', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-timed', name: 'Timed', type: 'expense', amount: 3, frequency: 'monthly',
    dayOfMonth: 1, accountId: 'cc', startDate: '2026-06-01', startTime: '09:30',
  });
  await applyMutation(exec, 'postScheduled', { templateId: 'sch-timed', date: '2026-06-01', occurrenceDate: '2026-06-01' });
  let [row] = await exec("SELECT time FROM entries WHERE source_template_id = 'sch-timed'");
  expect(String(row.time)).toBe('09:30');

  await applyMutation(exec, 'postScheduled', {
    templateId: 'sch-timed', date: '2026-07-01', occurrenceDate: '2026-07-01', time: '07:05',
  });
  [row] = await exec("SELECT time FROM entries WHERE source_template_id = 'sch-timed' AND occurrence_date = '2026-07-01'");
  expect(String(row.time)).toBe('07:05');
});

test('generateDueScheduled posts at the template start_time', async () => {
  const exec = await seededAndAudited();
  await exec("UPDATE scheduled_templates SET start_date = '2026-05-01', start_time = '09:30' WHERE id = 'rt-spotify'");
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const rows = await exec("SELECT time FROM entries WHERE source_template_id = 'rt-spotify'");
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) expect(String(r.time)).toBe('09:30');
});

test('addScheduledSplit / removeScheduledSplit manage splits + splits_enabled', async () => {
  const exec = await seededAndAudited();
  // rt-spotify has no splits seeded.
  const flag = async () => Number((await exec("SELECT splits_enabled FROM scheduled_templates WHERE id = 'rt-spotify'"))[0].splits_enabled);
  expect(await flag()).toBe(0);

  await applyMutation(exec, 'addScheduledSplit', { templateId: 'rt-spotify', accountId: 'sav', pct: 40 });
  await applyMutation(exec, 'addScheduledSplit', { templateId: 'rt-spotify', accountId: 'inv', pct: 60 });
  let t = (await listScheduled(exec, 'personal')).find((r) => r.id === 'rt-spotify')!;
  expect(t.splits?.map((s) => s.account)).toEqual(['Marcus Savings', 'Fidelity Brokerage']);
  expect(t.splits?.map((s) => s.pct)).toEqual([40, 60]);
  expect(await flag()).toBe(1);

  // Remove the first split (by index/sort order).
  await applyMutation(exec, 'removeScheduledSplit', { templateId: 'rt-spotify', index: 0 });
  t = (await listScheduled(exec, 'personal')).find((r) => r.id === 'rt-spotify')!;
  expect(t.splits?.map((s) => s.account)).toEqual(['Fidelity Brokerage']);
  expect(await flag()).toBe(1);

  // Removing the last one clears the split-enabled flag.
  await applyMutation(exec, 'removeScheduledSplit', { templateId: 'rt-spotify', index: 0 });
  t = (await listScheduled(exec, 'personal')).find((r) => r.id === 'rt-spotify')!;
  expect(t.splits ?? []).toEqual([]);
  expect(await flag()).toBe(0);

  await expect(applyMutation(exec, 'addScheduledSplit', { templateId: 'rt-spotify', accountId: '  ' })).rejects.toThrow();
});

test('createScheduled rejects an installment total that isn\'t a positive integer', async () => {
  const exec = await seededAndAudited();
  await expect(
    applyMutation(exec, 'createScheduled', {
      id: 'sch-bad', name: 'Bad plan', type: 'expense', frequency: 'monthly',
      dayOfMonth: 1, accountId: 'chk', amount: 100, installmentTotal: 0,
    }),
  ).rejects.toThrow('Installment total must be a positive whole number');
  await expect(
    applyMutation(exec, 'createScheduled', {
      id: 'sch-bad2', name: 'Bad plan 2', type: 'expense', frequency: 'monthly',
      dayOfMonth: 1, accountId: 'chk', amount: 100, installmentTotal: 1.5,
    }),
  ).rejects.toThrow('Installment total must be a positive whole number');
});

test('postScheduled blocks once installmentPaid reaches installmentTotal', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-phone', name: 'Phone contract', type: 'expense', frequency: 'monthly',
    dayOfMonth: 1, accountId: 'chk', amount: 50, installmentTotal: 2,
  });
  // Distinct occurrence dates: one occurrence posts once.
  await applyMutation(exec, 'postScheduled', { templateId: 'sch-phone', date: '2026-05-01', occurrenceDate: '2026-05-01' });
  expect(await installmentPaidOf(exec, 'sch-phone')).toBe(1);
  await applyMutation(exec, 'postScheduled', { templateId: 'sch-phone', date: '2026-06-01', occurrenceDate: '2026-06-01' });
  expect(await installmentPaidOf(exec, 'sch-phone')).toBe(2);
  // The plan is now full; a third post should be rejected.
  await expect(
    applyMutation(exec, 'postScheduled', { templateId: 'sch-phone', date: '2026-07-01', occurrenceDate: '2026-07-01' }),
  ).rejects.toThrow('finished its 2-payment plan');
});

test('installmentPaid counts only CONFIRMED transactions; cancelling a pending leaves it untouched', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-plan', name: 'Furniture 0%', type: 'expense', frequency: 'monthly',
    dayOfMonth: 1, accountId: 'chk', amount: 200, installmentTotal: 12,
    autoPost: false, startDate: '2026-01-01',
  });
  // auto_post=0 creates pending rows — they shouldn't count toward
  // "paid" (the user hasn't confirmed them yet).
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-03-15' });
  // §2: entries replaces transactions.
  const pendingBefore = await exec(
    "SELECT id FROM entries WHERE source_template_id = 'sch-plan' AND status = 'pending'",
  );
  expect(pendingBefore.length).toBeGreaterThan(0);
  expect(await installmentPaidOf(exec, 'sch-plan')).toBe(0);
  // Confirming one of them moves the counter by exactly one.
  await applyMutation(exec, 'confirmTransaction', { id: String(pendingBefore[0].id) });
  expect(await installmentPaidOf(exec, 'sch-plan')).toBe(1);
  // Cancelling another pending row leaves the counter untouched.
  await applyMutation(exec, 'deleteTransaction', { id: String(pendingBefore[1].id) });
  expect(await installmentPaidOf(exec, 'sch-plan')).toBe(1);
});

// Pending rows are payments too: a 2-payment plan whose two occurrences are
// waiting to be confirmed has nothing left to post. Before, postScheduled read
// the confirmed count (0) and booked a third payment.
test('postScheduled counts pending rows against installmentTotal', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-two', name: 'Two payments', type: 'expense', frequency: 'monthly',
    dayOfMonth: 1, accountId: 'chk', amount: 100, installmentTotal: 2,
    startDate: '2026-01-01',
  });
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-03-15' });
  const rows = await exec("SELECT status FROM entries WHERE source_template_id = 'sch-two'");
  expect(rows.map((r) => String(r.status))).toEqual(['pending', 'pending']);
  await expect(
    applyMutation(exec, 'postScheduled', { templateId: 'sch-two', date: '2026-03-15' }),
  ).rejects.toThrow('finished its 2-payment plan');
});

test('generateDueScheduled stops generating once the plan has filled installmentTotal', async () => {
  const exec = await seededAndAudited();
  // 3-month plan starting Jan 2026, daily would over-shoot, monthly is right.
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-cap', name: 'Three-month plan', type: 'expense', frequency: 'monthly',
    dayOfMonth: 1, accountId: 'chk', amount: 100, installmentTotal: 3,
    autoPost: true, startDate: '2026-01-01',
  });
  // After a year, only 3 occurrences should exist (Jan, Feb, Mar) — the cap
  // wins even though monthly occurrences would otherwise have generated 12.
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-12-31' });
  // §2: entries replaces transactions.
  const gen = await exec(
    "SELECT id FROM entries WHERE source_template_id = 'sch-cap'",
  );
  expect(gen.length).toBe(3);
});

test('generateDueScheduled materializes due occurrences, idempotently', async () => {
  const exec = await seededAndAudited();
  const cc0 = await balanceOf(exec, 'cc');
  const chk0 = await balanceOf(exec, 'chk');
  const sav0 = await balanceOf(exec, 'sav');

  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  // rt-spotify (cc, day 22), rt-icloud (cc, day 8), rt-rent (chk, day 1) →
  // 3 expense entries. rt-sweep (chk → sav, day 28) → 1 transfer entry with
  // 2 account postings. All four templates have auto_post=1, so all four are
  // confirmed and move balances at once.
  // §2: entries replace transactions; 1 expense entry = 1 entry (not 2 rows).
  // For transfers: 1 entry, but we check by source_template_id on entries.
  const gen = await exec(
    "SELECT id, status, source_template_id AS t FROM entries WHERE source_template_id IS NOT NULL ORDER BY date",
  );
  // 3 expense entries + 1 transfer entry = 4 total entries.
  expect(gen.length).toBe(4);
  expect(gen.every((r) => String(r.status) === 'confirmed')).toBe(true);
  // Confirmed expenses and the sweep all moved their accounts.
  expect(await balanceOf(exec, 'cc')).toBeCloseTo(cc0 - 11.99 - 9.99, 2);
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chk0 - 1850 - 800, 2);
  expect(await balanceOf(exec, 'sav')).toBeCloseTo(sav0 + 800, 2);

  // Idempotent: a second run adds nothing (dedup via source_template_id + date).
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const again = await exec("SELECT id FROM entries WHERE source_template_id IS NOT NULL");
  expect(again.length).toBe(4);
});

test('generateDueScheduled: auto_post=0 materializes a pending row that does not move balances until confirmed', async () => {
  const exec = await seededAndAudited();
  await exec('UPDATE scheduled_templates SET is_active = 0');
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-manual', ledgerId: 'personal', name: 'Manual bill', type: 'expense',
    amount: 75, frequency: 'monthly', dayOfMonth: 1, accountId: 'chk',
    autoPost: false, startDate: '2026-05-01',
  });
  const chk0 = await balanceOf(exec, 'chk');
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const [row] = await exec("SELECT id, status FROM entries WHERE source_template_id = 'sch-manual'");
  expect(String(row.status)).toBe('pending');
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chk0, 2);
  await applyMutation(exec, 'confirmTransaction', { id: String(row.id) });
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chk0 - 75, 2);
});

test('generateDueScheduled: auto_post=0 on a transfer materializes it pending too', async () => {
  const exec = await seededAndAudited();
  await exec('UPDATE scheduled_templates SET is_active = 0');
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-manual-xfer', ledgerId: 'personal', name: 'Manual sweep', type: 'transfer',
    amount: 50, frequency: 'monthly', dayOfMonth: 1, accountId: 'sav', fromAccountId: 'chk',
    autoPost: false, startDate: '2026-05-01',
  });
  const chk0 = await balanceOf(exec, 'chk');
  const sav0 = await balanceOf(exec, 'sav');
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const rows = await exec(
    "SELECT id, status, description, counterparty_id FROM entries WHERE source_template_id = 'sch-manual-xfer'",
  );
  expect(rows.map((r) => String(r.status))).toEqual(['pending']);
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chk0, 2);
  expect(await balanceOf(exec, 'sav')).toBeCloseTo(sav0, 2);
  // Confirming it is a plain status flip: no merchant match/description rewrite.
  await applyMutation(exec, 'confirmTransaction', { id: String(rows[0].id) });
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chk0 - 50, 2);
  expect(await balanceOf(exec, 'sav')).toBeCloseTo(sav0 + 50, 2);
  const [after] = await exec(
    "SELECT status, description, counterparty_id FROM entries WHERE source_template_id = 'sch-manual-xfer'",
  );
  expect(String(after.status)).toBe('confirmed');
  expect(String(after.description)).toBe('Transfer');
  expect(after.counterparty_id).toBeNull();
});

test('generateDueScheduled: auto_post=1 confirms the generated row and moves balances', async () => {
  const exec = await seededAndAudited();
  await exec('UPDATE scheduled_templates SET is_active = 0');
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-auto', ledgerId: 'personal', name: 'Auto bill', type: 'expense',
    amount: 40, frequency: 'monthly', dayOfMonth: 1, accountId: 'chk',
    autoPost: true, startDate: '2026-05-01',
  });
  const chk0 = await balanceOf(exec, 'chk');
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const [row] = await exec("SELECT status FROM entries WHERE source_template_id = 'sch-auto'");
  expect(String(row.status)).toBe('confirmed');
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chk0 - 40, 2);
});

test('generateDueScheduled: recurring transfer caps at installment_total like other templates', async () => {
  const exec = await seededAndAudited();
  // 3-payment recurring transfer; after a year only 3 occurrences should fire
  // (Jan, Feb, Mar 2026). §2: each occurrence = 1 transfer entry (not 2 rows).
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-recur-xfer', name: 'Auto-savings', type: 'transfer',
    frequency: 'monthly', dayOfMonth: 5, accountId: 'sav', fromAccountId: 'chk',
    amount: 200, installmentTotal: 3, autoPost: true, startDate: '2026-01-01',
  });
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-12-31' });
  // §2: entries replaces transactions; 3 transfer entries, each with 2 postings.
  const entries = await exec(
    "SELECT id FROM entries WHERE source_template_id = 'sch-recur-xfer'",
  );
  expect(entries.length).toBe(3); // 3 transfer entries (one per occurrence)
  // Each transfer entry has 2 account postings (from + to leg).
  const postings = await exec(
    "SELECT p.id FROM postings p JOIN entries e ON p.entry_id = e.id WHERE e.source_template_id = 'sch-recur-xfer' AND p.account_id IS NOT NULL",
  );
  expect(postings.length).toBe(6); // 3 entries × 2 postings
});

test('generateDueScheduled skips an occurrence it has no exchange rate for, and posts the rest', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('krw','personal','Seoul','cash','KRW',0,99,1,1,datetime('now'),datetime('now'))",
  );
  await applyMutation(exec, 'createScheduled', {
    id: 'rt-krw', ledgerId: 'personal', name: 'Seoul rent', type: 'expense', amount: 500000,
    frequency: 'monthly', dayOfMonth: 10, accountId: 'krw', startDate: '2026-04-10',
  });
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  expect(await exec("SELECT id FROM entries WHERE source_template_id = 'rt-krw'")).toEqual([]);
  expect((await exec("SELECT id FROM entries WHERE source_template_id IS NOT NULL")).length).toBeGreaterThan(0);
  expect(await exec("SELECT * FROM exchange_rates WHERE currency = 'KRW'")).toEqual([]);
  // Posting it by hand says why.
  const err = await applyMutation(exec, 'postScheduled', { templateId: 'rt-krw', date: '2026-05-10' }).catch((e) => e);
  expect(err.code).toBe('error.fx.noRate');
});

// A template that throws — a transfer from an account to itself, which only
// imported data can hold — is passed over, not allowed to fail the sweep: that
// rolled back every other template's rows, on every load.
test('generateDueScheduled carries on past a template that throws', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO scheduled_templates (id,ledger_id,name,kind,amount,account_id,from_account_id,frequency,day_of_month,start_date,auto_post,is_active,created_at,updated_at) VALUES ('rt-loop','personal','Loop','transfer',50,'chk','chk','monthly',1,'2026-04-01',1,1,datetime('now'),datetime('now'))",
  );
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  expect(await exec("SELECT id FROM entries WHERE source_template_id = 'rt-loop'")).toEqual([]);
  expect((await exec("SELECT id FROM entries WHERE source_template_id IS NOT NULL")).length).toBe(4);
});

// The SAVEPOINT is per template: one that fails part-way keeps none of its rows.
test('generateDueScheduled keeps none of the rows of a template that fails part-way', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'rt-daily', ledgerId: 'personal', name: 'Coffee', type: 'expense', amount: 4,
    frequency: 'daily', accountId: 'chk', startDate: '2026-05-27',
  });
  await exec(
    "CREATE TEMP TRIGGER boom BEFORE INSERT ON entries WHEN NEW.source_template_id = 'rt-daily' AND NEW.occurrence_date = '2026-05-29' BEGIN SELECT RAISE(ABORT, 'boom'); END",
  );
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  expect(await exec("SELECT id FROM entries WHERE source_template_id = 'rt-daily'")).toEqual([]);
  expect((await exec("SELECT id FROM entries WHERE source_template_id IS NOT NULL")).length).toBe(4);
});

test('a cancelled generated occurrence stays cancelled: the next sweep does not post it again', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const spotifyRows = async () =>
    exec("SELECT id, COALESCE(occurrence_date, date) AS d FROM entries WHERE source_template_id = 'rt-spotify'");
  const [row] = await spotifyRows();
  expect(row).toBeTruthy();

  await applyMutation(exec, 'deleteTransactionSkippingOccurrence', { id: String(row.id), today: '2026-05-30' });
  expect(await spotifyRows()).toEqual([]);
  const [skips] = await exec("SELECT value FROM app_state WHERE key = 'scheduledSkips'");
  expect(JSON.parse(String(skips.value))).toEqual({ 'rt-spotify': [String(row.d)] });

  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  expect(await spotifyRows()).toEqual([]);
  // The other templates are untouched, and the next month's occurrence still comes.
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-06-30' });
  expect((await spotifyRows()).map((r) => String(r.d))).toEqual(['2026-06-22']);
});

test('deleting an occurrence posted early does not skip it', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  const [row] = await exec("SELECT id FROM entries WHERE source_template_id = 'rt-spotify'");
  // "today" before the occurrence date: it goes back to upcoming, not skipped.
  await applyMutation(exec, 'deleteTransactionSkippingOccurrence', { id: String(row.id), today: '2026-05-01' });
  expect(await exec("SELECT value FROM app_state WHERE key = 'scheduledSkips'")).toEqual([]);
});

test('generateDueScheduled honours skips the native app recorded', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO app_state (key,value,created_at,updated_at) VALUES ('scheduledSkips', ?, 'x', 'x')",
    [JSON.stringify({ 'rt-rent': ['2026-05-01'] })],
  );
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  expect(await exec("SELECT id FROM entries WHERE source_template_id = 'rt-rent'")).toEqual([]);
});

// ---------------------------------------------------------------------------
// Skip / unskip one occurrence, post now, splits editor
// ---------------------------------------------------------------------------

const skipsOf = async (exec: Exec) => {
  const [row] = await exec("SELECT value FROM app_state WHERE key = 'scheduledSkips'");
  return row ? (JSON.parse(String(row.value)) as Record<string, string[]>) : null;
};

test('skipScheduledOccurrence stores dates sorted; unskip removes one and drops an empty template key', async () => {
  const exec = await seededAndAudited();
  // rt-spotify is monthly on day 22 from 2026-05-01.
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-06-22' });
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
  expect(await skipsOf(exec)).toEqual({ 'rt-spotify': ['2026-05-22', '2026-06-22'] });

  await applyMutation(exec, 'unskipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
  expect(await skipsOf(exec)).toEqual({ 'rt-spotify': ['2026-06-22'] });
  await applyMutation(exec, 'unskipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-06-22' });
  // The empty key is deleted, not left as [].
  expect(await skipsOf(exec)).toEqual({});
});

test('skipping twice and unskipping a date that is not skipped are no-ops', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
  expect(await skipsOf(exec)).toEqual({ 'rt-spotify': ['2026-05-22'] });

  await applyMutation(exec, 'unskipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-09-22' });
  expect(await skipsOf(exec)).toEqual({ 'rt-spotify': ['2026-05-22'] });
  // Unskip with no key at all is also a no-op.
  await applyMutation(exec, 'unskipScheduledOccurrence', { templateId: 'rt-rent', date: '2026-05-01' });
  expect(await skipsOf(exec)).toEqual({ 'rt-spotify': ['2026-05-22'] });
});

test('skipScheduledOccurrence refuses an unknown template, a non-occurrence and a posted occurrence', async () => {
  const exec = await seededAndAudited();
  await expect(
    applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'nope', date: '2026-05-22' }),
  ).rejects.toThrow('Template not found');

  const nonOccurrence = await applyMutation(exec, 'skipScheduledOccurrence', {
    templateId: 'rt-spotify', date: '2026-05-23',
  }).catch((e) => e);
  expect(nonOccurrence.code).toBe('error.scheduled.notAnOccurrence');
  await expect(
    applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-5-2' }),
  ).rejects.toThrow('is not an occurrence');

  // Money already moved for this occurrence: skipping would only hide it.
  await applyMutation(exec, 'postScheduled', {
    templateId: 'rt-spotify', date: '2026-05-22', occurrenceDate: '2026-05-22',
  });
  const posted = await applyMutation(exec, 'skipScheduledOccurrence', {
    templateId: 'rt-spotify', date: '2026-05-22',
  }).catch((e) => e);
  expect(posted.code).toBe('error.scheduled.skipAlreadyPosted');
  expect(await skipsOf(exec)).toBeNull();
});

test('a skipped occurrence is no longer generated, and the next one still comes', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-30' });
  expect(await exec("SELECT id FROM entries WHERE source_template_id = 'rt-spotify'")).toEqual([]);

  await applyMutation(exec, 'generateDueScheduled', { today: '2026-06-30' });
  const rows = await exec(
    "SELECT COALESCE(occurrence_date, date) AS d FROM entries WHERE source_template_id = 'rt-spotify'",
  );
  expect(rows.map((r) => String(r.d))).toEqual(['2026-06-22']);
});

test('postScheduled posts one occurrence, and it reads posted', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'postScheduled', {
    templateId: 'rt-spotify', date: '2026-05-22', occurrenceDate: '2026-05-22',
  });
  const state = await projectState(exec);
  const posted = scheduledPostedMap(state.transactions);
  // false = posted and confirmed (true would be pending).
  expect(posted.get('rt-spotify|2026-05-22')).toBe(false);
  expect(await exec("SELECT id FROM entries WHERE source_template_id = 'rt-spotify'")).toHaveLength(1);
});

test('scheduled split rows added, updated and removed show up in the posted entry', async () => {
  const exec = await seededAndAudited();
  // rt-salary starts 60/25/15 over chk/sav/inv.
  await applyMutation(exec, 'addScheduledSplit', { templateId: 'rt-salary', accountId: 'sav', pct: 10 });
  await applyMutation(exec, 'updateScheduledSplit', { templateId: 'rt-salary', index: 3, pct: 20 });
  await applyMutation(exec, 'removeScheduledSplit', { templateId: 'rt-salary', index: 2 });

  await applyMutation(exec, 'postScheduled', { templateId: 'rt-salary' });
  const legs = await exec(
    `SELECT p.account_id, p.amount FROM postings p
       JOIN entries e ON e.id = p.entry_id
      WHERE e.source_template_id = 'rt-salary' AND p.account_id IS NOT NULL
      ORDER BY p.sort_order`,
  );
  expect(legs.map((l) => String(l.account_id))).toEqual(['chk', 'sav', 'sav']);
  expect(legs.map((l) => Number(l.amount))).toEqual([3480, 1450, 1160]);
});

test('a .finch pack of skipped and posted data reopens and audits clean', async () => {
  const { exec, driver, close } = await seededDb();
  const root = await mkdtemp(path.join(os.tmpdir(), 'finch-skip-pack-'));
  const dbTmp = path.join(root, 'inner.sqlite3');
  try {
    await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
    await applyMutation(exec, 'postScheduled', {
      templateId: 'rt-spotify', date: '2026-06-22', occurrenceDate: '2026-06-22',
    });

    // VACUUM INTO a real SQLite snapshot, then wrap it in a .finch pack.
    driver.prepare('VACUUM INTO ?').run(dbTmp);
    const dbBytes = new Uint8Array(await readFile(dbTmp));
    const { bytes } = await buildPack({
      dbBytes,
      attachmentFiles: [],
      meta: { appVersion: 'test', schemaVersion: '2026-06-14T00:00:00Z', exportedAt: '2026-06-23T00:00:00.000Z', rowCounts: {} },
    });

    const dest = path.join(root, 'extracted');
    const extracted = await extractPack(await parsePack(bytes), dest);
    const reopened = await openDb(extracted.dbPath);
    try {
      const reExec = execFor(reopened);
      expect(await auditLedger(reExec)).toEqual([]);
      const [skips] = await reExec("SELECT value FROM app_state WHERE key = 'scheduledSkips'");
      expect(JSON.parse(String(skips.value))).toEqual({ 'rt-spotify': ['2026-05-22'] });
      const rows = await reExec(
        "SELECT COALESCE(occurrence_date, date) AS d FROM entries WHERE source_template_id = 'rt-spotify'",
      );
      expect(rows.map((r) => String(r.d))).toEqual(['2026-06-22']);
    } finally {
      reopened.close();
    }
  } finally {
    close();
    await rm(root, { recursive: true, force: true });
  }
});

test('postScheduled refuses an occurrence that is already posted (keyed on occurrenceDate ?? date)', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'postScheduled', {
    templateId: 'rt-spotify', date: '2026-05-22', occurrenceDate: '2026-05-22',
  });
  // Same occurrence, recorded under a different transaction date.
  const err = await applyMutation(exec, 'postScheduled', {
    templateId: 'rt-spotify', date: '2026-05-25', occurrenceDate: '2026-05-22',
  }).catch((e) => e);
  expect(err.code).toBe('error.scheduled.alreadyPosted');
  expect(await exec("SELECT id FROM entries WHERE source_template_id = 'rt-spotify'")).toHaveLength(1);
});

test('postScheduled with expectOpen refuses a date skipped or moved meanwhile; without it a skipped one posts, as natively', async () => {
  const exec = await seededAndAudited();
  const args = { templateId: 'rt-spotify', date: '2026-06-22', occurrenceDate: '2026-06-22' };
  const code = (over: object) => applyMutation(exec, 'postScheduled', { ...args, ...over }).then(() => null, (e: { code?: string }) => e.code);
  const rows = async () => Number((await exec("SELECT COUNT(*) AS n FROM entries WHERE source_template_id = 'rt-spotify'"))[0].n);
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-06-22' });
  expect(await code({ expectOpen: true })).toBe('error.scheduled.skipped');
  expect(await code({ occurrenceDate: '2026-06-21', expectOpen: true })).toBe('error.scheduled.notAnOccurrence');
  expect(await rows()).toBe(0);
  expect(await code({})).toBeNull();
  expect(await code({ expectOpen: true })).toBe('error.scheduled.alreadyPosted');
  expect(await code({ date: '2026-07-22', occurrenceDate: '2026-07-22', expectOpen: true })).toBeNull();
  expect(await rows()).toBe(2);
});

test('deleteScheduled removes the template\'s skip list', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
  expect(await skipsOf(exec)).toEqual({ 'rt-spotify': ['2026-05-22'] });
  await applyMutation(exec, 'deleteScheduled', { id: 'rt-spotify' });
  expect((await skipsOf(exec))?.['rt-spotify']).toBeUndefined();
});

test('a malformed stored skip map is sanitized, not trusted', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO app_state (key,value,created_at,updated_at) VALUES ('scheduledSkips', ?, 'x', 'x')",
    [JSON.stringify({ 'rt-spotify': 5, 'rt-rent': [1, '2026-05-01', null] })],
  );
  // Neither action may throw on the bad values.
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'rt-spotify', date: '2026-05-22' });
  await applyMutation(exec, 'unskipScheduledOccurrence', { templateId: 'rt-rent', date: '2026-05-01' });
  // The bad template value is dropped; the good date survives the round-trip.
  expect(await skipsOf(exec)).toEqual({ 'rt-spotify': ['2026-05-22'] });
});
