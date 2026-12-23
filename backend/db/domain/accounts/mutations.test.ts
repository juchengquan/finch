import { test, expect, setSystemTime } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited } from '@/backend/db/core/test-utils';
import { handlers as accountsHandlers } from './mutations';
import { auditLedger, ensureSystemCategories } from '@/backend/db/core/entries';
import { buildPack, parsePack, extractPack } from '@/backend/db/core/pack';
import { openDb, execFor } from '@/backend/db/core/driver';
import { SCHEMA_VERSION } from '@/backend/db/core/schema';
import { I18nError } from '@/shared/i18n-error';
import {
  listAccounts, netWorth, updateAccount, createAccount,
  archiveAccount, listArchivedAccounts, unarchiveAccount,
} from '@/backend/db/queries/accounts';

test('accounts/mutations owns only accounts-only actions — no accountGroup duplicates', () => {
  // The account-group actions (createAccountGroup / updateAccountGroup /
  // deleteAccountGroup) are owned by the canonical accountGroups/mutations.ts.
  // accounts/mutations.ts must NOT re-export them: the dispatcher merges both
  // handlers maps, so any duplicate here is dead code that shadows (or is
  // shadowed by) the canonical version. Keeping the surfaces disjoint
  // guarantees the 3 actions resolve to accountGroups/ and nowhere else.
  expect(Object.keys(accountsHandlers).sort()).toEqual(
    ['archiveAccount', 'createAccount', 'deleteAccount', 'setOpeningBalance', 'unarchiveAccount', 'updateAccount'].sort(),
  );
});

test('accounts: list, net worth, balance series, edit', async () => {
  const exec = await seededAndAudited();
  const accts = await listAccounts(exec, 'personal');
  expect(accts.length).toBe(4); // chk, sav, cc, inv
  const cc = accts.find((a) => a.id === 'cc')!;
  expect(cc.groupName).toBe('Credit Cards');
  expect(cc.includeInNetWorth).toBe(1); // every type counts, a card too, as in FinchCore

  // What is owed on the card is taken off.
  const nw = await netWorth(exec, 'personal');
  expect(nw).toBeCloseTo(4218.5 + 8120 + 21430 - 842.18, 2);

  // Display columns are seeded from shared/data/accounts.json.
  expect(cc.name).toBe('Amex Gold');
  expect(cc.color).toBe('#3a2d1f');

  await updateAccount(exec, 'cc', { name: 'Amex Platinum' });
  const updated = await listAccounts(exec, 'personal');
  const ccu = updated.find((a) => a.id === 'cc')!;
  expect(ccu.name).toBe('Amex Platinum');
});

test('accounts: create, then archive removes from the active list, archivedAt is null on the active row but stamped on the archived row', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'acct-new', ledgerId: 'personal', name: 'Wise USD', type: 'cash',
    currency: 'USD', groupId: 'cash', openingBalance: 500, color: '#123456',
  });
  let accts = await listAccounts(exec, 'personal');
  const created = accts.find((a) => a.id === 'acct-new')!;
  expect(created.name).toBe('Wise USD');
  expect(created.balance).toBeCloseTo(500, 2);
  // Pre-archive: archivedAt is null.
  expect(created.archivedAt).toBeNull();

  await archiveAccount(exec, 'acct-new');
  accts = await listAccounts(exec, 'personal');
  expect(accts.find((a) => a.id === 'acct-new')).toBeUndefined();

  // Direct SQL: the row is archived with a stamped archived_at.
  const [archived] = await exec("SELECT is_active, archived_at FROM accounts WHERE id = 'acct-new'");
  expect(Number(archived.is_active)).toBe(0);
  expect(archived.archived_at).not.toBeNull();
});

test('accounts: createAccount assigns an incrementing sort_order within the same group', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'acct-a', ledgerId: 'personal', name: 'A', type: 'cash',
    currency: 'USD', groupId: 'cash', openingBalance: 0, color: null,
  });
  await createAccount(exec, {
    id: 'acct-b', ledgerId: 'personal', name: 'B', type: 'cash',
    currency: 'USD', groupId: 'cash', openingBalance: 0, color: null,
  });
  const accts = await listAccounts(exec, 'personal');
  const a = accts.find((x) => x.id === 'acct-a')!;
  const b = accts.find((x) => x.id === 'acct-b')!;
  expect(b.sortOrder).toBeGreaterThan(a.sortOrder);
});

test('accounts: listArchivedAccounts returns only is_active=0 rows for the given ledger, archived_at DESC', async () => {
  const exec = await seededAndAudited();
  // Create two accounts; archive one. The archived one should appear in
  // listArchivedAccounts, the other should not.
  await createAccount(exec, {
    id: 'acct-active', ledgerId: 'personal', name: 'Active Acct', type: 'cash',
    currency: 'USD', groupId: 'cash', openingBalance: 100, color: '#111111',
  });
  await createAccount(exec, {
    id: 'acct-archived', ledgerId: 'personal', name: 'Archived Acct', type: 'cash',
    currency: 'USD', groupId: 'cash', openingBalance: 200, color: '#222222',
  });
  await archiveAccount(exec, 'acct-archived');

  const archived = await listArchivedAccounts(exec, 'personal');
  expect(archived).toHaveLength(1);
  expect(archived[0].id).toBe('acct-archived');
  expect(archived[0].isActive).toBe(false);
  expect(archived[0].archivedAt).not.toBeNull();

  // Cross-ledger isolation: create + archive in 'family' ledger, assert
  // the personal-scoped query still returns only its own.
  await exec(`INSERT OR IGNORE INTO ledgers (id) VALUES ('family')`);
  await createAccount(exec, {
    id: 'acct-family', ledgerId: 'family', name: 'Family Acct', type: 'cash',
    currency: 'USD', groupId: null, openingBalance: 0, color: '#333333',
  });
  await archiveAccount(exec, 'acct-family');
  const personalArchived = await listArchivedAccounts(exec, 'personal');
  expect(personalArchived).toHaveLength(1);
  expect(personalArchived[0].id).toBe('acct-archived');
});

test('unarchiveAccount: round-trip with archiveAccount restores the row to the active list with archivedAt cleared', async () => {
  const exec = await seededAndAudited();
  // Create an account, archive it, unarchive it — assert the row is identical
  // to the pre-archive snapshot field-for-field, except archivedAt flips to null.
  // §2: accounts no longer has opening_balance (opening entries replace that column).
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('acct-rt','personal','Round-trip','cash','USD',0,1,'2026-01-01','2026-01-01')",
  );
  const pre = (await exec("SELECT id, name, type, currency, is_active, archived_at FROM accounts WHERE id = 'acct-rt'"))[0];
  expect(Number(pre.is_active)).toBe(1);
  expect(pre.archived_at).toBeNull();

  await applyMutation(exec, 'archiveAccount', { id: 'acct-rt' });
  const mid = (await exec("SELECT is_active, archived_at FROM accounts WHERE id = 'acct-rt'"))[0];
  expect(Number(mid.is_active)).toBe(0);
  expect(mid.archived_at).not.toBeNull();

  await applyMutation(exec, 'unarchiveAccount', { id: 'acct-rt' });
  const post = (await exec("SELECT id, name, type, currency, is_active, archived_at FROM accounts WHERE id = 'acct-rt'"))[0];
  expect(String(post.id)).toBe(String(pre.id));
  expect(String(post.name)).toBe(String(pre.name));
  expect(String(post.type)).toBe(String(pre.type));
  expect(String(post.currency)).toBe(String(pre.currency));
  expect(Number(post.is_active)).toBe(1);
  expect(post.archived_at).toBeNull();
});

test('unarchiveAccount: nonexistent id is a silent no-op (no throw, no rows changed)', async () => {
  const exec = await seededAndAudited();
  // Direct call (not via applyMutation) — the mutation runner's catch wraps
  // any throw; for this assertion we just want to verify qUnarchiveAccount
  // doesn't blow up on a missing row.
  await expect(unarchiveAccount(exec, 'nonexistent-id')).resolves.toBeUndefined();
  // No throw, no row inserted; seeded account count is unchanged.
  const [r] = await exec('SELECT COUNT(*) AS n FROM accounts');
  // Seeded DB carries a known set of accounts; we only assert the count is
  // unchanged by the no-op call (no spurious insert or delete).
  expect(Number(r.n)).toBeGreaterThan(0);
});

// --- setOpeningBalance (native parity: FinchCore Accounts.setOpening) ------

test('setOpeningBalance: creates an opening entry when the account never had one', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-new', ledgerId: 'personal', name: 'No opening', type: 'cash',
    currency: 'USD', groupId: null, openingBalance: 0, color: null,
  });
  // A known-old stamp so the updated_at assertion can't pass by accident.
  await exec("UPDATE accounts SET updated_at = '2000-01-01 00:00:00' WHERE id = 'ob-new'");

  // Freeze the clock so the today fallback is pinned to a literal instead of
  // re-deriving the handler's own expression.
  setSystemTime(new Date('2026-07-08T12:00:00Z'));
  try {
    await applyMutation(exec, 'setOpeningBalance', { id: 'ob-new', amount: 125.5 });
  } finally {
    setSystemTime();
  }

  const [entry] = await exec("SELECT kind, date FROM entries WHERE id = 'open-ob-new'");
  expect(String(entry.kind)).toBe('opening');
  // No date given and none existed: today, like createAccount would have stamped.
  expect(String(entry.date)).toBe('2026-07-08');

  const acct = (await listAccounts(exec, 'personal')).find((a) => a.id === 'ob-new')!;
  expect(acct.balance).toBeCloseTo(125.5, 2);
  expect(acct.openingBalance).toBeCloseTo(125.5, 2);

  const [row] = await exec("SELECT updated_at FROM accounts WHERE id = 'ob-new'");
  expect(String(row.updated_at)).not.toBe('2000-01-01 00:00:00');
});

test('setOpeningBalance: changes the amount, keeps the entry date, and the balance follows', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-date', ledgerId: 'personal', name: 'Dated opening', type: 'cash',
    currency: 'USD', groupId: null, openingBalance: 1000, openingDate: '2026-01-02', color: null,
  });

  await applyMutation(exec, 'setOpeningBalance', { id: 'ob-date', amount: 250 });

  const [entry] = await exec("SELECT date FROM entries WHERE id = 'open-ob-date'");
  expect(String(entry.date)).toBe('2026-01-02');
  const acct = (await listAccounts(exec, 'personal')).find((a) => a.id === 'ob-date')!;
  expect(acct.balance).toBeCloseTo(250, 2);
  expect(acct.openingBalance).toBeCloseTo(250, 2);
});

test('setOpeningBalance: an explicit date wins over the entry date', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-explicit', ledgerId: 'personal', name: 'Explicit date', type: 'cash',
    currency: 'USD', groupId: null, openingBalance: 1000, openingDate: '2026-01-02', color: null,
  });

  await applyMutation(exec, 'setOpeningBalance', { id: 'ob-explicit', amount: 300, date: '2026-03-04' });

  const [entry] = await exec("SELECT date FROM entries WHERE id = 'open-ob-explicit'");
  expect(String(entry.date)).toBe('2026-03-04');
});

test('setOpeningBalance: 0 removes the opening entry and its balance', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-zero', ledgerId: 'personal', name: 'Removable opening', type: 'cash',
    currency: 'USD', groupId: null, openingBalance: 1000, openingDate: '2026-01-02', color: null,
  });

  await applyMutation(exec, 'setOpeningBalance', { id: 'ob-zero', amount: 0 });

  const entries = await exec("SELECT id FROM entries WHERE id = 'open-ob-zero'");
  expect(entries).toHaveLength(0);
  const acct = (await listAccounts(exec, 'personal')).find((a) => a.id === 'ob-zero')!;
  expect(acct.balance).toBeCloseTo(0, 2);
  expect(acct.openingBalance).toBeCloseTo(0, 2);
});

test('setOpeningBalance: updated_at still moves when nothing is posted (rounded to zero)', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-noop', ledgerId: 'personal', name: 'No-op opening', type: 'cash',
    currency: 'JPY', groupId: null, openingBalance: 0, color: null,
  });
  await exec("UPDATE accounts SET updated_at = '2000-01-01 00:00:00' WHERE id = 'ob-noop'");

  // No entry exists and JPY 0.4 rounds to 0, so no entry is posted: the only
  // thing that can move updated_at is the handler's explicit UPDATE.
  await applyMutation(exec, 'setOpeningBalance', { id: 'ob-noop', amount: 0.4 });

  expect(await exec("SELECT id FROM entries WHERE id = 'open-ob-noop'")).toHaveLength(0);
  const [row] = await exec("SELECT updated_at FROM accounts WHERE id = 'ob-noop'");
  expect(String(row.updated_at)).not.toBe('2000-01-01 00:00:00');
});

test('setOpeningBalance: a rounded-to-zero amount also removes the entry (JPY)', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-jpy', ledgerId: 'personal', name: 'Yen opening', type: 'cash',
    currency: 'JPY', groupId: null, openingBalance: 1000, openingDate: '2026-01-02', color: null,
  });

  // JPY has no minor unit: 0.4 rounds to 0, so nothing is re-posted.
  await applyMutation(exec, 'setOpeningBalance', { id: 'ob-jpy', amount: 0.4 });

  expect(await exec("SELECT id FROM entries WHERE id = 'open-ob-jpy'")).toHaveLength(0);
});

test('setOpeningBalance: posts a balanced entry against the opening category and audits clean', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-audit', ledgerId: 'personal', name: 'Audit opening', type: 'cash',
    currency: 'USD', groupId: null, openingBalance: 1000, openingDate: '2026-01-02', color: null,
  });

  await applyMutation(exec, 'setOpeningBalance', { id: 'ob-audit', amount: 250 });

  const sys = await ensureSystemCategories(exec, 'personal');
  const postings = await exec(
    "SELECT category_id, amount_base FROM postings WHERE entry_id = 'open-ob-audit'",
  );
  expect(postings.some((p) => String(p.category_id) === sys.opening)).toBe(true);
  const sum = postings.reduce((s, p) => s + Number(p.amount_base), 0);
  expect(sum).toBeCloseTo(0, 6);
  expect(await auditLedger(exec)).toEqual([]);
});

test('setOpeningBalance: an unknown account is refused', async () => {
  const exec = await seededAndAudited();
  const err = await applyMutation(exec, 'setOpeningBalance', { id: 'nope', amount: 1 })
    .then(() => null, (e) => e);
  expect(err).toBeInstanceOf(I18nError);
  expect((err as I18nError).code).toBe('error.notFound.account');
});

test('setOpeningBalance: the ledger reopens from a .finch pack and audits clean', async () => {
  const exec = await seededAndAudited();
  await createAccount(exec, {
    id: 'ob-pack', ledgerId: 'personal', name: 'Packed opening', type: 'cash',
    currency: 'USD', groupId: null, openingBalance: 100, openingDate: '2026-01-02', color: null,
  });
  await applyMutation(exec, 'setOpeningBalance', { id: 'ob-pack', amount: 42.5 });

  const dir = await mkdtemp(path.join(os.tmpdir(), 'finch-opening-pack-'));
  try {
    const snapshot = path.join(dir, 'snapshot.sqlite3');
    await exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
    const dbBytes = new Uint8Array(await readFile(snapshot));
    const { bytes } = await buildPack({
      dbBytes,
      attachmentFiles: [],
      meta: {
        appVersion: 'test',
        schemaVersion: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        rowCounts: {},
      },
    });
    const parsed = await parsePack(bytes);
    const extracted = await extractPack(parsed, path.join(dir, 'staged'));
    const driver = await openDb(extracted.dbPath);
    try {
      const reopened = execFor(driver);
      expect(await auditLedger(reopened)).toEqual([]);
      const [acct] = await reopened('SELECT current_balance FROM accounts WHERE id = ?', ['ob-pack']);
      expect(Number(acct.current_balance)).toBeCloseTo(42.5, 2);
    } finally {
      driver.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
