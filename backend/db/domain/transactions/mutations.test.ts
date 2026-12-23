import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited, seededDb } from '@/backend/db/core/test-utils';
import type { Exec } from '@/backend/db/core/repo';
import { flushAttachmentCleanup } from '../_shared/attachment-cleanup';
import { convertToBase } from '@/backend/db/queries/rates';
import { recomputeAccount, listAccounts } from '@/backend/db/queries/accounts';
import { I18nError } from '@/shared/i18n-error';
import { auditLedger } from '@/backend/db/core/entries';
import {
  addTransaction, updateTransaction, confirmPendingWithMerchant,
} from '@/backend/db/queries/transactions';

const balanceOf = async (exec: Exec, id: string) =>
  Number((await exec('SELECT current_balance AS b FROM accounts WHERE id = ?', [id]))[0].b);

test('counterparty FK: addTransaction links exact name (case-insensitive), null on no match', async () => {
  const exec = await seededAndAudited();

  const matched = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -10,
    merchant: 'grab', // lowercase — exists as 'Grab' (cp-02)
    date: '2026-05-25',
  });
  // §2: counterparty_id, description on entries.
  const [m] = await exec('SELECT counterparty_id FROM entries WHERE id = ?', [matched]);
  expect(String(m.counterparty_id)).toBe('cp-02');

  const unmatched = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -10,
    merchant: 'Random Shop That Has No Catalog Entry',
    date: '2026-05-25',
  });
  const [u] = await exec('SELECT counterparty_id FROM entries WHERE id = ?', [unmatched]);
  expect(u.counterparty_id).toBeNull();
});

test('counterparty FK: renaming a counterparty makes projectState surface the canonical name', async () => {
  const exec = await seededAndAudited();
  const { projectState } = await import('@/backend/db/state');

  // Insert a row that links to Grab (cp-02).
  await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -8,
    merchant: 'Grab', date: '2026-05-25',
  });

  // Rename the catalog entry; projected merchant should follow the new name
  // even though `transactions.description` is unchanged.
  await applyMutation(exec, 'updateCounterparty', { id: 'cp-02', patch: { name: 'Grab Mobility' } });
  const projected = await projectState(exec);
  const tx = projected.transactions.find((t) => t.counterpartyId === 'cp-02')!;
  expect(tx).toBeTruthy();
  expect(tx.merchant).toBe('Grab Mobility');
});

test('counterparty FK: updateTransaction re-resolves when merchant text changes', async () => {
  const exec = await seededAndAudited();

  // Start with a row linked to Grab (cp-02).
  const txId = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -8,
    merchant: 'Grab', date: '2026-05-25',
  });
  let [row] = await exec('SELECT counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(String(row.counterparty_id)).toBe('cp-02');

  // Rename merchant to a non-catalog string; link should drop to NULL.
  await updateTransaction(exec, txId, { merchant: 'Some One-off Vendor' });
  [row] = await exec('SELECT counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(row.counterparty_id).toBeNull();

  // Rename to a known catalog name; link should re-establish.
  await updateTransaction(exec, txId, { merchant: 'Apple' }); // cp-05
  [row] = await exec('SELECT counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(String(row.counterparty_id)).toBe('cp-05');
});

test('counterparty FK: deleting a counterparty leaves linked transactions intact (SET NULL)', async () => {
  const exec = await seededAndAudited();

  const txId = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -8,
    merchant: 'Grab', date: '2026-05-25',
  });
  await applyMutation(exec, 'deleteCounterparty', { id: 'cp-02' });
  const [row] = await exec('SELECT counterparty_id, description FROM entries WHERE id = ?', [txId]);
  expect(row.counterparty_id).toBeNull();
  expect(String(row.description)).toBe('Grab');
});

test('addTransaction: exact-name match sets counterparty_id, projection rewrites merchant to canonical', async () => {
  const exec = await seededAndAudited();
  const { projectState } = await import('@/backend/db/state');
  // A raw "Grab" description links to cp-02 at insert time. The projection
  // then surfaces the canonical name on `merchant` (overriding the raw
  // description), and the FK is preserved.
  const entryId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -3,
    merchant: 'Grab',
    date: '2026-05-25',
  });
  const [row] = await exec('SELECT description, counterparty_id FROM entries WHERE id = ?', [entryId]);
  expect(String(row.description)).toBe('Grab');
  expect(String(row.counterparty_id)).toBe('cp-02');
  // §2: Tx.id = account posting id (≠ entry id); find by counterparty_id + merchant.
  const projected = await projectState(exec);
  const tx = projected.transactions.find((t) => t.counterpartyId === 'cp-02' && t.amount === -3)!;
  expect(tx).toBeTruthy();
  expect(tx.counterpartyId).toBe('cp-02');
  expect(tx.merchant).toBe('Grab'); // canonical name == the raw here
});

test('addTransaction: catalog rename rewrites all linked rows on the next projection', async () => {
  const exec = await seededAndAudited();
  const { updateCounterparty } = await import('@/backend/db/queries/counterparties');
  const { projectState } = await import('@/backend/db/state');
  // Insert a row, then rename the counterparty. The row's stored description
  // is untouched (the catalog is the source of truth, not transactions).
  // The projection overrides merchant with the new canonical name on read.
  await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -3,
    merchant: 'Grab',
    date: '2026-05-25',
  });
  await updateCounterparty(exec, 'cp-02', { name: 'Grab Holdings' });
  // §2: Tx.id = account posting id; find by counterparty_id.
  const projected = await projectState(exec);
  const tx = projected.transactions.find((t) => t.counterpartyId === 'cp-02' && t.amount === -3)!;
  expect(tx).toBeTruthy();
  expect(tx.merchant).toBe('Grab Holdings');
  expect(tx.counterpartyId).toBe('cp-02');
});

test('addTransaction: unknown name leaves counterparty_id null (no auto-create)', async () => {
  const exec = await seededAndAudited();
  // A brand-new name like "BLUE BOTTLE COFFEE" doesn't match the catalog, so
  // the row is inserted unlinked. The matcher/picker is responsible for
  // creating the counterparty and linking it later (via
  // confirmPendingWithMerchant or a future Add-Expense pre-link).
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -12.5,
    merchant: 'BLUE BOTTLE COFFEE',
    date: '2026-05-25',
  });
  const [row] = await exec('SELECT description, counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(String(row.description)).toBe('BLUE BOTTLE COFFEE');
  expect(row.counterparty_id).toBeNull();
});

test('addTransaction: explicit counterpartyId links the row to that counterparty', async () => {
  const exec = await seededAndAudited();
  // Pass a raw merchant string that wouldn't match by name. The explicit
  // counterpartyId forces the link, and the projection surfaces the canonical
  // name on `merchant` regardless of the raw description.
  const entryId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -8,
    merchant: 'APPLE.COM/BILL',
    date: '2026-05-25',
    counterpartyId: 'cp-05', // Apple (verified, seeded)
  });
  const [row] = await exec('SELECT description, counterparty_id FROM entries WHERE id = ?', [entryId]);
  expect(String(row.description)).toBe('APPLE.COM/BILL');
  expect(String(row.counterparty_id)).toBe('cp-05');
  // Projection surfaces the canonical name on the merchant field.
  // §2: Tx.id = account posting id (≠ entry id); find by counterparty_id.
  const { projectState } = await import('@/backend/db/state');
  const projected = await projectState(exec);
  const tx = projected.transactions.find((t) => t.counterpartyId === 'cp-05' && t.amount === -8)!;
  expect(tx).toBeTruthy();
  expect(tx.merchant).toBe('Apple');
  expect(tx.counterpartyId).toBe('cp-05');
});

test('addTransaction: an explicit counterpartyId links regardless of ledger (global merchants)', async () => {
  const exec = await seededAndAudited();
  // Merchants are global (no ledger_id) — any counterparty id links to a
  // transaction in any ledger.
  const cpId = 'cp-global-merchant';
  await exec(
    "INSERT INTO counterparties (id, name, is_verified, created_at, updated_at) VALUES (?, ?, 1, datetime('now'), datetime('now'))",
    [cpId, 'Global Merchant'],
  );
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -5,
    merchant: 'Raw Merchant String',
    date: '2026-05-25',
    counterpartyId: cpId,
  });
  const [row] = await exec('SELECT description, counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(String(row.counterparty_id)).toBe(cpId);
  expect(String(row.description)).toBe('Raw Merchant String');
});

test('addTransaction: no counterpartyId + exact name match → auto-resolve', async () => {
  const exec = await seededAndAudited();
  // "Grab" (capitalised) still auto-resolves to cp-02 the legacy way when
  // counterpartyId is omitted.
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -3,
    merchant: 'Grab',
    date: '2026-05-25',
  });
  const [row] = await exec('SELECT description, counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(String(row.description)).toBe('Grab');
  expect(String(row.counterparty_id)).toBe('cp-02');
});

test('confirmPendingWithMerchant: links + rewrites description in one round-trip', async () => {
  const exec = await seededAndAudited();
  // Insert a pending row with a raw, munged merchant name.
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -8,
    merchant: 'NETFLIX.COM*SUB',
    date: '2026-05-25',
    status: 'pending',
  });
  // Confirm + link to Apple (cp-05). The matcher would never suggest Apple
  // for "NETFLIX.COM*SUB" but the test exercises the wiring directly.
  await confirmPendingWithMerchant(exec, txId, { counterpartyId: 'cp-05' });
  const [row] = await exec(
    'SELECT status, description, counterparty_id, confirmed_at FROM entries WHERE id = ?',
    [txId],
  );
  expect(String(row.status)).toBe('confirmed');
  expect(String(row.description)).toBe('Apple'); // canonical name, not raw
  expect(String(row.counterparty_id)).toBe('cp-05');
  expect(row.confirmed_at).not.toBeNull();
});

test('confirmPendingWithMerchant: newCounterpartyName creates unverified + links', async () => {
  const exec = await seededAndAudited();
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -4.5,
    merchant: 'BLUE BOTTLE COFFEE',
    date: '2026-05-25',
    status: 'pending',
  });
  await confirmPendingWithMerchant(exec, txId, { newCounterpartyName: 'Blue Bottle Coffee' });
  const [row] = await exec('SELECT status, description, counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(String(row.status)).toBe('confirmed');
  expect(String(row.description)).toBe('Blue Bottle Coffee');
  const cpId = String(row.counterparty_id);
  expect(cpId).toMatch(/^cp-/);
  const [cp] = await exec('SELECT name, is_verified FROM counterparties WHERE id = ?', [cpId]);
  expect(String(cp.name)).toBe('Blue Bottle Coffee');
  expect(Number(cp.is_verified)).toBe(0);
});

test('confirmPendingWithMerchant: with no resolution leaves the row confirmed but unlinked', async () => {
  const exec = await seededAndAudited();
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -2,
    merchant: 'ONE OFF MERCHANT',
    date: '2026-05-25',
    status: 'pending',
  });
  await confirmPendingWithMerchant(exec, txId, {});
  const [row] = await exec('SELECT status, description, counterparty_id FROM entries WHERE id = ?', [txId]);
  expect(String(row.status)).toBe('confirmed');
  expect(String(row.description)).toBe('ONE OFF MERCHANT');
  expect(row.counterparty_id).toBeNull();
});

test('updateTransaction: account change moves the row and recomputes both source + destination balances', async () => {
  const exec = await seededAndAudited();
  // Establish a known starting balance.
  await recomputeAccount(exec, 'chk');
  await recomputeAccount(exec, 'sav');
  const startChk = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'chk')!.balance);
  const startSav = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'sav')!.balance);
  // Insert a confirmed $50 expense on chk.
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -50,
    merchant: 'Moving target',
    date: '2026-05-25',
  });
  await recomputeAccount(exec, 'chk');
  const afterAddChk = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'chk')!.balance);
  expect(afterAddChk).toBeCloseTo(startChk - 50, 2);
  // Move it to sav via the dispatcher. Both the source and the destination
  // account should be recomputed; chk's balance rises back to startChk and
  // sav's drops by 50.
  await applyMutation(exec, 'updateTransaction', { id: txId, patch: { account: 'sav' } });
  const finalChk = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'chk')!.balance);
  const finalSav = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'sav')!.balance);
  expect(finalChk).toBeCloseTo(startChk, 2);
  expect(finalSav).toBeCloseTo(startSav - 50, 2);
  // §2: account_id on the posting.
  const [row] = await exec('SELECT p.account_id FROM postings p WHERE p.entry_id = ? AND p.account_id IS NOT NULL LIMIT 1', [txId]);
  expect(String(row.account_id)).toBe('sav');
});

test('updateTransaction: same-account edit returns null oldAccountId', async () => {
  const exec = await seededAndAudited();
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -10,
    merchant: 'Note change',
    date: '2026-05-25',
  });
  // Patch only the note — the row stays in chk, so oldAccountId is null and
  // the dispatcher's "recompute source account" branch is a no-op.
  const result = await updateTransaction(exec, txId, { note: 'updated' });
  expect(result.oldAccountId).toBeNull();
  // §2: account_id on postings, notes on entries.
  const [prow] = await exec('SELECT p.account_id FROM postings p WHERE p.entry_id = ? AND p.account_id IS NOT NULL LIMIT 1', [txId]);
  const [erow] = await exec('SELECT notes FROM entries WHERE id = ?', [txId]);
  expect(String(prow.account_id)).toBe('chk');
  expect(String(erow.notes)).toBe('updated');
});

test('updateTransaction: currency change re-derives amount_base + locks a new rate', async () => {
  const exec = await seededAndAudited();
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -100,
    merchant: 'Currency switch',
    date: '2026-05-25',
  });
  // Same-magnitude form, new currency label. amount_base should be re-derived
  // against the new currency at the same date; the rate is locked.
  // §2: updateTransaction with currency='SGD' on a USD account means the input
  // is in SGD; the posting stores currency='USD' (account currency) and the
  // amount_base is recomputed treating the input as SGD.
  await updateTransaction(exec, txId, { currency: 'SGD' });
  // §5.2: currency='SGD' on a USD account → foreign-currency input path.
  // Posting stores: currency=USD (account), amount=SGD→USD conversion,
  // amount_base=USD (ledger base=USD so same), orig_amount=-100, orig_currency='SGD'.
  const [row] = await exec('SELECT p.amount, p.currency, p.amount_base, p.exchange_rate, p.orig_amount, p.orig_currency FROM postings p WHERE p.entry_id = ? AND p.account_id IS NOT NULL LIMIT 1', [txId]);
  // currency stays USD (account currency), amount is the converted USD figure.
  expect(String(row.currency)).toBe('USD');
  const convToUsd = await convertToBase(exec, -100, 'SGD', 'USD', '2026-05-25');
  expect(Number(row.amount)).toBeCloseTo(convToUsd.amountBase, 2);
  // amount_base = converted to USD (=ledger base); same figure since acct ccy == ledger base.
  expect(Number(row.amount_base)).toBeCloseTo(convToUsd.amountBase, 2);
  // §5.2: orig_amount + orig_currency carry the typed foreign input.
  expect(Number(row.orig_amount)).toBe(-100);
  expect(String(row.orig_currency)).toBe('SGD');
});

test('updateTransaction: status flip sets/clears confirmed_at and moves the balance', async () => {
  const exec = await seededAndAudited();
  // Insert a $25 pending expense on chk. Pending rows are excluded from the
  // balance sum, so chk's balance is unchanged after add.
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -25,
    merchant: 'Pending expense',
    date: '2026-05-25',
    status: 'pending',
  });
  await recomputeAccount(exec, 'chk');
  const pendingBal = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'chk')!.balance);
  // Confirm via the dispatcher. confirmed_at gets stamped; the dispatch
  // recomputes the account, so the balance drops by 25.
  await applyMutation(exec, 'updateTransaction', { id: txId, patch: { status: 'confirmed' } });
  const confirmedBal = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'chk')!.balance);
  expect(confirmedBal).toBeCloseTo(pendingBal - 25, 2);
  const [confirmed] = await exec('SELECT status, confirmed_at FROM entries WHERE id = ?', [txId]);
  expect(String(confirmed.status)).toBe('confirmed');
  expect(confirmed.confirmed_at).not.toBeNull();
  // Demote back to pending. confirmed_at clears; the recompute drops the row
  // from the balance sum, so chk's balance rises back to pendingBal.
  await applyMutation(exec, 'updateTransaction', { id: txId, patch: { status: 'pending' } });
  const demotedBal = Number((await listAccounts(exec, 'personal')).find((a) => a.id === 'chk')!.balance);
  expect(demotedBal).toBeCloseTo(pendingBal, 2);
  const [demoted] = await exec('SELECT status, confirmed_at FROM entries WHERE id = ?', [txId]);
  expect(String(demoted.status)).toBe('pending');
  expect(demoted.confirmed_at).toBeNull();
});

test('updateTransaction: cross-ledger account change is rejected', async () => {
  const exec = await seededAndAudited();
  const txId = await addTransaction(exec, {
    ledgerId: 'personal',
    accountId: 'chk',
    amount: -5,
    merchant: 'Cross-ledger attempt',
    date: '2026-05-25',
  });
  // f-dbs is a family-ledger account (the seed has it under ledger='family').
  // The patch must not silently migrate the row across ledgers — it should
  // throw so the UI surfaces a clear error.
  await expect(updateTransaction(exec, txId, { account: 'f-dbs' })).rejects.toThrow(/different ledger/i);
  // The row's account is unchanged. §2: account_id on postings.
  const [row] = await exec('SELECT p.account_id FROM postings p WHERE p.entry_id = ? AND p.account_id IS NOT NULL LIMIT 1', [txId]);
  expect(String(row.account_id)).toBe('chk');
});

test('addTransaction on a foreign-currency account: native balance, ledger-base amount_base', async () => {
  const exec = await seededAndAudited();
  // A JPY account inside the personal (USD) ledger — account currency ≠ ledger base.
  // §2: accounts no longer has opening_balance (opening entries replace that column).
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,'2026-05-26','2026-05-26')",
  );
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'jpyw', amount: -10000, currency: 'JPY',
    merchant: 'Konbini', date: '2026-05-13', status: 'confirmed',
  });
  // The balance moves in the ACCOUNT's currency (¥), un-converted.
  expect(await balanceOf(exec, 'jpyw')).toBeCloseTo(-10000, 2);
  // §2: account posting carries orig_amount/orig_currency for native JPY; amount is account-native (JPY).
  const [row] = await exec("SELECT p.amount, p.amount_base, p.currency FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id='jpyw' AND e.kind != 'opening'");
  expect(Number(row.amount)).toBeCloseTo(-10000, 2); // native (¥) — account currency is JPY
  expect(String(row.currency)).toBe('JPY');
  // amount_base is the LEDGER base (USD) figure for cross-account reporting.
  const expected = await convertToBase(exec, -10000, 'JPY', 'USD', '2026-05-13');
  expect(Number(row.amount_base)).toBeCloseTo(expected.amountBase, 2);
  // ¥ → $ shrinks the magnitude ~150×, so base ≠ native (proves they're distinct).
  expect(Math.abs(Number(row.amount_base))).toBeLessThan(Math.abs(Number(row.amount)));
});

test('recompute keeps a foreign-currency account balance in its own currency', async () => {
  const exec = await seededAndAudited();
  // §2: accounts no longer has opening_balance column.
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,'2026-05-26','2026-05-26')",
  );
  const add = (amount: number, date: string) =>
    applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', accountId: 'jpyw', amount, currency: 'JPY', merchant: 'Konbini', date, status: 'confirmed',
    });
  await add(-10000, '2026-05-13');
  await add(-5000, '2026-05-14');
  expect(await balanceOf(exec, 'jpyw')).toBeCloseTo(-15000, 2); // ¥, summed natively
  // Cancelling routes through recomputeAccount — it must reverse in ¥, not USD.
  // §2: entry id is on entries; use entry_id from postings (kind != opening).
  const [{ id }] = await exec("SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id='jpyw' AND p.amount=-5000 AND e.kind != 'opening'");
  await applyMutation(exec, 'deleteTransaction', { id: String(id) });
  expect(await balanceOf(exec, 'jpyw')).toBeCloseTo(-10000, 2);
});

test('editing a foreign-currency transaction amount reconverts amount_base to ledger base', async () => {
  const exec = await seededAndAudited();
  // §2: accounts no longer has opening_balance column.
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,'2026-05-26','2026-05-26')",
  );
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'jpyw', amount: -10000, currency: 'JPY', merchant: 'Konbini', date: '2026-05-13', status: 'confirmed',
  });
  // §2: get the entry id from entries (non-opening).
  const [{ id }] = await exec("SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id='jpyw' AND e.kind != 'opening'");
  await applyMutation(exec, 'updateTransaction', { id: String(id), patch: { amount: -20000 } });
  // The balance reflects the new ¥ amount (native), summed in the account currency.
  expect(await balanceOf(exec, 'jpyw')).toBeCloseTo(-20000, 2);
  // §2: account posting carries amount/amount_base.
  const [row] = await exec('SELECT p.amount, p.amount_base FROM postings p WHERE p.entry_id = ? AND p.account_id IS NOT NULL', [String(id)]);
  expect(Number(row.amount)).toBeCloseTo(-20000, 2); // native (¥)
  // amount_base is re-derived in USD (ledger base), not left as the native ¥ figure.
  const expected = await convertToBase(exec, -20000, 'JPY', 'USD', '2026-05-13');
  expect(Number(row.amount_base)).toBeCloseTo(expected.amountBase, 2);
  expect(Math.abs(Number(row.amount_base))).toBeLessThan(Math.abs(Number(row.amount)));
});

test('editing only the date re-locks exchange_rate + amount_base to the new date', async () => {
  const exec = await seededAndAudited();
  // §2: accounts no longer has opening_balance column.
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,'2026-05-26','2026-05-26')",
  );
  // Two distinct JPY rates so moving the date measurably changes the lock.
  await applyMutation(exec, 'setExchangeRate', { date: '2026-05-20', currency: 'JPY', rate: 0.0070, source: 'manual' });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'jpyw', amount: -10000, currency: 'JPY', merchant: 'Konbini', date: '2026-05-13', status: 'confirmed',
  });
  // §2: get entry id from entries (non-opening).
  const [{ id }] = await exec("SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id='jpyw' AND e.kind != 'opening'");
  await applyMutation(exec, 'updateTransaction', { id: String(id), patch: { date: '2026-05-20' } });
  // §2: date on entry; amount/amount_base/exchange_rate on account posting.
  const [e] = await exec('SELECT date FROM entries WHERE id = ?', [String(id)]);
  const [row] = await exec('SELECT amount, amount_base, exchange_rate FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [String(id)]);
  expect(String(e.date)).toBe('2026-05-20');
  expect(Number(row.amount)).toBeCloseTo(-10000, 2); // native amount untouched
  // The lock follows the row's own date: rate + base re-derived at 2026-05-20.
  // exchange_rate is JPY-account-ccy → JPY (same), base is JPY→USD.
  const expected = await convertToBase(exec, -10000, 'JPY', 'USD', '2026-05-20');
  // Note: for JPY account (currency=JPY), amount = orig_amount and
  // exchange_rate = JPY-to-USD rate directly (no acctCcy intermediate).
  const effectiveRate = Math.abs(Number(row.amount_base)) / Math.abs(Number(row.amount));
  expect(effectiveRate).toBeCloseTo(0.007, 6);
  expect(Number(row.amount_base)).toBeCloseTo(expected.amountBase, 2);
});

test('editing a transaction amount recomputes the account balance', async () => {
  const exec = await seededAndAudited();
  const before = await balanceOf(exec, 'cc'); // -842.18
  await applyMutation(exec, 'updateTransaction', { id: 't01', patch: { amount: -100 } });
  // t01 was -6.75 → -100, so cc drops by the 93.25 difference.
  expect(await balanceOf(exec, 'cc')).toBeCloseTo(before - (100 - 6.75), 2);
});

test('cancelling a transaction reverses its effect on the balance', async () => {
  const exec = await seededAndAudited();
  const before = await balanceOf(exec, 'cc');
  await applyMutation(exec, 'deleteTransaction', { id: 't01' }); // -6.75 expense removed
  expect(await balanceOf(exec, 'cc')).toBeCloseTo(before + 6.75, 2);
});

test('setTransactionSplits validates sum + min-2-rows; categorySpend uses splits', async () => {
  const exec = await seededAndAudited();
  // §2: Pick a confirmed expense from entries. amount/amount_base on the account posting,
  // category on the category posting.
  const [parent] = await exec(
    `SELECT e.id, p.amount, p.amount_base, cp.category_id
     FROM entries e
     JOIN postings p ON p.entry_id = e.id AND p.account_id IS NOT NULL
     LEFT JOIN postings cp ON cp.entry_id = e.id AND cp.account_id IS NULL AND cp.category_id IS NOT NULL
     WHERE e.ledger_id = 'personal' AND e.kind = 'expense' AND e.status = 'confirmed'
     LIMIT 1`,
  );
  expect(parent).toBeDefined();
  const txId = String(parent.id);
  const amt = Number(parent.amount);
  const half = Math.round((amt / 2) * 100) / 100;
  const rest = Math.round((amt - half) * 100) / 100;
  const originalCat = String(parent.category_id);

  // < 2 rows is rejected.
  await expect(
    applyMutation(exec, 'setTransactionSplits', { id: txId, splits: [{ categoryId: 'food', amount: amt }] }),
  ).rejects.toThrow(/two/i);

  // Sum mismatch is rejected.
  await expect(
    applyMutation(exec, 'setTransactionSplits', {
      id: txId,
      splits: [{ categoryId: 'food', amount: amt / 2 }, { categoryId: 'trans', amount: amt / 3 }],
    }),
  ).rejects.toThrow(/sum/i);

  // Two valid rows succeed; categorySpend reflects splits, not the parent.
  const { categorySpend } = await import('@/backend/db/queries/categories');
  await applyMutation(exec, 'setTransactionSplits', {
    id: txId,
    splits: [
      { categoryId: 'food', amount: half },
      { categoryId: 'trans', amount: rest },
    ],
  });
  const after = await categorySpend(exec, 'personal');
  // The parent's original category should no longer carry this tx's amount.
  // Both splits' targets get a non-zero contribution.
  // §2: categorySpend returns the signed amount_base sum (negative for expenses).
  expect(after.food).not.toBe(0);
  expect(after.trans).toBeDefined();
  // §2: splits are category postings (account_id IS NULL) on the entry.
  // Exclude fx-system residue legs (appendResidue may add one to absorb rounding).
  // Sanity: per-row stored amount_base is derived from the parent's locked rate.
  const splitRows = await exec(
    `SELECT p.category_id, p.amount, p.amount_base FROM postings p
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.entry_id = ? AND p.account_id IS NULL
       AND (c.system IS NULL OR c.system != 'fx')
     ORDER BY p.sort_order`,
    [txId],
  );
  expect(splitRows.length).toBeGreaterThanOrEqual(2);
  // Category postings balance the account leg (opposite sign).
  // Sum of all postings (account + category) should be ≈ 0.
  const allRows = await exec(
    'SELECT amount_base FROM postings WHERE entry_id = ?',
    [txId],
  );
  const totalBalance = allRows.reduce((s, r) => s + Number(r.amount_base), 0);
  expect(totalBalance).toBeCloseTo(0, 2);

  // Clearing splits restores the parent's category.
  await applyMutation(exec, 'setTransactionSplits', { id: txId, splits: [] });
  // After clearing, the original category should have a non-zero spend value
  // (categorySpend returns signed amounts — negative for expenses).
  const restored = await categorySpend(exec, 'personal');
  expect(restored[originalCat]).toBeDefined();
});

// Splitting the CATEGORY of a purchase paid from several ACCOUNTS would rebuild
// the entry from a single account leg (LIMIT 1) and silently drop the rest.
// NOTE: postEntry's validateShape on the web still pins expense/income/refund
// entries to exactly one account leg (unlike the iOS port, which Task 1 of the
// multi-account-transactions plan relaxed) — so there is no web write path that
// produces this shape today. The fixture below is seeded directly at the SQL
// layer (bypassing postEntry) to exercise the setTransactionSplits guard in
// isolation; hence seededDb (no end-of-test auditLedger hook), matching the
// documented escape hatch for intentionally half-valid fixtures.
//
// The split total (40 + 20 = 60) deliberately matches the FIRST account leg's
// amount (p-multi-1, -60), not the sum of both legs (-100). A split totalling
// -100 (e.g. 60 + 40) already trips the pre-existing splitTotal-vs-single-leg
// sum check before the new guard is ever reached, so it "throws" regardless of
// whether the guard exists — that is not evidence the guard works. A split
// totalling 60 sails past that old check (60 == 60) and would reach the
// rebuild — silently dropping the second account leg — unless the
// multi-account guard stops it first.
test('setTransactionSplits on a multi-account entry is refused and keeps both legs', async () => {
  const { exec } = await seededDb();
  const [chk] = await exec("SELECT currency FROM accounts WHERE id = 'chk'");
  const [sav] = await exec("SELECT currency FROM accounts WHERE id = 'sav'");
  const entryId = 'e-multi-acct-test';
  await exec(
    `INSERT INTO entries (id,ledger_id,date,description,kind,status,confirmed_at,sealed,created_at,updated_at)
     VALUES (?,'personal','2026-06-01','Market','expense','confirmed',datetime('now'),0,datetime('now'),datetime('now'))`,
    [entryId],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,?,NULL,-60,?,-60,1,0)`,
    ['p-multi-1', entryId, 'chk', String(chk.currency)],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,?,NULL,-40,?,-40,1,1)`,
    ['p-multi-2', entryId, 'sav', String(sav.currency)],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,NULL,'food',100,'USD',100,1,2)`,
    ['p-multi-cat', entryId],
  );
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]); // fires tr_entry_seal — confirms the fixture balances

  await expect(
    applyMutation(exec, 'setTransactionSplits', {
      id: entryId,
      splits: [
        { categoryId: 'food', amount: 40 },
        { categoryId: 'trans', amount: 20 },
      ],
    }),
  ).rejects.toMatchObject({ code: 'error.split.multiAccount' });

  const acctLegs = await exec(
    'SELECT amount_base FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [entryId],
  );
  expect(acctLegs.length).toBe(2);
  const total = acctLegs.reduce((s, r) => s + Number(r.amount_base), 0);
  expect(total).toBeCloseTo(-100, 2);
});

// bulkRecategorize has the same LIMIT-1-rebuild hazard: a split-tender entry has
// exactly one category leg, so the pre-existing `catLegs.length >= 2` skip never
// fires, and the rebuild would silently drop every account leg but the one
// LIMIT 1 fetches. Unlike setTransactionSplits (a single caller that can be told
// no), this is a bulk loop over many ids — it must skip the unsafe entry and
// keep going, not throw. Same seeding rationale as the test above (no web write
// path produces this shape today; seeded directly at the SQL layer).
test('bulkRecategorize on a multi-account entry is skipped and keeps both legs', async () => {
  const { exec } = await seededDb();
  const [chk] = await exec("SELECT currency FROM accounts WHERE id = 'chk'");
  const [sav] = await exec("SELECT currency FROM accounts WHERE id = 'sav'");
  const entryId = 'e-multi-acct-bulk-test';
  await exec(
    `INSERT INTO entries (id,ledger_id,date,description,kind,status,confirmed_at,sealed,created_at,updated_at)
     VALUES (?,'personal','2026-06-01','Market','expense','confirmed',datetime('now'),0,datetime('now'),datetime('now'))`,
    [entryId],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,?,NULL,-60,?,-60,1,0)`,
    ['p-multi-bulk-1', entryId, 'chk', String(chk.currency)],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,?,NULL,-40,?,-40,1,1)`,
    ['p-multi-bulk-2', entryId, 'sav', String(sav.currency)],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,NULL,'food',100,'USD',100,1,2)`,
    ['p-multi-bulk-cat', entryId],
  );
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]); // fires tr_entry_seal — confirms the fixture balances

  await applyMutation(exec, 'bulkRecategorize', { ids: [entryId], categoryId: 'misc' });

  const acctLegs = await exec(
    'SELECT amount_base FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [entryId],
  );
  expect(acctLegs.length).toBe(2);
  const total = acctLegs.reduce((s, r) => s + Number(r.amount_base), 0);
  expect(total).toBeCloseTo(-100, 2);
  const [catRow] = await exec(
    'SELECT category_id AS c FROM postings WHERE entry_id = ? AND category_id IS NOT NULL',
    [entryId],
  );
  expect(String(catRow.c)).toBe('food'); // untouched — the whole recategorize was skipped
});

test('bulkRecategorize moves N rows in one statement; categorySpend shifts accordingly', async () => {
  const exec = await seededAndAudited();
  const { categorySpend } = await import('@/backend/db/queries/categories');
  // §2: Pick three confirmed expenses by their entry id; category is on the category posting.
  const ids = (
    await exec(
      "SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id AND p.account_id IS NULL AND p.category_id = 'food' WHERE e.ledger_id = 'personal' AND e.kind = 'expense' AND e.status = 'confirmed' ORDER BY e.date DESC LIMIT 3",
    )
  ).map((r) => String(r.id));
  expect(ids.length).toBe(3);
  // Sum the account posting amount_base for those entries.
  const movedSum = (
    await exec(
      `SELECT SUM(p.amount_base) AS s FROM postings p WHERE p.entry_id IN (${ids.map(() => '?').join(',')}) AND p.account_id IS NOT NULL`,
      ids,
    )
  )[0];
  const moved = Math.abs(Number(movedSum.s));
  const before = await categorySpend(exec, 'personal');

  await applyMutation(exec, 'bulkRecategorize', { ids, categoryId: 'misc' });
  const after = await categorySpend(exec, 'personal');

  // Each moved row now has category 'misc'; no category posting keeps the old food link.
  const stillFood = await exec(
    `SELECT COUNT(*) AS c FROM postings WHERE entry_id IN (${ids.map(() => '?').join(',')}) AND category_id = 'food'`,
    ids,
  );
  expect(Number(stillFood[0].c)).toBe(0);
  expect((after['food'] ?? 0)).toBeCloseTo((before['food'] ?? 0) - moved, 2);
  expect((after['misc'] ?? 0)).toBeCloseTo((before['misc'] ?? 0) + moved, 2);
});

test('bulkRecategorize: empty ids is a no-op; null categoryId clears the link', async () => {
  const exec = await seededAndAudited();
  // §2: category is on category postings (account_id IS NULL).
  const beforeCount = Number(
    (await exec("SELECT COUNT(*) AS c FROM postings WHERE category_id = 'food'"))[0].c,
  );
  await applyMutation(exec, 'bulkRecategorize', { ids: [], categoryId: 'misc' });
  expect(
    Number((await exec("SELECT COUNT(*) AS c FROM postings WHERE category_id = 'food'"))[0].c),
  ).toBe(beforeCount);

  // Null: clear the category on a single entry's category posting.
  const [row] = await exec(
    "SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id AND p.category_id = 'food' AND p.account_id IS NULL WHERE e.ledger_id = 'personal' LIMIT 1",
  );
  const id = String(row.id);
  await applyMutation(exec, 'bulkRecategorize', { ids: [id], categoryId: null });
  const [after] = await exec('SELECT category_id AS c FROM postings WHERE entry_id = ? AND account_id IS NULL', [id]);
  expect(after.c).toBeNull();
});

test('setCleared toggles cleared_at and is independent of status', async () => {
  const exec = await seededAndAudited();
  // §2: cleared_at is per-leg on postings (not on entries). status is on entries.
  // Resolve entry id; then check the account posting's cleared_at.
  const [row] = await exec(
    "SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind NOT IN ('opening','transfer') LIMIT 1",
  );
  const id = String(row.id);
  const clearedAt = async () =>
    (await exec('SELECT p.cleared_at FROM postings p WHERE p.entry_id = ? AND p.account_id IS NOT NULL LIMIT 1', [id]))[0].cleared_at;
  expect(await clearedAt()).toBeNull();

  await applyMutation(exec, 'setCleared', { id, cleared: true });
  expect(await clearedAt()).not.toBeNull();

  await applyMutation(exec, 'setCleared', { id, cleared: false });
  expect(await clearedAt()).toBeNull();

  // Confirming a transaction does not clear it, and vice versa — independence
  // matters: the two flags answer different questions.
  await applyMutation(exec, 'setCleared', { id, cleared: true });
  const status = (await exec('SELECT status FROM entries WHERE id = ?', [id]))[0].status;
  expect(status).toBe('confirmed'); // unaffected by setCleared
});

test('setReviewed toggles reviewed_at; markAllReviewed clears the ledger queue', async () => {
  const exec = await seededAndAudited();
  // §2: reviewed_at on entries; look up entry id via account posting.
  const [row] = await exec(
    "SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.status = 'confirmed' AND e.kind NOT IN ('opening','transfer') LIMIT 1",
  );
  const id = String(row.id);
  // Seed rows start unreviewed.
  expect((await exec('SELECT reviewed_at FROM entries WHERE id = ?', [id]))[0].reviewed_at).toBeNull();

  await applyMutation(exec, 'setReviewed', { id, reviewed: true });
  expect((await exec('SELECT reviewed_at FROM entries WHERE id = ?', [id]))[0].reviewed_at).not.toBeNull();

  await applyMutation(exec, 'setReviewed', { id, reviewed: false });
  expect((await exec('SELECT reviewed_at FROM entries WHERE id = ?', [id]))[0].reviewed_at).toBeNull();

  // markAllReviewed clears every unreviewed confirmed personal row.
  const before = Number(
    (await exec("SELECT COUNT(*) AS n FROM entries WHERE ledger_id = 'personal' AND status = 'confirmed' AND reviewed_at IS NULL AND kind NOT IN ('opening')") )[0].n,
  );
  expect(before).toBeGreaterThan(0);
  await applyMutation(exec, 'markAllReviewed', { ledgerId: 'personal' });
  const after = Number(
    (await exec("SELECT COUNT(*) AS n FROM entries WHERE ledger_id = 'personal' AND status = 'confirmed' AND reviewed_at IS NULL AND kind NOT IN ('opening')"))[0].n,
  );
  expect(after).toBe(0);
  // The family ledger is untouched (scope respected).
  const family = Number(
    (await exec("SELECT COUNT(*) AS n FROM entries WHERE ledger_id = 'family' AND reviewed_at IS NOT NULL"))[0].n,
  );
  expect(family).toBe(0);
});

test('markAllReviewed with entryIds marks those entries and no others', async () => {
  const exec = await seededAndAudited();
  const add = (merchant: string, over: object = {}) => addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -10, merchant, date: '2026-05-25', status: 'confirmed', ...over,
  });
  await add('Shown');
  await add('Hidden');
  await add('Waiting', { status: 'pending' });
  await add('Theirs', { ledgerId: 'family', accountId: 'f-dbs' });
  const idOf = async (merchant: string) => String((await exec('SELECT id FROM entries WHERE description = ?', [merchant]))[0].id);
  const reviewed = async () => (await exec("SELECT description AS d FROM entries WHERE reviewed_at IS NOT NULL AND description IN ('Shown','Hidden','Waiting','Theirs')")).map((r) => r.d);

  await applyMutation(exec, 'markAllReviewed', { ledgerId: 'personal', entryIds: [] });
  expect(await reviewed()).toEqual([]);
  await expect(applyMutation(exec, 'markAllReviewed', { ledgerId: 'personal', entryIds: null })).rejects.toThrow('entryIds as a list');
  expect(await reviewed()).toEqual([]);

  const entryIds = await Promise.all(['Shown', 'Waiting', 'Theirs'].map(idOf));
  await applyMutation(exec, 'markAllReviewed', { ledgerId: 'personal', entryIds });
  expect(await reviewed()).toEqual(['Shown']);
});

test('deleteTransaction cascades to the receipt rows and leaves the files for Undo', async () => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const os = await import('node:os');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-mut-cascade-'));
  const prevDbDir = process.env.FINCH_DB_DIR;
  process.env.FINCH_DB_DIR = tmpRoot;
  try {
    const exec = await seededAndAudited();
    // §2: entry_attachments replaces transaction_attachments; use entry_id FK.
    const [tx] = await exec(
      "SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind NOT IN ('opening','transfer') LIMIT 1",
    );
    const txId = String(tx.id);

    const paths = [
      `attachments/${txId}/a.jpg`,
      `attachments/${txId}/b.pdf`,
    ];
    for (const rel of paths) {
      const abs = path.join(tmpRoot, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, Buffer.from('x'));
    }
    await exec(
      `INSERT INTO entry_attachments
         (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size, sha256, original_filename, created_at, updated_at)
       VALUES ('att-a','personal',?,'image',?,'image/jpeg',1,'h',null,datetime('now'),datetime('now')),
              ('att-b','personal',?,'pdf',?,'application/pdf',1,'h',null,datetime('now'),datetime('now'))`,
      [txId, paths[0], txId, paths[1]],
    );

    await applyMutation(exec, 'deleteTransaction', { id: txId });

    // Both rows cascaded away (entries CASCADE deletes entry_attachments).
    expect((await exec('SELECT id FROM entry_attachments WHERE entry_id = ?', [txId])).length).toBe(0);
    // Not queued with the write: the files go when the Undo offer ends (undo-offer.ts).
    await flushAttachmentCleanup(exec);
    for (const rel of paths) {
      const abs = path.join(tmpRoot, rel);
      expect(await fs.access(abs).then(() => true, () => false)).toBe(true);
    }
  } finally {
    if (prevDbDir === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = prevDbDir;
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('reconcileAccount stamps the checkpoint without an adjustment when none is asked', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'reconcileAccount', {
    accountId: 'chk',
    statementBalance: 9999.99,
    statementDate: '2026-05-31',
    postAdjustment: false,
  });
  const [row] = await exec(
    'SELECT last_reconciled_at AS d, last_reconciled_balance AS b FROM accounts WHERE id = ?',
    ['chk'],
  );
  expect(row.d).toBe('2026-05-31');
  expect(Number(row.b)).toBeCloseTo(9999.99, 2);
  // No adjustment row was inserted as part of this reconcile.
  // §2: check entries for adjustment kind (with posting to chk).
  const adj = await exec(
    "SELECT COUNT(*) AS c FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind = 'adjustment'",
  );
  expect(Number(adj[0].c)).toBe(0);
});

test('reconcileAccount stores a statement MOMENT when one is given', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'reconcileAccount', {
    accountId: 'chk',
    statementBalance: 9999.99,
    statementDate: '2026-05-31',
    statementTime: '09:15',
    postAdjustment: true,
  });
  const [row] = await exec('SELECT last_reconciled_at AS d FROM accounts WHERE id = ?', ['chk']);
  expect(row.d).toBe('2026-05-31 09:15');
  // The adjustment is dated to the statement, so it is timed to it too — without
  // that it sinks below the transactions it accounts for.
  const [adj] = await exec(
    "SELECT e.date AS d, e.time AS t FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind = 'adjustment'",
  );
  expect(adj.d).toBe('2026-05-31');
  expect(adj.t).toBe('09:15');
});

test('reconcileAccount treats midnight as no time at all', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'reconcileAccount', {
    accountId: 'chk',
    statementBalance: 9999.99,
    statementDate: '2026-05-31',
    statementTime: '00:00',
    postAdjustment: false,
  });
  const [row] = await exec('SELECT last_reconciled_at AS d FROM accounts WHERE id = ?', ['chk']);
  // The sheet's picker always produces a time; midnight must not change what a
  // date-only reconcile has always stored.
  expect(row.d).toBe('2026-05-31');
});

test('reconcileAccount rejects a malformed statement time', async () => {
  const exec = await seededAndAudited();
  await expect(applyMutation(exec, 'reconcileAccount', {
    accountId: 'chk',
    statementBalance: 100,
    statementDate: '2026-05-31',
    statementTime: '9:15',
    postAdjustment: false,
  })).rejects.toThrow();
});

test('reconcileAccount with postAdjustment posts the exact remainder + lands cleared sum on target', async () => {
  const exec = await seededAndAudited();
  // Clear a handful of rows so the cleared sum is non-trivial.
  // §2: use entry ids (not transaction ids).
  const ids = (
    await exec(
      "SELECT e.id FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind NOT IN ('opening','transfer') LIMIT 3",
    )
  ).map((r) => String(r.id));
  for (const id of ids) await applyMutation(exec, 'setCleared', { id, cleared: true });

  // §2: opening_balance gone; cleared sum = SUM of cleared account postings.
  // §2: cleared_at is per-leg on postings (not on entries).
  const [sum] = await exec(
    `SELECT COALESCE(SUM(p.amount), 0) AS s
       FROM postings p JOIN entries e ON p.entry_id = e.id
     WHERE p.account_id = 'chk' AND e.status = 'confirmed' AND p.cleared_at IS NOT NULL`,
  );
  const clearedBefore = Math.round(Number(sum.s) * 100) / 100;
  const target = Math.round((clearedBefore + 12.5) * 100) / 100;

  await applyMutation(exec, 'reconcileAccount', {
    accountId: 'chk',
    statementBalance: target,
    statementDate: '2026-05-31',
    postAdjustment: true,
  });

  // The adjustment posted, was marked cleared, and lands the cleared sum exactly on target.
  // §2: adjustment is an entry with kind='adjustment'; amount on the account posting.
  // §2: cleared_at is per-leg on postings; check p.cleared_at.
  const [adj] = await exec(
    `SELECT p.amount, p.cleared_at FROM entries e JOIN postings p ON p.entry_id = e.id
      WHERE p.account_id = 'chk' AND e.kind = 'adjustment'
      ORDER BY e.created_at DESC LIMIT 1`,
  );
  expect(Number(adj.amount)).toBeCloseTo(12.5, 2);
  expect(adj.cleared_at).not.toBeNull();

  // §2: cleared_at is per-leg on postings.
  const [sumAfter] = await exec(
    `SELECT COALESCE(SUM(p.amount), 0) AS s
       FROM postings p JOIN entries e ON p.entry_id = e.id
     WHERE p.account_id = 'chk' AND e.status = 'confirmed' AND p.cleared_at IS NOT NULL`,
  );
  const clearedAfter = Math.round(Number(sumAfter.s) * 100) / 100;
  expect(clearedAfter).toBeCloseTo(target, 2);

  // Checkpoint stamped.
  const [acct] = await exec(
    'SELECT last_reconciled_at AS d, last_reconciled_balance AS b FROM accounts WHERE id = ?',
    ['chk'],
  );
  expect(acct.d).toBe('2026-05-31');
  expect(Number(acct.b)).toBeCloseTo(target, 2);
});

test('reconcileAccount books the amount the caller agreed to, or nothing at all', async () => {
  const exec = await seededAndAudited();
  const clearedSum = async () => {
    const [sum] = await exec(
      `SELECT COALESCE(SUM(p.amount), 0) AS s FROM postings p JOIN entries e ON e.id = p.entry_id
        WHERE p.account_id = 'chk' AND e.status = 'confirmed' AND p.cleared_at IS NOT NULL`,
    );
    return Math.round(Number(sum.s) * 100) / 100;
  };
  const adjustments = async () =>
    (await exec("SELECT p.amount FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind = 'adjustment'")).map((r) => Number(r.amount));
  const checkpoint = async () => (await exec("SELECT last_reconciled_at AS d FROM accounts WHERE id = 'chk'"))[0].d;
  const statementBalance = Math.round((await clearedSum() + 12.5) * 100) / 100;
  const before = await checkpoint();
  const reconcile = (expectedAdjustment: number) =>
    applyMutation(exec, 'reconcileAccount', { accountId: 'chk', statementBalance, statementDate: '2026-05-31', postAdjustment: true, expectedAdjustment });

  // Worked out before a row was cleared somewhere else.
  await expect(reconcile(42.5)).rejects.toMatchObject({ code: 'error.reconcile.adjustmentChanged' });
  await expect(reconcile(-12.5)).rejects.toMatchObject({ code: 'error.reconcile.adjustmentChanged' });
  expect([await adjustments(), await checkpoint()]).toEqual([[], before]);

  await reconcile(12.5);
  expect(await adjustments()).toEqual([12.5]);
  expect(await clearedSum()).toBe(statementBalance);
  // Pressed twice: the gap is closed, so there is no second one.
  await expect(reconcile(12.5)).rejects.toMatchObject({ code: 'error.reconcile.adjustmentChanged' });
  expect(await adjustments()).toEqual([12.5]);
});

test('reconcileAccount without an adjustment refuses when the gap is not the one the caller saw, if it says which', async () => {
  const exec = await seededAndAudited();
  const [sum] = await exec(
    `SELECT COALESCE(SUM(p.amount), 0) AS s FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE p.account_id = 'chk' AND e.status = 'confirmed' AND p.cleared_at IS NOT NULL`,
  );
  const statementBalance = Math.round(Number(sum.s) * 100) / 100;
  const saved = async () => {
    const [acct] = await exec("SELECT last_reconciled_at AS d, last_reconciled_balance AS b FROM accounts WHERE id = 'chk'");
    const [adj] = await exec("SELECT COUNT(*) AS c FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind = 'adjustment'");
    return [acct.d, acct.b, Number(adj.c)];
  };
  const done = (statementDate: string, over: object = {}) =>
    applyMutation(exec, 'reconcileAccount', { accountId: 'chk', statementBalance, statementDate, postAdjustment: false, ...over });

  await done('2026-05-30', { expectedAdjustment: 0 });
  const before = await saved();
  expect(before).toEqual(['2026-05-30', statementBalance, 0]);

  // A row is cleared somewhere else after the caller saw nothing left to explain.
  const [row] = await exec(
    `SELECT p.id FROM entries e JOIN postings p ON p.entry_id = e.id
      WHERE p.account_id = 'chk' AND e.kind = 'expense' AND e.status = 'confirmed' AND p.cleared_at IS NULL LIMIT 1`,
  );
  await applyMutation(exec, 'setCleared', { id: String(row.id), cleared: true });
  await expect(done('2026-05-31', { expectedAdjustment: 0 })).rejects.toMatchObject({ code: 'error.reconcile.adjustmentChanged' });
  expect(await saved()).toEqual(before);

  // Without the argument, as the native app calls it: a plain checkpoint.
  await done('2026-05-31');
  expect(await saved()).toEqual(['2026-05-31', statementBalance, 0]);
  // Asked not to book, it doesn't, even when the caller saw the gap.
  const [now] = await exec(
    `SELECT SUM(p.amount) AS s FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE p.account_id = 'chk' AND e.status = 'confirmed' AND p.cleared_at IS NOT NULL`,
  );
  const fiveOff = Math.round((Number(now.s) + 5) * 100) / 100;
  await done('2026-06-01', { statementBalance: fiveOff, expectedAdjustment: 5 });
  expect(await saved()).toEqual(['2026-06-01', fiveOff, 0]);
});

test('reconcileAccount with postAdjustment is a no-op on the adjustment when the gap is within the penny tolerance', async () => {
  const exec = await seededAndAudited();
  // §2: opening_balance column is gone. The cleared sum = SUM of pre-cleared opening
  // entry's account posting. Reconcile to that exact value → gap = 0 → no adjustment.
  const [sum] = await exec(
    `SELECT COALESCE(SUM(p.amount), 0) AS s
       FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE p.account_id = 'chk' AND e.status = 'confirmed' AND p.cleared_at IS NOT NULL`,
  );
  const clearedSum = Math.round(Number(sum.s) * 100) / 100;
  await applyMutation(exec, 'reconcileAccount', {
    accountId: 'chk',
    statementBalance: clearedSum,
    statementDate: '2026-05-31',
    postAdjustment: true,
  });
  // §2: check entries + postings for adjustment kind.
  const adj = await exec(
    "SELECT COUNT(*) AS c FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind = 'adjustment'",
  );
  expect(Number(adj[0].c)).toBe(0); // gap = 0 → within penny tolerance, no adjustment posted.
});

test('adjustAccountBalance posts a marked delta and moves balance to the target', async () => {
  const exec = await seededAndAudited();
  const before = await balanceOf(exec, 'chk'); // 4218.50 seed
  await applyMutation(exec, 'adjustAccountBalance', { accountId: 'chk', targetBalance: 5000, note: 'reconcile' });
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(5000, 2);
  // §2: entries + postings replace transactions. kind on entry, amount_base/description/notes on entry.
  const [adj] = await exec(
    "SELECT e.kind, p.amount_base, e.description, e.notes FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.account_id = 'chk' AND e.kind = 'adjustment' ORDER BY e.created_at DESC LIMIT 1",
  );
  expect(String(adj.kind)).toBe('adjustment');
  expect(Number(adj.amount_base)).toBeCloseTo(5000 - before, 2);
  expect(String(adj.description)).toBe('Balance adjustment');
  expect(String(adj.notes)).toBe('reconcile');
});

test('income via addTransaction (positive amount) increases the account balance', async () => {
  const exec = await seededAndAudited();
  const before = await balanceOf(exec, 'chk');
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: 250, merchant: 'Side gig',
    categoryId: null, date: '2026-05-29', status: 'confirmed',
  });
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(before + 250, 2);
});

test('duplicate guard: identical addTransaction is rejected with a friendly message', async () => {
  const exec = await seededAndAudited();
  const draft = {
    ledgerId: 'personal', accountId: 'chk', amount: -12.5, currency: 'USD',
    merchant: 'Double Latte', categoryId: 'food', date: '2026-05-20', time: '09:00',
    status: 'confirmed' as const,
  };
  await applyMutation(exec, 'addTransaction', draft);
  // Same account/date/time/amount/description → hits the dedup unique index on entries/postings.
  await expect(applyMutation(exec, 'addTransaction', draft)).rejects.toThrow(/duplicate/i);
  // A different time is a distinct row — allowed.
  await applyMutation(exec, 'addTransaction', { ...draft, time: '09:01' });
  // §2: description on entries.
  const n = await exec(
    "SELECT COUNT(*) AS c FROM entries WHERE description='Double Latte'",
  );
  expect(Number(n[0].c)).toBe(2);
});

// ---------------------------------------------------------------------------
// Split tender: `addTransaction` with `accounts` (fix round 2 — the web
// action layer never had this branch; only `postEntry` did. Mirrors iOS's
// MultiAccountAddTests, which exercises the exact same shape through
// addTransactionReturningId.)
// ---------------------------------------------------------------------------

test('addTransaction with two accounts makes ONE entry with two account legs', async () => {
  const exec = await seededAndAudited();
  const eid = await applyMutationReturningEntryId(exec, {
    ledgerId: 'personal', amount: -100, merchant: 'Market', categoryId: 'food',
    date: '2026-05-01',
    accounts: [{ accountId: 'chk', amount: -60 }, { accountId: 'sav', amount: -40 }],
  });
  const [{ n }] = await exec(
    'SELECT COUNT(*) AS n FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [eid],
  );
  expect(Number(n)).toBe(2);

  const problems = await auditLedger(exec, 'personal', { checkBalances: true });
  expect(problems).toEqual([]);
});

test('addTransaction with accounts not summing to amount throws error.split.accountsMismatch', async () => {
  const exec = await seededAndAudited();
  expect.assertions(1);
  try {
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', amount: -100, merchant: 'Market', categoryId: 'food',
      date: '2026-05-01',
      accounts: [{ accountId: 'chk', amount: -60 }, { accountId: 'sav', amount: -30 }],
    });
  } catch (e) {
    expect((e as I18nError).code).toBe('error.split.accountsMismatch');
  }
});

test('addTransaction with two accounts moves both balances', async () => {
  const exec = await seededAndAudited();
  const chkBefore = await balanceOf(exec, 'chk');
  const savBefore = await balanceOf(exec, 'sav');
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', amount: -100, merchant: 'Market', categoryId: 'food',
    date: '2026-05-01',
    accounts: [{ accountId: 'chk', amount: -60 }, { accountId: 'sav', amount: -40 }],
  });
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(chkBefore - 60, 2);
  expect(await balanceOf(exec, 'sav')).toBeCloseTo(savBefore - 40, 2);
});

// MARK: mixed-currency share validation (the tolerance bug, iOS fix round 2)

test('addTransaction: mixed-currency split — cent-rounding within tolerance is accepted', async () => {
  // Reconstructs the reviewer's exact false-rejection (see iOS
  // MultiAccountAddTests): two EUR shares (10.01 + 19.59) each round
  // independently to 10.88 / 21.29 (@ 1.087) = 32.17 base, one cent off the
  // combined 29.60 EUR rounding to 32.18. Both are correct; a flat 0.005
  // tolerance rejects this valid split. 0.005 * (shares.length + 1) = 0.015
  // covers it.
  const exec = await seededAndAudited();
  await exec(
    `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES ('eur-card','personal','Euro Card','credit_card','EUR',0,90,1,1,datetime('now'),datetime('now'))`,
  );
  await exec(
    `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES ('eur-sav','personal','Euro Savings','savings','EUR',0,91,1,1,datetime('now'),datetime('now'))`,
  );
  await exec("INSERT INTO exchange_rates (date,currency,rate,source) VALUES ('2026-05-01','EUR',1.087,'manual')");

  const eid = await applyMutationReturningEntryId(exec, {
    ledgerId: 'personal', amount: -29.60, currency: 'EUR', merchant: 'Paris Trip',
    categoryId: 'food', date: '2026-05-01',
    accounts: [{ accountId: 'eur-card', amount: -10.01 }, { accountId: 'eur-sav', amount: -19.59 }],
  });
  const [{ n }] = await exec(
    'SELECT COUNT(*) AS n FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [eid],
  );
  expect(Number(n)).toBe(2);
  const problems = await auditLedger(exec, 'personal', { checkBalances: true });
  expect(problems).toEqual([]);
});

test('addTransaction: mixed-currency split — a real mismatch is still rejected', async () => {
  const exec = await seededAndAudited();
  await exec(
    `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES ('eur-card','personal','Euro Card','credit_card','EUR',0,90,1,1,datetime('now'),datetime('now'))`,
  );
  await exec(
    `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES ('eur-sav','personal','Euro Savings','savings','EUR',0,91,1,1,datetime('now'),datetime('now'))`,
  );
  await exec("INSERT INTO exchange_rates (date,currency,rate,source) VALUES ('2026-05-01','EUR',1.087,'manual')");

  expect.assertions(1);
  try {
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', amount: -29.60, currency: 'EUR', merchant: 'Paris Trip',
      categoryId: 'food', date: '2026-05-01',
      accounts: [{ accountId: 'eur-card', amount: -10.01 }, { accountId: 'eur-sav', amount: -10.00 }],
    });
  } catch (e) {
    expect((e as I18nError).code).toBe('error.split.accountsMismatch');
  }
});

test('addTransaction: split across genuinely different currencies (USD identity path + EUR rounded path) is accepted', async () => {
  // chk is USD (identity conversion, no rounding at all) while the new EUR
  // account converts through the rounded path — both summed in the same
  // loop. This is the interaction the two-EUR tests above don't exercise.
  const exec = await seededAndAudited();
  await exec(
    `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES ('eur-card','personal','Euro Card','credit_card','EUR',0,90,1,1,datetime('now'),datetime('now'))`,
  );
  await exec("INSERT INTO exchange_rates (date,currency,rate,source) VALUES ('2026-05-01','EUR',1.087,'manual')");

  const eid = await applyMutationReturningEntryId(exec, {
    ledgerId: 'personal', amount: -32.50, merchant: 'Café + Cash Tip',
    categoryId: 'food', date: '2026-05-01',
    accounts: [{ accountId: 'chk', amount: -20.00 }, { accountId: 'eur-card', amount: -11.50 }],
  });
  const [{ n }] = await exec(
    'SELECT COUNT(*) AS n FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [eid],
  );
  expect(Number(n)).toBe(2);
  const problems = await auditLedger(exec, 'personal', { checkBalances: true });
  expect(problems).toEqual([]);
});

test('addTransaction: split across genuinely different currencies — a real mismatch is still rejected', async () => {
  const exec = await seededAndAudited();
  await exec(
    `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES ('eur-card','personal','Euro Card','credit_card','EUR',0,90,1,1,datetime('now'),datetime('now'))`,
  );
  await exec("INSERT INTO exchange_rates (date,currency,rate,source) VALUES ('2026-05-01','EUR',1.087,'manual')");

  expect.assertions(1);
  try {
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', amount: -32.50, merchant: 'Café + Cash Tip',
      categoryId: 'food', date: '2026-05-01',
      accounts: [{ accountId: 'chk', amount: -20.00 }, { accountId: 'eur-card', amount: -1.00 }],
    });
  } catch (e) {
    expect((e as I18nError).code).toBe('error.split.accountsMismatch');
  }
});

test('addTransaction: a single share in `accounts` (not a split) with no accountId throws error.split.noAccount, not a silent single-account post', async () => {
  // Mirrors the iOS guard precisely: the split branch only fires at >= 2
  // shares. A 1-share `accounts` array is not a split and falls through to
  // the ordinary accountId-based path unchanged — which, given no accountId
  // was sent either, must reject exactly like an ordinary call with neither.
  const exec = await seededAndAudited();
  expect.assertions(1);
  try {
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', amount: -60, merchant: 'Market', categoryId: 'food',
      date: '2026-05-01',
      accounts: [{ accountId: 'chk', amount: -60 }],
    });
  } catch (e) {
    expect((e as I18nError).code).toBe('error.split.noAccount');
  }
});

/** applyMutation returns void on the wire — resolve the posted entry id the
 *  same way other tests in this file do ($lastAccountPosting's SQL form),
 *  by reading back the newest posting on the FIRST share's account. */
async function applyMutationReturningEntryId(exec: Exec, args: Record<string, unknown>): Promise<string> {
  await applyMutation(exec, 'addTransaction', args);
  const accounts = args.accounts as { accountId: string }[];
  const [row] = await exec(
    `SELECT entry_id FROM postings WHERE account_id = ? ORDER BY rowid DESC LIMIT 1`,
    [accounts[0].accountId],
  );
  return String(row.entry_id);
}

test('confirmAllPending confirms only the given ledger\'s pending rows', async () => {
  const exec = await seededAndAudited();
  const mine = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -10, merchant: 'Mine', date: '2026-05-25', status: 'pending',
  });
  const theirs = await addTransaction(exec, {
    ledgerId: 'family', accountId: 'f-dbs', amount: -10, merchant: 'Theirs', date: '2026-05-25', status: 'pending',
  });
  const familyBefore = await balanceOf(exec, 'f-dbs');

  await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });

  const status = async (id: string) =>
    String((await exec('SELECT e.status FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.id = ? OR e.id = ? LIMIT 1', [id, id]))[0].status);
  expect(await status(mine)).toBe('confirmed');
  expect(await status(theirs)).toBe('pending');
  expect(await balanceOf(exec, 'f-dbs')).toBeCloseTo(familyBefore, 2);
});

async function seedDueAndFuture(exec: Exec) {
  const add = (merchant: string, date: string) => addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -10, merchant, date, status: 'pending',
  });
  await add('Past', '2026-05-24');
  await add('Today', '2026-05-25');
  await add('Tomorrow', '2026-05-26');
  // Written while its date was ahead, and that date has since arrived: the
  // cached kind still says upcoming, because nothing rewrites it at midnight.
  await add('Arrived', '2026-05-25');
  await exec("UPDATE entries SET pending_kind = 'upcoming' WHERE description = 'Arrived'");
}
const statusOfDescription = async (exec: Exec, description: string) =>
  String((await exec('SELECT status FROM entries WHERE description = ?', [description]))[0].status);

test('confirmAllPending with dueAsOf confirms what is due that day and leaves later rows out of the balance', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' }); // the seed's own pending rows
  await seedDueAndFuture(exec);
  const before = await balanceOf(exec, 'chk');

  await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal', dueAsOf: '2026-05-25' });

  expect(await statusOfDescription(exec, 'Past')).toBe('confirmed');
  expect(await statusOfDescription(exec, 'Today')).toBe('confirmed');
  expect(await statusOfDescription(exec, 'Arrived')).toBe('confirmed');
  expect(await statusOfDescription(exec, 'Tomorrow')).toBe('pending');
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(before - 30, 2);
});

test('confirmAllPending without dueAsOf still confirms every pending row, future ones too', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
  await seedDueAndFuture(exec);
  const before = await balanceOf(exec, 'chk');

  await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });

  expect(await statusOfDescription(exec, 'Tomorrow')).toBe('confirmed');
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(before - 40, 2);
});

test('confirmAllPending refuses a dueAsOf that is not a real day instead of confirming everything', async () => {
  const exec = await seededAndAudited();
  await seedDueAndFuture(exec);
  for (const dueAsOf of ['', 'today', '2026-05-25T00:00', '9999-99-99', '2026-02-30', '2026-00-10']) {
    await expect(applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal', dueAsOf })).rejects.toThrow('dueAsOf');
  }
  expect(await statusOfDescription(exec, 'Past')).toBe('pending');
});

test('confirmPendingWithMerchant with no merchant chosen keeps the link the row already has', async () => {
  const exec = await seededAndAudited();
  const id = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -10, merchant: 'Grab', date: '2026-05-25', status: 'pending',
  });
  const linked = async () =>
    (await exec('SELECT e.counterparty_id AS cp, e.status FROM entries e JOIN postings p ON p.entry_id = e.id WHERE p.id = ? OR e.id = ? LIMIT 1', [id, id]))[0];
  expect(String((await linked()).cp)).toBe('cp-02');

  await confirmPendingWithMerchant(exec, id, {});

  const after = await linked();
  expect(String(after.status)).toBe('confirmed');
  expect(String(after.cp)).toBe('cp-02');
});

test('bulkRecategorize skips an opening-balance or adjustment row instead of failing the batch', async () => {
  const exec = await seededAndAudited();
  const spend = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -12, merchant: 'Lunch', date: '2026-05-25',
  });
  const [opening] = await exec(
    "SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.ledger_id = 'personal' AND e.kind = 'opening' AND p.account_id IS NOT NULL LIMIT 1",
  );
  expect(opening).toBeTruthy();
  const openingCat = async () =>
    (await exec("SELECT p.category_id AS c FROM postings p WHERE p.entry_id = (SELECT entry_id FROM postings WHERE id = ?) AND p.account_id IS NULL", [String(opening.id)]))[0].c;
  const before = await openingCat();

  await applyMutation(exec, 'bulkRecategorize', { ids: [String(opening.id), spend], categoryId: 'food' });

  const [moved] = await exec(
    'SELECT p.category_id AS c FROM postings p WHERE p.entry_id = COALESCE((SELECT entry_id FROM postings WHERE id = ?), ?) AND p.account_id IS NULL',
    [spend, spend],
  );
  expect(String(moved.c)).toBe('food');
  expect(await openingCat()).toBe(before);
  expect(await auditLedger(exec, 'personal')).toEqual([]);
});

test('editing the amount of a split keeps its categories and their proportions', async () => {
  const exec = await seededAndAudited();
  const id = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -100, merchant: 'Split shop', date: '2026-05-25', status: 'confirmed',
  });
  await applyMutation(exec, 'setTransactionSplits', {
    id,
    splits: [
      { categoryId: 'food', amount: 60, description: null },
      { categoryId: 'food-groceries', amount: 40, description: null },
    ],
  });
  const legs = async () =>
    (await exec(
      `SELECT category_id AS c, amount_base AS b FROM postings
        WHERE entry_id = COALESCE((SELECT entry_id FROM postings WHERE id = ?), ?) AND account_id IS NULL
        ORDER BY sort_order`,
      [id, id],
    )).map((r) => [String(r.c), Number(r.b)]);
  expect(await legs()).toEqual([['food', 60], ['food-groceries', 40]]);

  await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -120 } });
  expect(await legs()).toEqual([['food', 72], ['food-groceries', 48]]);

  // A category patch alongside is still ignored on a split, but the amount applies.
  await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -10, category: 'food' } });
  expect(await legs()).toEqual([['food', 6], ['food-groceries', 4]]);
  expect(await balanceOf(exec, 'chk')).toBeDefined();
  expect(await auditLedger(exec, 'personal')).toEqual([]);
});

test('scaleSplitLegs keeps proportions and puts the cent remainder on the largest leg', async () => {
  const { scaleSplitLegs } = await import('@/shared/split-allocation');
  expect(scaleSplitLegs([60, 40], 120, 'USD')).toEqual([72, 48]);
  const thirds = scaleSplitLegs([1, 1, 1], 10, 'USD');
  expect(thirds.reduce((a, b) => a + b, 0)).toBeCloseTo(10, 10);
  expect(thirds.filter((v) => v === 3.33).length).toBe(2);
  expect(scaleSplitLegs([0, 0], 5, 'USD')).toEqual([5, 0]);
});

test('addTransaction with cleared: true books the row already cleared (reconcile\'s "add missing")', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -12, merchant: 'On the statement', date: '2026-05-25', cleared: true,
  });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -13, merchant: 'Not cleared', date: '2026-05-25',
  });
  const clearedOf = async (merchant: string) =>
    (await exec(
      'SELECT p.cleared_at AS c FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.description = ? AND p.account_id IS NOT NULL',
      [merchant],
    ))[0].c;
  expect(await clearedOf('On the statement')).not.toBeNull();
  expect(await clearedOf('Not cleared')).toBeNull();
});

test('the projected state carries pendingKind (it was never selected, so always null)', async () => {
  const exec = await seededAndAudited();
  const { projectState } = await import('@/backend/db/state');
  await addTransaction(exec, { ledgerId: 'personal', accountId: 'chk', amount: -5, merchant: 'Later', date: '2099-01-01', status: 'pending' });
  await addTransaction(exec, { ledgerId: 'personal', accountId: 'chk', amount: -5, merchant: 'Now', date: '2000-01-01', status: 'pending' });
  const state = await projectState(exec);
  const kindOf = (m: string) => state.transactions.find((t) => t.merchant === m)?.pendingKind;
  expect(kindOf('Later')).toBe('upcoming');
  expect(kindOf('Now')).toBe('due');
});

test('editing a foreign-currency row category-only keeps its posting unchanged', async () => {
  const exec = await seededAndAudited();
  // A different rate for the same date must not move a row whose amount was
  // not touched (the form restates every field on save).
  await applyMutation(exec, 'setExchangeRate', { date: '2026-05-13', currency: 'JPY', rate: 0.0080, source: 'manual' });
  const posting = async () =>
    (await exec(
      "SELECT amount, currency, amount_base, exchange_rate, orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
    ))[0];
  const before = await posting();

  await applyMutation(exec, 'updateTransaction', {
    id: 't-jpy-1',
    patch: {
      merchant: 'Yodobashi Camera',
      account: 'cc',
      category: 'food',
      date: '2026-05-13',
      time: '16:20',
      amount: -3820,
      currency: 'JPY',
      status: 'confirmed',
      note: 'Earbuds · rate locked at import',
    },
  });

  const after = await posting();
  expect(Number(after.amount)).toBe(Number(before.amount));
  expect(String(after.currency)).toBe(String(before.currency));
  // Still the locked figure at the date's old rate, not recomputed at 0.0080.
  expect(Number(after.amount_base)).toBe(Number(before.amount_base));
  expect(Number(after.orig_amount)).toBe(Number(before.orig_amount));
  expect(String(after.orig_currency)).toBe(String(before.orig_currency));
  const [cat] = await exec(
    "SELECT category_id FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NULL AND category_id IS NOT NULL LIMIT 1",
  );
  expect(String(cat.category_id)).toBe('food');
});

test('editing a foreign-currency row amount/currency clears the stale orig figures', async () => {
  const exec = await seededAndAudited();
  // The form now sends the account's currency when the user switches to it.
  await applyMutation(exec, 'updateTransaction', {
    id: 't-jpy-1',
    patch: { amount: -30, currency: 'USD' },
  });
  const [row] = await exec(
    "SELECT amount, currency, amount_base, orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
  );
  expect(Number(row.amount)).toBeCloseTo(-30, 2);
  expect(String(row.currency)).toBe('USD');
  expect(Number(row.amount_base)).toBeCloseTo(-30, 2);
  expect(row.orig_amount).toBeNull();
  expect(row.orig_currency).toBeNull();
});

test('moving a foreign-currency row to another account of the same currency keeps orig', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('usd2','personal','Second USD Card','credit_card','USD',0,1,datetime('now'),datetime('now'))",
  );
  // An account-only move (no amount/currency in the patch) leaves the typed
  // JPY figure in place, matching Swift's TypedAmountTests.
  await applyMutation(exec, 'updateTransaction', {
    id: 't-jpy-1',
    patch: { account: 'usd2' },
  });
  const [row] = await exec(
    "SELECT account_id, amount, currency, orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
  );
  expect(String(row.account_id)).toBe('usd2');
  expect(String(row.currency)).toBe('USD');
  expect(Number(row.orig_amount)).toBe(-3820);
  expect(String(row.orig_currency)).toBe('JPY');
});

test('a date-only edit of a foreign-currency row keeps orig', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'updateTransaction', {
    id: 't-jpy-1',
    patch: { date: '2026-05-24' },
  });
  const [row] = await exec(
    "SELECT orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
  );
  expect(Number(row.orig_amount)).toBe(-3820);
  expect(String(row.orig_currency)).toBe('JPY');
});

test('editing a foreign-currency row amount in its own currency refreshes orig', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'updateTransaction', {
    id: 't-jpy-1',
    patch: { amount: -4000, currency: 'JPY' },
  });
  const [row] = await exec(
    "SELECT amount, currency, amount_base, exchange_rate, orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
  );
  expect(Number(row.orig_amount)).toBe(-4000);
  expect(String(row.orig_currency)).toBe('JPY');
  // Converted into the USD account and base, not stored as $4,000.
  expect(Number(row.amount_base)).toBeCloseTo(-26, 2);
});

test('an amount-only edit of a foreign-currency row is in the account currency and clears orig', async () => {
  const exec = await seededAndAudited();
  // Even an amount equal to the old typed figure is the account's currency
  // when no currency is sent — it must not be mistaken for the unchanged row.
  await applyMutation(exec, 'updateTransaction', {
    id: 't-jpy-1',
    patch: { amount: -3820 },
  });
  const [row] = await exec(
    "SELECT amount, currency, amount_base, orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
  );
  expect(Number(row.amount)).toBeCloseTo(-3820, 2);
  expect(String(row.currency)).toBe('USD');
  expect(Number(row.amount_base)).toBeCloseTo(-3820, 2);
  expect(row.orig_amount).toBeNull();
  expect(row.orig_currency).toBeNull();
});

test('moving a foreign-currency row to another account currency stores the converted amount and drops orig', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('eur1','personal','Euro Wallet','cash','EUR',0,1,datetime('now'),datetime('now'))",
  );
  // The edit form converts ¥3820 → €22.84 at the row's date and sends EUR.
  await applyMutation(exec, 'updateTransaction', {
    id: 't-jpy-1',
    patch: { account: 'eur1', amount: -22.84, currency: 'EUR' },
  });
  const [row] = await exec(
    "SELECT account_id, amount, currency, amount_base, orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
  );
  expect(String(row.account_id)).toBe('eur1');
  expect(String(row.currency)).toBe('EUR');
  expect(Number(row.amount)).toBeCloseTo(-22.84, 2);
  expect(Number(row.amount_base)).toBeCloseTo(-24.83, 2);
  expect(row.orig_amount).toBeNull();
  expect(row.orig_currency).toBeNull();
});

test('splitting a foreign-currency account transaction works in the account currency and converts to base', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,datetime('now'),datetime('now'))",
  );
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'jpyw', amount: -10000, currency: 'JPY',
    merchant: 'Konbini', categoryId: 'food', date: '2026-05-13', skipRules: true,
  });
  const [{ id }] = await exec(
    "SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id = 'jpyw' AND e.kind != 'opening' ORDER BY p.rowid DESC LIMIT 1",
  );
  await applyMutation(exec, 'setTransactionSplits', {
    id: String(id),
    splits: [
      { categoryId: 'food', amount: -6000, description: null },
      { categoryId: 'shop', amount: -4000, description: null },
    ],
  });
  const legs = await exec(
    `SELECT p.category_id AS c, p.amount_base AS b FROM postings p
      WHERE p.entry_id = (SELECT entry_id FROM postings WHERE id = ?)
        AND p.account_id IS NULL AND p.category_id IS NOT NULL
      ORDER BY p.sort_order`,
    [String(id)],
  );
  // ¥10,000 at 0.0065 USD/JPY = $65.00 → 60/40 = $39.00 / $26.00.
  expect(legs.map((r) => [String(r.c), Number(r.b)])).toEqual([['food', 39], ['shop', 26]]);

  const { projectState } = await import('@/backend/db/state');
  const tx = (await projectState(exec)).transactions.find((t) => t.id === String(id))!;
  expect(tx.currency).toBe('JPY');
  expect(tx.splits?.map((s) => s.amount)).toEqual([-6000, -4000]);
  expect(tx.splits?.map((s) => s.amountBase)).toEqual([-39, -26]);
});

test('a non-divisible 2-way foreign split round-trips with exact literal figures', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,datetime('now'),datetime('now'))",
  );
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'jpyw', amount: -1000, currency: 'JPY',
    merchant: 'Konbini', categoryId: 'food', date: '2026-05-13', skipRules: true,
  });
  const [{ id }] = await exec(
    "SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id = 'jpyw' AND e.kind != 'opening' ORDER BY p.rowid DESC LIMIT 1",
  );
  await applyMutation(exec, 'setTransactionSplits', {
    id: String(id),
    splits: [
      { categoryId: 'food', amount: -333, description: null },
      { categoryId: 'shop', amount: -667, description: null },
    ],
  });
  const legs = await exec(
    `SELECT p.category_id AS c, p.amount_base AS b FROM postings p
      WHERE p.entry_id = (SELECT entry_id FROM postings WHERE id = ?)
        AND p.account_id IS NULL AND p.category_id IS NOT NULL
      ORDER BY p.sort_order`,
    [String(id)],
  );
  // ¥1000 at 0.0065 = $6.50 → $2.16 / $4.34.
  expect(legs.map((r) => [String(r.c), Number(r.b)])).toEqual([['food', 2.16], ['shop', 4.34]]);

  const { projectState } = await import('@/backend/db/state');
  const tx = (await projectState(exec)).transactions.find((t) => t.id === String(id))!;
  expect(tx.splits?.map((s) => s.amount)).toEqual([-332, -668]);
  expect(tx.splits?.map((s) => s.amountBase)).toEqual([-2.16, -4.34]);
  expect(tx.splits?.reduce((s, sp) => s + sp.amount, 0)).toBe(-1000);
});

test('a non-divisible 3-way foreign split round-trips with exact literal figures', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,datetime('now'),datetime('now'))",
  );
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'jpyw', amount: -1000, currency: 'JPY',
    merchant: 'Konbini', categoryId: 'food', date: '2026-05-13', skipRules: true,
  });
  const [{ id }] = await exec(
    "SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id = 'jpyw' AND e.kind != 'opening' ORDER BY p.rowid DESC LIMIT 1",
  );
  await applyMutation(exec, 'setTransactionSplits', {
    id: String(id),
    splits: [
      { categoryId: 'food', amount: -333, description: null },
      { categoryId: 'shop', amount: -333, description: null },
      { categoryId: 'trans', amount: -334, description: null },
    ],
  });
  const legs = await exec(
    `SELECT p.category_id AS c, p.amount_base AS b FROM postings p
      WHERE p.entry_id = (SELECT entry_id FROM postings WHERE id = ?)
        AND p.account_id IS NULL AND p.category_id IS NOT NULL
      ORDER BY p.sort_order`,
    [String(id)],
  );
  // $6.50 across ¥333/333/334 by largest remainder → $2.17 / $2.16 / $2.17.
  expect(legs.map((r) => [String(r.c), Number(r.b)])).toEqual([['food', 2.17], ['shop', 2.16], ['trans', 2.17]]);

  const { projectState } = await import('@/backend/db/state');
  const tx = (await projectState(exec)).transactions.find((t) => t.id === String(id))!;
  expect(tx.splits?.map((s) => s.amount)).toEqual([-334, -332, -334]);
  expect(tx.splits?.map((s) => s.amountBase)).toEqual([-2.17, -2.16, -2.17]);
  expect(tx.splits?.reduce((s, sp) => s + sp.amount, 0)).toBe(-1000);
});

test('a 3-way foreign split that would lose a yen under independent rounding still sums exactly', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,is_active,created_at,updated_at) VALUES ('jpyw','personal','JPY Wallet','cash','JPY',0,1,datetime('now'),datetime('now'))",
  );
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'jpyw', amount: -1000, currency: 'JPY',
    merchant: 'Konbini', categoryId: 'food', date: '2026-05-13', skipRules: true,
  });
  const [{ id }] = await exec(
    "SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id = 'jpyw' AND e.kind != 'opening' ORDER BY p.rowid DESC LIMIT 1",
  );
  await applyMutation(exec, 'setTransactionSplits', {
    id: String(id),
    splits: [
      { categoryId: 'food', amount: -3, description: null },
      { categoryId: 'shop', amount: -498, description: null },
      { categoryId: 'trans', amount: -499, description: null },
    ],
  });
  const legs = await exec(
    `SELECT p.category_id AS c, p.amount_base AS b FROM postings p
      WHERE p.entry_id = (SELECT entry_id FROM postings WHERE id = ?)
        AND p.account_id IS NULL AND p.category_id IS NOT NULL
      ORDER BY p.sort_order`,
    [String(id)],
  );
  // $6.50 across ¥3/¥498/¥499 by largest remainder → $0.02 / $3.24 / $3.24.
  expect(legs.map((r) => [String(r.c), Number(r.b)])).toEqual([['food', 0.02], ['shop', 3.24], ['trans', 3.24]]);

  const { projectState } = await import('@/backend/db/state');
  const tx = (await projectState(exec)).transactions.find((t) => t.id === String(id))!;
  // Independent rounding projects -3/-498/-498 (short ¥1); largest remainder
  // gives the leftover yen to the tied largest fraction (the second leg).
  expect(tx.splits?.map((s) => s.amount)).toEqual([-3, -499, -498]);
  expect(tx.splits?.map((s) => s.amountBase)).toEqual([-0.02, -3.24, -3.24]);
  expect(tx.splits?.reduce((s, sp) => s + sp.amount, 0)).toBe(-1000);
});

test('splitting a row entered in a foreign currency keeps orig and works in that currency', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'setTransactionSplits', {
    id: 't-jpy-1',
    splits: [
      { categoryId: 'food', amount: -2300, description: null },
      { categoryId: 'shop', amount: -1520, description: null },
    ],
  });
  const [acct] = await exec(
    "SELECT orig_amount, orig_currency FROM postings WHERE entry_id = 't-jpy-1' AND account_id IS NOT NULL",
  );
  expect(Number(acct.orig_amount)).toBe(-3820);
  expect(String(acct.orig_currency)).toBe('JPY');

  const { projectState } = await import('@/backend/db/state');
  const tx = (await projectState(exec)).transactions.find((t) => t.entryId === 't-jpy-1')!;
  expect(tx.splits?.map((s) => s.amount)).toEqual([-2300, -1520]);
  expect(tx.splits?.reduce((s, sp) => s + sp.amountBase, 0)).toBeCloseTo(tx.amount, 2);
});

test('editing an adjustment row rebuilds its equity side to match the new amount', async () => {
  const exec = await seededAndAudited();
  const before = await balanceOf(exec, 'chk');
  await applyMutation(exec, 'adjustAccountBalance', { accountId: 'chk', targetBalance: 5000, note: 'reconcile' });
  const [adj] = await exec(
    "SELECT p.id AS pid FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.kind = 'adjustment' AND p.account_id = 'chk' ORDER BY p.rowid DESC LIMIT 1",
  );
  const id = String(adj.pid);
  // The edit form sends category: null — an adjustment has no spending category.
  await applyMutation(exec, 'updateTransaction', {
    id,
    patch: { amount: 100, currency: 'USD', account: 'chk', category: null },
  });
  const [row] = await exec(
    'SELECT amount, amount_base FROM postings WHERE entry_id = (SELECT entry_id FROM postings WHERE id = ?) AND account_id IS NOT NULL',
    [id],
  );
  expect(Number(row.amount)).toBeCloseTo(100, 2);
  expect(Number(row.amount_base)).toBeCloseTo(100, 2);
  const legs = await exec(
    'SELECT category_id AS c, amount_base AS b FROM postings WHERE entry_id = (SELECT entry_id FROM postings WHERE id = ?) AND account_id IS NULL',
    [id],
  );
  expect(legs).toHaveLength(1);
  expect(Number(legs[0].b)).toBeCloseTo(-100, 2);
  const [cat] = await exec('SELECT kind, system FROM categories WHERE id = ?', [String(legs[0].c)]);
  expect(String(cat.kind)).toBe('equity');
  expect(String(cat.system)).toBe('adjustment');
  expect(await balanceOf(exec, 'chk')).toBeCloseTo(before + 100, 2);

  // A chosen category is explicitly refused rather than silently ignored.
  await expect(
    applyMutation(exec, 'updateTransaction', {
      id,
      patch: { amount: 100, currency: 'USD', category: 'food' },
    }),
  ).rejects.toMatchObject({ code: 'error.entry.adjustmentCategory' });

  await expect(
    applyMutation(exec, 'setTransactionSplits', {
      id,
      splits: [
        { categoryId: 'food', amount: 50, description: null },
        { categoryId: 'shop', amount: 50, description: null },
      ],
    }),
  ).rejects.toMatchObject({ code: 'error.split.adjustment' });
});


test('setTransactionTags refuses tags from another ledger and an unknown entry, leaving tags unchanged', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createTag', { id: 'tag-family', ledgerId: 'family', name: 'Family only' });
  const before = await exec("SELECT tag_id FROM entry_tags WHERE entry_id = 't01' ORDER BY tag_id");

  await expect(
    applyMutation(exec, 'setTransactionTags', { id: 't01', tagIds: ['tag-family'] }),
  ).rejects.toMatchObject({ code: 'error.tag.otherLedger' });

  await expect(
    applyMutation(exec, 'setTransactionTags', { id: 'no-such-entry', tagIds: ['tag-business'] }),
  ).rejects.toMatchObject({ code: 'error.notFound.transaction' });

  await expect(
    applyMutation(exec, 'setTransactionTags', { id: 't01', tagIds: ['tag-missing'] }),
  ).rejects.toMatchObject({ code: 'error.notFound.tag' });

  expect(await exec("SELECT tag_id FROM entry_tags WHERE entry_id = 't01' ORDER BY tag_id")).toEqual(before);
});

test('bulkRecategorize keeps what was typed in another currency', async () => {
  const exec = await seededAndAudited();
  const id = await addTransaction(exec, {
    ledgerId: 'personal', accountId: 'chk', amount: -1000, currency: 'JPY', merchant: 'Konbini', date: '2026-05-25',
  });
  const typed = () => exec('SELECT id, amount, orig_amount, orig_currency FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [id]);
  const before = await typed();
  expect(before[0]).toMatchObject({ orig_amount: -1000, orig_currency: 'JPY' });
  await applyMutation(exec, 'bulkRecategorize', { ids: [id], categoryId: 'shop' });
  expect(await typed()).toEqual(before);
  const [cat] = await exec('SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL', [id]);
  expect(cat.category_id).toBe('shop');
});
