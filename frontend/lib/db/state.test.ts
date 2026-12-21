import { test, expect } from 'bun:test';
import { buildState, projectState } from '@/lib/db/state';
import { applyMutation } from '@/lib/db/mutate';
import { listCounterparties } from '@/lib/db/queries/counterparties';
import { addTransaction } from '@/lib/db/domain/transactions/queries';
import { freshDb, seededDb, seededAndAudited } from './core/test-utils';
import type { PersistState } from './core/repo';

const sample: PersistState = {
  transactions: [
    { id: 't01', merchant: 'Blue Bottle', category: 'food', amount: -6.75, account: 'cc', date: '2026-05-24', time: '08:14', note: 'Cortado', pending: false },
    { id: 't03', merchant: 'Lyft', category: 'trans', amount: -18.4, account: 'cc', date: '2026-05-23', time: '14:01', pending: true },
    { id: 't05', merchant: 'Acme Payroll', category: null, amount: 2900, account: 'chk', date: '2026-05-22', time: '00:00', pending: false, kind: 'income' },
    { id: 'f01', merchant: 'FairPrice', category: 'f-grocery', amount: -128.4, account: 'f-dbs', date: '2026-05-24', pending: false, ledgerId: 'family' },
  ],
};

test('buildState + projectState recover the persisted transactions', async () => {
  const { exec } = await freshDb();
  await buildState(exec, sample);
  const loaded = await projectState(exec);
  expect(loaded.transactions).toHaveLength(4);
  const t01 = loaded.transactions.find((t) => t.id === 't01')!;
  expect(t01.amount).toBe(-6.75);
  expect(t01.merchant).toBe('Blue Bottle');
  expect(t01.category).toBe('food');
  expect(t01.account).toBe('cc');
  expect(t01.pending).toBe(false);

  const t03 = loaded.transactions.find((t) => t.id === 't03')!;
  expect(t03.pending).toBe(true);

  const t05 = loaded.transactions.find((t) => t.id === 't05')!;
  expect(t05.category).toBeNull();
  expect(t05.amount).toBe(2900);

  expect(loaded.transactions.find((t) => t.id === 'f01')!.ledgerId).toBe('family');

  // Seeded goals project as one-shot income budgets.
  expect(loaded.budgets.some((b) => b.type === 'income')).toBe(true);
  // Counterparty verify state lives on the table (no app_state shim).
  const cp04 = loaded.counterparties.find((c) => c.id === 'cp-04')!;
  expect(cp04.verified).toBe(false);
  expect(loaded.scheduled[0].splits?.[0].pct).toBe(60);
  expect(loaded.scheduled.every((t) => t.ledgerId === 'personal')).toBe(true);
});

test('projected scheduled templates carry the ledger they belong to', async () => {
  const { exec } = await freshDb();
  await buildState(exec, sample);
  await exec(
    `INSERT INTO scheduled_templates
       (id,ledger_id,name,kind,amount,account_id,frequency,day_of_month,start_date,auto_post,is_active,created_at,updated_at)
     VALUES ('sch-family','family','DBS bill','expense',50,'f-dbs','monthly',1,'2026-01-01',0,1,datetime('now'),datetime('now'))`,
  );
  const loaded = await projectState(exec);
  const mine = loaded.scheduled.find((t) => t.id === 'rt-rent');
  const family = loaded.scheduled.find((t) => t.id === 'sch-family');
  expect(mine?.ledgerId).toBe('personal');
  expect(family?.ledgerId).toBe('family');
});

test('projected state carries accounts / categories / counterparties', async () => {
  const { exec } = await freshDb();
  await buildState(exec, sample);
  const loaded = await projectState(exec);
  expect(loaded.accounts.length).toBe(6);
  expect(loaded.accounts.find((a) => a.id === 'cc')?.name).toBe('Amex Gold');
  expect(typeof loaded.accounts[0].balance).toBe('number');
  expect(loaded.categories.length).toBe(19);
  expect(loaded.counterparties.length).toBeGreaterThan(0);
});

test('projected state carries attachments (empty by default; populated when present)', async () => {
  const { exec } = await freshDb();
  await buildState(exec, sample);

  // Fresh DB has no attachments yet.
  const empty = await projectState(exec);
  expect(empty.attachments).toEqual([]);

  // Add one against an existing seed transaction; it must show up in the
  // projection in the client-safe shape (no rel_path).
  // §2: entry_attachments replaces transaction_attachments; entry_id = old tx id.
  const seedTxId = sample.transactions[0].id;
  await exec(
    `INSERT INTO entry_attachments
       (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size,
        sha256, original_filename, created_at, updated_at)
     VALUES ('att-x', 'personal', ?, 'image', 'attachments/x/att-x.jpg',
             'image/jpeg', 1234, 'h', 'receipt.jpg', datetime('now'), datetime('now'))`,
    [seedTxId],
  );
  const loaded = await projectState(exec);
  expect(loaded.attachments).toHaveLength(1);
  expect(loaded.attachments[0].id).toBe('att-x');
  expect(loaded.attachments[0].transactionId).toBe(seedTxId);
  expect(loaded.attachments[0].kind).toBe('image');
  // The projection MUST NOT carry rel_path.
  expect((loaded.attachments[0] as unknown as { relPath?: string }).relPath).toBeUndefined();
});

test('account balance reflects the live transaction set (not just the seed)', async () => {
  const { exec } = await freshDb();
  const base: PersistState = {
    ...sample,
    transactions: [
      { id: 't01', merchant: 'Blue Bottle', category: 'food', amount: -6.75, account: 'cc', date: '2026-05-24', pending: false },
      { id: 'x99', merchant: 'Extra', category: 'food', amount: -100, account: 'cc', date: '2026-05-25', pending: false },
    ],
  };
  await buildState(exec, base);
  const cc = await exec('SELECT current_balance AS b FROM accounts WHERE id = ?', ['cc']);
  // Opening for cc = seedBalance(-842.18) - sum(seed cc deltas). Adding only
  // these two txns gives opening + (-6.75 -100), which must differ from -842.18.
  expect(Number(cc[0].b)).not.toBeCloseTo(-842.18, 2);
});

test('counterparty verify + alias edits write the table (no app_state shim)', async () => {
  const exec = await seededAndAudited();
  // cp-04 (Don Don Donki) is seeded unverified; flip it.
  await applyMutation(exec, 'verifyCounterparty', { id: 'cp-04' });
  let donki = (await listCounterparties(exec)).find((c) => c.id === 'cp-04')!;
  expect(donki.verified).toBe(true);
  await applyMutation(exec, 'unverifyCounterparty', { id: 'cp-04' });
  donki = (await listCounterparties(exec)).find((c) => c.id === 'cp-04')!;
  expect(donki.verified).toBe(false);
});

test('mobile bottom-bar tab ids round-trip through app_state', async () => {
  const exec = await seededAndAudited();

  // Unset → projects as empty (the client applies its own default).
  expect((await projectState(exec)).mobileTabIds).toEqual([]);

  // Set → persists and projects back in order; non-string entries are dropped.
  await applyMutation(exec, 'setMobileTabIds', { ids: ['insights', 'goals', 'budgets', 7] });
  expect((await projectState(exec)).mobileTabIds).toEqual(['insights', 'goals', 'budgets']);

  // Overwrite replaces the prior value (single app_state row).
  await applyMutation(exec, 'setMobileTabIds', { ids: ['activity'] });
  expect((await projectState(exec)).mobileTabIds).toEqual(['activity']);
});

test('projectState carries occurrenceDate to the client Tx, falling back to undefined when absent (no backfill)', async () => {
  const { exec } = await seededDb();
  // Posted late against an earlier occurrence — the read path must expose
  // the explicit link, not just the entry's own date.
  await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -40, merchant: 'Gym',
    date: '2026-07-21', sourceTemplateId: 's1', occurrenceDate: '2026-07-15',
  });
  // A plain manual entry (no schedule link) — occurrenceDate must stay
  // undefined, matching every pre-existing row (NULL in the DB).
  await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -40, merchant: 'Gym',
    date: '2026-07-21', sourceTemplateId: 's2',
  });
  const { transactions } = await projectState(exec);
  const linked = transactions.find((t) => t.sourceTemplateId === 's1')!;
  expect(linked.occurrenceDate).toBe('2026-07-15');
  const plain = transactions.find((t) => t.sourceTemplateId === 's2')!;
  expect(plain.occurrenceDate).toBeUndefined();
});

test('per-ledger display currency round-trips through app_state', async () => {
  const exec = await seededAndAudited();

  // Unset → projects as an empty map (the client falls back to each ledger's base).
  expect((await projectState(exec)).displayCurrencyByLedger).toEqual({});

  // Setting one ledger persists just that entry.
  await applyMutation(exec, 'setDisplayCurrency', { ledgerId: 'personal', currency: 'EUR' });
  expect((await projectState(exec)).displayCurrencyByLedger).toEqual({ personal: 'EUR' });

  // A second ledger merges in without clobbering the first.
  await applyMutation(exec, 'setDisplayCurrency', { ledgerId: 'family', currency: 'JPY' });
  expect((await projectState(exec)).displayCurrencyByLedger).toEqual({ personal: 'EUR', family: 'JPY' });

  // Re-setting an existing ledger overwrites only that entry.
  await applyMutation(exec, 'setDisplayCurrency', { ledgerId: 'personal', currency: 'GBP' });
  expect((await projectState(exec)).displayCurrencyByLedger).toEqual({ personal: 'GBP', family: 'JPY' });
});

test('per-template scheduled skips project from app_state, sanitized and sorted', async () => {
  const exec = await seededAndAudited();

  // Unset → empty map.
  expect((await projectState(exec)).scheduledSkips).toEqual({});

  await exec(
    "INSERT INTO app_state (key,value,created_at,updated_at) VALUES ('scheduledSkips', ?, 'x', 'x')",
    [JSON.stringify({ b: ['2026-02-01', '2026-01-01'], a: [5, '2026-03-01', null] })],
  );
  expect((await projectState(exec)).scheduledSkips).toEqual({
    a: ['2026-03-01'],
    b: ['2026-01-01', '2026-02-01'],
  });

  // A malformed blob must not break the page.
  await exec("UPDATE app_state SET value = 'not json' WHERE key = 'scheduledSkips'");
  expect((await projectState(exec)).scheduledSkips).toEqual({});
});
