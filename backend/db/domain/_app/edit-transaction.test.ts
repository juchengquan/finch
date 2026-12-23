// The transaction view's one save (#1038). Each test reads the transaction from
// the projection, as the browser has it, and sends an edit made from that.

import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { flushAttachmentCleanup } from '../_shared/attachment-cleanup';
import { applyMutation } from '@/backend/db/mutate';
import { seededDb } from '@/backend/db/core/test-utils';
import { auditLedger } from '@/backend/db/core/entries';
import { projectState } from '@/backend/db/state';
import type { Exec } from '@/backend/db/core/repo';
import type { ProjectedState } from '@/shared/types/state';
import type { Tx, TransactionEdit } from '@/shared/types/transactions';
import { txSnapshot, type TxSnapshot } from '@/shared/transaction-snapshot';

async function setup() {
  const { exec } = await seededDb();
  for (const [id, currency] of [['jpy', 'JPY'], ['eur', 'EUR'], ['sav2', 'USD']]) {
    await applyMutation(exec, 'createAccount', { id, ledgerId: 'personal', name: id, type: 'savings', currency, openingBalance: 0 });
  }
  return exec;
}

const find = (state: ProjectedState, match: (t: Tx) => boolean) => {
  const tx = state.transactions.find(match);
  if (!tx) throw new Error('no such transaction');
  return tx;
};

/** The transaction as the view has it: with a transfer's other side, and the
 *  outgoing leg of a transfer within a ledger. */
async function open(exec: Exec, match: (t: Tx) => boolean): Promise<{ tx: Tx; now: TxSnapshot; entryId: string }> {
  const state = await projectState(exec);
  let tx = find(state, match);
  let other: Tx | undefined;
  if (tx.kind === 'transfer') {
    const legs = state.transactions.filter((t) => t.entryId === tx.entryId);
    tx = legs.find((t) => t.amount < 0)!;
    other = legs.find((t) => t.amount > 0);
  } else if (tx.interledgerLinkId) {
    other = state.transactions.find((t) => t.interledgerLinkId === tx.interledgerLinkId && t.entryId !== tx.entryId);
  }
  return { tx, now: txSnapshot(tx, other), entryId: tx.entryId! };
}

const byMerchant = (merchant: string) => (t: Tx) => t.merchant === merchant;
const byEntry = (entryId: string) => (t: Tx) => t.entryId === entryId;

const edit = (exec: Exec, args: TransactionEdit) => applyMutation(exec, 'editTransaction', args as never);

const accountLeg = async (exec: Exec, entryId: string) =>
  (await exec(
    'SELECT account_id, amount, currency, amount_base, exchange_rate, orig_amount, orig_currency FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [entryId],
  ))[0];

/** Everything an edit could write, to show a refused one wrote nothing. */
const everything = async (exec: Exec) => {
  const state = await projectState(exec);
  return JSON.stringify([state.transactions, state.tags, state.counterparties, state.accounts, state.attachments]);
};

async function refused(exec: Exec, args: TransactionEdit, code: string) {
  const before = await everything(exec);
  const error = await edit(exec, args).then(() => null, (e: { code?: string }) => e);
  expect(error?.code).toBe(code);
  expect(await everything(exec)).toBe(before);
}

describe('what is not sent stays as it is', () => {
  test('a note and a category on a foreign purchase leave its figures and locked rate alone', async () => {
    const exec = await setup();
    const { entryId } = await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', accountId: 'eur', amount: -3820, currency: 'JPY', merchant: 'Yodobashi', categoryId: 'shop', date: '2026-05-13',
    }) as { entryId: string };
    const { now } = await open(exec, byEntry(entryId));
    const leg = await accountLeg(exec, entryId);
    expect(leg).toMatchObject({ amount: -22.84, currency: 'EUR', exchange_rate: 1.0872, orig_amount: -3820, orig_currency: 'JPY' });
    // The rates move on; the booked figures must not.
    for (const currency of ['JPY', 'EUR']) await applyMutation(exec, 'setExchangeRate', { date: '2026-05-13', currency, rate: 0.5 });
    await edit(exec, { id: entryId, expect: { note: now.note }, patch: { note: 'Lens', category: 'enter' } });
    expect(await accountLeg(exec, entryId)).toEqual(leg);
    expect((await open(exec, byEntry(entryId))).now).toEqual({ ...now, note: 'Lens', category: 'enter' });
  });

  test('null clears the note and the time', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Whole Foods Market'));
    await edit(exec, { id: entryId, patch: { note: null, time: null } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ note: '', time: '' });
  });
});

describe('money', () => {
  test('an amount alone is in the currency that was typed', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, (t) => t.currency === 'JPY');
    await edit(exec, { id: entryId, patch: { amount: -4000 } });
    expect(await accountLeg(exec, entryId)).toMatchObject({ orig_amount: -4000, orig_currency: 'JPY', amount: -26, currency: 'USD' });
  });

  test('another account in the same currency keeps the booked figure and what was typed', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, (t) => t.currency === 'JPY');
    const leg = await accountLeg(exec, entryId);
    await edit(exec, { id: entryId, patch: { account: 'chk' } });
    expect(await accountLeg(exec, entryId)).toMatchObject({ account_id: 'chk', amount: leg.amount, amount_base: leg.amount_base, orig_amount: -3820, orig_currency: 'JPY' });
  });

  test('an account in the typed currency takes the typed number, not the converted one', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, (t) => t.currency === 'JPY');
    await edit(exec, { id: entryId, patch: { account: 'jpy' } });
    expect(await accountLeg(exec, entryId)).toMatchObject({ account_id: 'jpy', amount: -3820, currency: 'JPY', orig_amount: null });
  });

  test('a converted amount with a new account is in that account\'s currency', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    await edit(exec, { id: entryId, patch: { account: 'eur', amount: -118 } });
    expect(await accountLeg(exec, entryId)).toMatchObject({ account_id: 'eur', amount: -118, currency: 'EUR', orig_amount: null });
    expect(await auditLedger(exec, 'personal', { checkBalances: true })).toEqual([]);
  });

  test('an adjustment changes amount and account, and keeps its shape', async () => {
    const exec = await setup();
    await applyMutation(exec, 'adjustAccountBalance', { accountId: 'chk', targetBalance: 1, date: '2026-05-25', time: '09:00' });
    const { entryId, now } = await open(exec, (t) => t.kind === 'adjustment');
    await edit(exec, { id: entryId, expect: now, patch: { amount: -5, account: 'sav2' } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ kind: 'adjustment', amount: -5, account: 'sav2' });
    expect(await auditLedger(exec, 'personal', { checkBalances: true })).toEqual([]);
  });
});

describe('split', () => {
  const split = (...rows: [string, number][]) => rows.map(([categoryId, amount]) => ({ categoryId, amount, description: null }));

  test('a new amount and a split that adds up to it are one save', async () => {
    const exec = await setup();
    const { entryId, now } = await open(exec, byMerchant('Apple'));
    await edit(exec, { id: entryId, expect: now, patch: { amount: -100 }, splits: split(['shop', -60], ['enter', -40]) });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ amount: -100, splits: 'shop:-60|enter:-40' });
  });

  test('a new amount alone scales the split', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    await edit(exec, { id: entryId, patch: { amount: -100 }, splits: split(['shop', -60], ['enter', -40]) });
    await edit(exec, { id: entryId, patch: { amount: -200 } });
    expect((await open(exec, byEntry(entryId))).now.splits).toBe('shop:-120|enter:-80');
  });

  test('taking the split off sets the category in the same save', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    await edit(exec, { id: entryId, splits: split(['shop', -29], ['enter', -100]) });
    await edit(exec, { id: entryId, splits: [], patch: { category: 'enter' } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ splits: '', category: 'enter', amount: -129 });
  });
});

describe('type', () => {
  test('an expense becomes income, and back', async () => {
    const exec = await setup();
    const { entryId, now } = await open(exec, byMerchant('Apple'));
    await edit(exec, { id: entryId, expect: now, patch: { kind: 'income', amount: 129 } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ kind: 'income', amount: 129 });
    await edit(exec, { id: entryId, patch: { kind: 'expense', amount: -129 } });
    expect((await open(exec, byEntry(entryId))).now).toEqual(now);
    expect(await auditLedger(exec, 'personal', { checkBalances: true })).toEqual([]);
  });

  // The browser only knows a purchase by its row's id; the ledger links entries.
  // Both ways of making a refund used to store the row's id, which the live ledger
  // refuses (FOREIGN KEY constraint).
  const purchased = async (exec: Exec) => {
    // Not a seeded one: those give the row and its entry the same id.
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', accountId: 'cc', amount: -129, merchant: 'Lens Shop', categoryId: 'shop', date: '2026-05-24', time: '10:00',
    });
    const purchase = await open(exec, byMerchant('Lens Shop'));
    expect(purchase.tx.id).not.toBe(purchase.entryId);
    return purchase;
  };
  const linked = async (exec: Exec, entryId: string) =>
    (await exec('SELECT refunded_entry_id AS id FROM entries WHERE id = ?', [entryId]))[0].id;

  test('income becomes the refund of a purchase, named by its row', async () => {
    const exec = await setup();
    const purchase = await purchased(exec);
    const { entryId } = await open(exec, byMerchant('Acme Payroll'));
    await edit(exec, { id: entryId, patch: { kind: 'refund', refundedTransactionId: purchase.tx.id, category: 'shop' } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ kind: 'refund', refundOf: purchase.tx.id, category: 'shop' });
    expect(await linked(exec, entryId)).toBe(purchase.entryId);
    await edit(exec, { id: entryId, patch: { kind: 'income', refundedTransactionId: null } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ kind: 'income', refundOf: null });
  });

  test('a recorded refund is linked to the purchase its row names', async () => {
    const exec = await setup();
    const purchase = await purchased(exec);
    const { entryId } = await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', accountId: 'cc', amount: 29, merchant: 'Refund · Apple', categoryId: 'shop',
      date: '2026-05-25', time: '10:00', kind: 'refund', refundedTransactionId: purchase.tx.id,
    });
    expect((await open(exec, byEntry(entryId!))).now.refundOf).toBe(purchase.tx.id);
    expect(await linked(exec, entryId!)).toBe(purchase.entryId);
  });
});

describe('the purchase a refund is for', () => {
  const refund = { ledgerId: 'personal', accountId: 'cc', amount: 9, merchant: 'Refund', categoryId: 'shop', date: '2026-05-25', kind: 'refund' };

  test('one deleted meanwhile is refused, so no refund loses its link unnoticed', async () => {
    const exec = await setup();
    const gone = await open(exec, byMerchant('Apple'));
    await applyMutation(exec, 'deleteTransaction', { id: gone.tx.id });
    const before = await everything(exec);
    const error = await applyMutation(exec, 'addTransaction', { ...refund, refundedTransactionId: gone.tx.id }).then(() => null, (e: { code?: string }) => e);
    expect(error?.code).toBe('error.refund.purchaseGone');
    expect(await everything(exec)).toBe(before);
    const { entryId } = await open(exec, byMerchant('Acme Payroll'));
    await refused(exec, { id: entryId, patch: { kind: 'refund', refundedTransactionId: gone.tx.id } }, 'error.refund.purchaseGone');
  });

  test('a transaction can\'t be the refund of itself', async () => {
    const exec = await setup();
    const { entryId, tx } = await open(exec, byMerchant('Apple'));
    for (const id of [entryId, tx.id]) {
      await refused(exec, { id: entryId, patch: { kind: 'refund', amount: 129, refundedTransactionId: id } }, 'error.refund.ofItself');
    }
  });
});

describe('transfers', () => {
  const transfer = async (exec: Exec, args: Record<string, unknown>) => {
    await applyMutation(exec, 'createTransfer', { fromAccountId: 'chk', date: '2026-05-20', time: '10:00', ...args });
    return open(exec, (t) => t.kind === 'transfer' && t.time === '10:00');
  };

  test('one side of a transfer between currencies leaves the other as it is', async () => {
    const exec = await setup();
    const { entryId, now } = await transfer(exec, { toAccountId: 'eur', fromAmount: 110, toAmount: 100 });
    expect(now).toMatchObject({ amount: -110, otherAmount: 100 });
    await edit(exec, { id: entryId, expect: now, transfer: { fromAmount: 120 } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ amount: -120, otherAmount: 100 });
    await edit(exec, { id: entryId, transfer: { toAmount: 105 } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ amount: -120, otherAmount: 105 });
  });

  test('a transfer in one currency has one amount; date, note and status go with it', async () => {
    const exec = await setup();
    const { entryId } = await transfer(exec, { toAccountId: 'sav', fromAmount: 50 });
    await edit(exec, { id: entryId, transfer: { fromAmount: 60, date: '2026-05-21', note: 'Rainy day' }, patch: { status: 'pending' } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({
      amount: -60, otherAmount: 60, date: '2026-05-21', note: 'Rainy day', status: 'pending', kind: 'transfer',
    });
    expect(await auditLedger(exec, 'personal', { checkBalances: true })).toEqual([]);
  });

  test('between ledgers, one amount, a cleared note and confirming reach both halves', async () => {
    const exec = await setup();
    await applyMutation(exec, 'createInterledgerTransfer', {
      fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 100, toAmount: 134.1, date: '2026-05-20', time: '10:00', note: 'Rent', status: 'pending',
    });
    const incoming = await open(exec, (t) => t.kind === 'interledger' && t.amount > 0);
    expect(incoming.now).toMatchObject({ amount: 134.1, otherAmount: -100 });
    await edit(exec, { id: incoming.entryId, expect: incoming.now, transfer: { toAmount: 130, note: null }, patch: { status: 'confirmed' } });
    const now = (await open(exec, byEntry(incoming.entryId))).now;
    expect(now).toMatchObject({ amount: 130, otherAmount: -100, note: '', status: 'confirmed' });
    const partner = await open(exec, (t) => t.kind === 'interledger' && t.amount < 0);
    expect(partner.now).toMatchObject({ amount: -100, otherAmount: 130, note: '', status: 'confirmed' });
    for (const ledger of ['personal', 'family']) expect(await auditLedger(exec, ledger, { checkBalances: true })).toEqual([]);
  });
});

describe('tags, merchant, review, receipts', () => {
  test('tags are added and removed one by one, so one put on elsewhere stays', async () => {
    const exec = await setup();
    const { entryId, tx } = await open(exec, byMerchant('Lyft'));
    expect(tx.tags!.toSorted()).toEqual(['tag-business', 'tag-reimburse']);
    await applyMutation(exec, 'setTransactionTags', { id: tx.id, tagIds: [...tx.tags!, 'tag-tax'] });
    await edit(exec, { id: entryId, newTags: [{ id: 'tag-new', name: 'Taxi' }], removeTagIds: ['tag-business'] });
    expect((await open(exec, byEntry(entryId))).tx.tags!.sort()).toEqual(['tag-new', 'tag-reimburse', 'tag-tax']);
  });

  test('a new tag that exists by name is that tag', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    await edit(exec, { id: entryId, newTags: [{ id: 'tag-new', name: ' tax ' }] });
    const state = await projectState(exec);
    expect(find(state, byEntry(entryId)).tags).toEqual(['tag-tax']);
    expect(state.tags.filter((t) => t.id === 'tag-new')).toEqual([]);
  });

  test('a new merchant is added once, a picked one is verified', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    const save = { id: entryId, patch: { merchant: 'Corner Shop' }, createMerchant: true };
    await edit(exec, save);
    await edit(exec, save); // the retry of a save whose answer got lost
    const { counterparties } = await projectState(exec);
    const added = counterparties.filter((c) => c.name === 'Corner Shop');
    expect(added).toMatchObject([{ verified: false }]);
    expect((await open(exec, byEntry(entryId))).tx.counterpartyId).toBe(added[0].id);
    await edit(exec, { id: entryId, verifyMerchantId: added[0].id });
    expect((await projectState(exec)).counterparties.find((c) => c.id === added[0].id)!.verified).toBe(true);
  });

  test('review and a removed receipt', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    await exec(
      `INSERT INTO entry_attachments (id,entry_id,ledger_id,kind,rel_path,mime_type,byte_size,sha256,created_at,updated_at)
       VALUES ('att','${entryId}','personal','image','attachments/x/att.jpg','image/jpeg',1,'x','2026-05-25','2026-05-25')`,
    );
    await edit(exec, { id: entryId, reviewed: true, removeAttachmentIds: ['att', 'gone-already'] });
    expect((await open(exec, byEntry(entryId))).now.reviewed).toBe(true);
    expect((await projectState(exec)).attachments).toEqual([]);
    await edit(exec, { id: entryId, reviewed: false });
    expect((await open(exec, byEntry(entryId))).now.reviewed).toBe(false);
  });
});

test('a removed receipt\'s file goes once the save is through, and stays when it isn\'t', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-edit-receipt-'));
  const originalDir = process.env.FINCH_DB_DIR;
  process.env.FINCH_DB_DIR = dir;
  try {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    const file = path.join(dir, 'attachments', 'x', 'att.jpg');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'x');
    await exec(
      `INSERT INTO entry_attachments (id,entry_id,ledger_id,kind,rel_path,mime_type,byte_size,sha256,created_at,updated_at)
       VALUES ('att','${entryId}','personal','image','attachments/x/att.jpg','image/jpeg',1,'x','2026-05-25','2026-05-25')`,
    );
    const there = () => fs.access(file).then(() => true, () => false);
    await edit(exec, { id: entryId, removeAttachmentIds: ['att'] });
    expect(await there()).toBe(true); // the write route may still roll back
    await flushAttachmentCleanup(exec);
    expect(await there()).toBe(false);
  } finally {
    if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('all of it or nothing', () => {
  test('a part that is refused takes the others back', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    await refused(exec, {
      id: entryId,
      newTags: [{ id: 'tag-new', name: 'Taxi' }],
      patch: { merchant: 'Corner Shop', amount: -50, note: 'x' },
      createMerchant: true,
      reviewed: true,
      splits: [{ categoryId: 'shop', amount: -10, description: null }, { categoryId: 'enter', amount: -10, description: null }],
    }, 'error.split.sumMismatch');
  });

  test('a value that changed elsewhere stops the save', async () => {
    const exec = await setup();
    const { entryId, now } = await open(exec, byMerchant('Apple'));
    await applyMutation(exec, 'updateTransaction', { id: entryId, patch: { amount: -99 } });
    await refused(exec, { id: entryId, expect: { amount: now.amount }, patch: { amount: -120 } }, 'error.transaction.changedElsewhere');
    // The part of it that did not change saves.
    await edit(exec, { id: entryId, expect: { note: now.note }, patch: { note: 'x' } });
    expect((await open(exec, byEntry(entryId))).now).toMatchObject({ amount: -99, note: 'x' });
  });

  test('one deleted elsewhere is said to be gone', async () => {
    const exec = await setup();
    const { entryId } = await open(exec, byMerchant('Apple'));
    await applyMutation(exec, 'deleteTransaction', { id: entryId });
    await refused(exec, { id: entryId, patch: { note: 'x' } }, 'error.notFound.transaction');
  });

  test('the server and the browser read the same values from every seeded transaction', async () => {
    const exec = await setup();
    const { transactions } = await projectState(exec);
    for (const { entryId } of transactions) {
      const { now } = await open(exec, byEntry(entryId!));
      await edit(exec, { id: entryId!, expect: now });
    }
  });
});

describe('a request that is not understood is refused whole', () => {
  const bad: [string, Record<string, unknown>][] = [
    ['a misspelt key in expect', { expect: { ammount: -1 } }],
    ['expect as text', { expect: 'amount' }],
    ['a wrong type in expect', { expect: { amount: '-129' } }],
    ['an unknown part', { patches: { note: 'x' } }],
    ['an unknown field', { patch: { notes: 'x' } }],
    ['an amount as text', { patch: { amount: '-50' } }],
    ['no amount', { patch: { amount: 0 } }],
    ['a day that does not exist', { patch: { date: '2026-02-30' } }],
    ['a time that does not exist', { patch: { time: '25:00' } }],
    ['a type it can\'t become', { patch: { kind: 'transfer' } }],
    ['new tags that are no list', { newTags: 5 }],
    ['a new tag without a name', { newTags: [{ id: 'tag-x' }] }],
    ['a part of a split without an amount', { splits: [{ categoryId: 'shop' }, { categoryId: 'enter', amount: -1 }] }],
    ['a new merchant that isn\'t named', { createMerchant: true }],
    ['a transfer\'s amount on a purchase', { transfer: { fromAmount: 5 } }],
  ];
  for (const [what, part] of bad) {
    test(what, async () => {
      const exec = await setup();
      const { entryId } = await open(exec, byMerchant('Apple'));
      await refused(exec, { id: entryId, reviewed: true, ...part } as never, 'error.invalidArgs');
    });
  }

  test('no id, or no object at all', async () => {
    const exec = await setup();
    for (const args of [{}, { id: 5 }, []]) await refused(exec, args as never, 'error.invalidArgs');
  });

  test('a purchase\'s fields on a transfer', async () => {
    const exec = await setup();
    await applyMutation(exec, 'createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-05-20', time: '10:00' });
    const { entryId } = await open(exec, (t) => t.kind === 'transfer' && t.time === '10:00');
    for (const part of [{ patch: { amount: -60 } }, { patch: { status: 'pending', note: 'x' } }, { splits: [] }]) {
      await refused(exec, { id: entryId, ...part } as never, 'error.invalidArgs');
    }
  });
});

describe('sending an add again', () => {
  const id = 'e-abc123-0123456789ab';
  const count = async (exec: Exec) => Number((await exec('SELECT COUNT(*) AS n FROM entries'))[0].n);

  for (const [action, args, entries] of [
    ['addTransaction', { ledgerId: 'personal', accountId: 'cc', amount: -5, merchant: 'Kiosk', categoryId: 'food', date: '2026-05-25' }, 1],
    ['addTransaction', { ledgerId: 'personal', accountId: 'cc', amount: -500, currency: 'JPY', merchant: 'Kiosk', categoryId: 'food', date: '2026-05-25' }, 1],
    ['createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 5, date: '2026-05-25' }, 1],
    ['createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 5, date: '2026-05-25' }, 2],
  ] as const) {
    test(`${action}${'currency' in args ? ' in another currency' : ''} with the same id books it once`, async () => {
      const exec = await setup();
      const before = await count(exec);
      // No time, so the duplicate check does not catch it either.
      await applyMutation(exec, action, { ...args, id });
      await applyMutation(exec, action, { ...args, id });
      expect(await count(exec)).toBe(before + entries);
      expect((await exec('SELECT 1 FROM entries WHERE id = ?', [id])).length).toBe(1);
    });
  }

  const purchase = {
    id, ledgerId: 'personal', accountId: 'cc', amount: -5, merchant: 'Kiosk', categoryId: 'food', date: '2026-05-25', time: '10:00', note: 'Gum',
  };
  const transfer = { id, fromAccountId: 'chk', toAccountId: 'eur', fromAmount: 110, toAmount: 100, date: '2026-05-25', time: '10:00', note: 'Trip' };
  const between = { ...transfer, toAccountId: 'f-dbs' };
  for (const [action, add, changes] of [
    ['addTransaction', purchase, {
      accountId: 'chk', amount: -6, currency: 'JPY', merchant: 'Shop', categoryId: 'enter', date: '2026-05-24', time: '11:00', note: 'Mints', kind: 'income',
    }],
    ['createTransfer', transfer, { fromAccountId: 'sav', toAccountId: 'sav', fromAmount: 111, toAmount: 101, date: '2026-05-24', time: '11:00', note: 'x' }],
    ['createInterledgerTransfer', between, { fromAccountId: 'sav', toAccountId: 'f-visa', fromAmount: 111, toAmount: 101, date: '2026-05-24', time: '11:00', note: 'x' }],
  ] as const) {
    test(`${action} sent again with anything changed is refused, not answered as if that had been booked`, async () => {
      const exec = await setup();
      await applyMutation(exec, action, add);
      const before = await everything(exec);
      for (const [key, value] of Object.entries(changes)) {
        const error = await applyMutation(exec, action, { ...add, [key]: value }).then(() => null, (e: { code?: string }) => e);
        expect({ key, code: error?.code }).toEqual({ key, code: 'error.transaction.savedBefore' });
      }
      await applyMutation(exec, action, { ...add }); // unchanged, it is that one
      expect(await everything(exec)).toBe(before);
    });
  }

  test('what a rule made of it on the way in is not a change', async () => {
    const exec = await setup();
    await applyMutation(exec, 'createRule', {
      ledgerId: 'personal', condition: { field: 'merchant', op: 'contains', value: 'kiosk' },
      actions: [{ type: 'set_category', categoryId: 'enter' }, { type: 'set_merchant', merchant: 'Corner Kiosk' }],
    });
    await applyMutation(exec, 'addTransaction', purchase);
    expect((await open(exec, byEntry(id))).now).toMatchObject({ merchant: 'Corner Kiosk', category: 'enter' });
    await applyMutation(exec, 'addTransaction', purchase);
  });

  test('an id that is not one of ours is refused: it would name a folder', async () => {
    const exec = await setup();
    const error = await applyMutation(exec, 'addTransaction', {
      id: '../../x', ledgerId: 'personal', accountId: 'cc', amount: -5, merchant: 'Kiosk', date: '2026-05-25',
    }).then(() => null, (e: { code?: string }) => e);
    expect(error?.code).toBe('error.invalidArgs');
  });
});
