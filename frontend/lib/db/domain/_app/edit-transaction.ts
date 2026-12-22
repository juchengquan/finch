// One save of the transaction view (#1038): everything the view can change,
// written together or not at all. The web's own action, composed of the existing
// ones, so each keeps its rules; the native app has its own (`saveTransaction`).
//
// It also refuses to write over a change made somewhere else: `expect` holds the
// values the user was looking at, and any that differ now stop the whole save.

import type { Exec } from '../../core/repo';
import type { MutationOutcome } from '../../core/locked-entries';
import type { Args } from '../_args';
import type { TransactionPatch } from '../transactions/types';
import { interledgerPair, resolveEntryRef } from '../../core/entries';
import { getTransaction } from '../transactions/queries';
import { deleteAttachment, getAttachmentFile } from '../attachments/queries';
import { handlers as transactions } from '../transactions/mutations';
import { handlers as transfers } from '../transfers/mutations';
import { handlers as tags } from '../tags/mutations';
import { deferAttachmentCleanup } from '../_shared/attachment-cleanup';
import { keepPickedMerchant } from '../_shared/picked-merchant';
import { I18nError } from '@/lib/i18n-error';
import type { Tx } from '@/lib/store';
import { checkEditFits, readEdit } from './edit-transaction-args';
import { changedKeys, txSnapshot, type TxSnapshot } from '@/lib/transaction-snapshot';

const notFound = () => new I18nError('error.notFound.transaction', {}, 'Transaction not found');

/** The transaction as the app shows it (projectState), with a transfer's other side.
 *  Of a transfer's two legs it is the outgoing one, as in the view. */
async function load(exec: Exec, id: string): Promise<{ entryId: string; tx: Tx; other: Tx | null; now: TxSnapshot }> {
  const ref = await resolveEntryRef(exec, id);
  if (!ref) throw notFound();
  const { entryId } = ref;
  const legsOf = async (entry: string) =>
    (await exec(
      'SELECT id, amount FROM postings WHERE entry_id = ? AND account_id IS NOT NULL ORDER BY sort_order',
      [entry],
    )).map((r) => ({ id: String(r.id), amount: Number(r.amount) }));
  const shown = async (postingId: string | undefined) => (postingId ? getTransaction(exec, postingId) : null);

  const legs = await legsOf(entryId);
  const out = legs.find((l) => l.amount < 0);
  const tx = await shown(ref.postingId ?? legs[0]?.id);
  if (!tx) throw notFound();
  let main = tx;
  let other: Tx | null = null;
  if (tx.kind === 'transfer') {
    main = (await shown(out?.id)) ?? tx;
    other = await shown(legs.find((l) => l.id !== main.id)?.id);
  } else if (tx.kind === 'interledger') {
    const partner = (await interledgerPair(exec, entryId)).find((e) => e !== entryId);
    if (partner) other = await shown((await legsOf(partner))[0]?.id);
  }

  // Two values the projection fills in itself: the merchant's name from the
  // catalog, and the refunded purchase as the id of its row.
  if (main.counterpartyId) {
    const [cp] = await exec('SELECT name FROM counterparties WHERE id = ?', [main.counterpartyId]);
    if (cp) main.merchant = String(cp.name);
  }
  const [entry] = await exec('SELECT refunded_entry_id AS r FROM entries WHERE id = ?', [entryId]);
  if (entry?.r != null) main.refundedTransactionId = (await legsOf(String(entry.r)))[0]?.id;

  return { entryId, tx: main, other, now: txSnapshot(main, other) };
}

/** The money of a patch, said in full. The view sends only what changed, and an
 *  amount is in the transaction's own currency; `updateTransaction` reads an
 *  amount without a currency as the account's, and an account without an amount
 *  as the same number in the new account's currency. */
async function withFullMoney(exec: Exec, patch: TransactionPatch, now: TxSnapshot): Promise<TransactionPatch> {
  const currencyOf = async (id: string) =>
    String((await exec('SELECT currency FROM accounts WHERE id = ?', [id]))[0]?.currency ?? '');
  if (patch.account === undefined || patch.account === now.account) {
    return patch.amount !== undefined && patch.currency === undefined ? { ...patch, currency: now.currency } : patch;
  }
  const to = await currencyOf(patch.account);
  if (patch.amount !== undefined) return { ...patch, currency: patch.currency ?? to };
  // Between accounts of one currency the booked amount and what was typed stay.
  return to === (await currencyOf(now.account)) ? patch : { ...patch, amount: now.amount, currency: now.currency };
}

async function write(exec: Exec, request: Args['editTransaction']): Promise<MutationOutcome> {
  const args = readEdit(request);
  const { entryId, tx, other, now } = await load(exec, args.id);
  checkEditFits(args, now.kind);
  if (changedKeys(args.expect ?? {}, now).length > 0) {
    throw new I18nError(
      'error.transaction.changedElsewhere',
      {},
      'This transaction was changed somewhere else in the meantime. Nothing was saved.',
    );
  }
  const ledgerId = String(tx.ledgerId);

  // Tags first, so rules that run on an edit see them, and only the ones that
  // were added or removed: tags put on somewhere else stay.
  const addTagIds = [...(args.addTagIds ?? [])];
  for (const tag of args.newTags ?? []) {
    const [had] = await exec(
      'SELECT id FROM tags WHERE id = ? OR (ledger_id = ? AND name = ? COLLATE NOCASE) LIMIT 1',
      [tag.id, ledgerId, tag.name.trim()],
    );
    if (!had) await tags.createTag(exec, { id: tag.id, ledgerId, name: tag.name });
    addTagIds.push(had ? String(had.id) : tag.id);
  }
  if (addTagIds.length > 0 || args.removeTagIds?.length) {
    const gone = new Set(args.removeTagIds ?? []);
    const kept = (tx.tags ?? []).filter((id) => !gone.has(id));
    await transactions.setTransactionTags(exec, { id: entryId, tagIds: [...new Set([...kept, ...addTagIds])] });
  }

  const patch = args.patch ?? {};
  await keepPickedMerchant(exec, patch.merchant, args);

  // A split owns its categories, so it is taken off before a category is set,
  // and put on after the amount it has to add up to.
  const splits = args.splits;
  if (splits?.length === 0) await transactions.setTransactionSplits(exec, { id: entryId, splits: [] });

  if (now.kind === 'transfer' || now.kind === 'interledger') {
    const { fromAmount, toAmount, ...rest } = args.transfer ?? {};
    const outgoing = now.amount < 0;
    // One side typed: the other stays what the user saw, instead of following the
    // rate. Within one ledger and currency there is only one amount.
    const oneAmount = now.kind === 'transfer' && other?.currency === tx.currency;
    const both = now.otherAmount === null || oneAmount
      ? {}
      : { fromAmount: Math.abs(outgoing ? now.amount : now.otherAmount), toAmount: Math.abs(outgoing ? now.otherAmount : now.amount) };
    const amounts = fromAmount === undefined && toAmount === undefined
      ? {}
      : { fromAmount: fromAmount ?? both.fromAmount, toAmount: toAmount ?? both.toAmount };
    if (args.transfer) {
      if (now.kind === 'transfer') {
        await transfers.updateTransfer(exec, { id: entryId, patch: { ...rest, ...amounts } });
      } else {
        const { date, time, note } = rest;
        await transfers.updateInterledgerTransfer(exec, {
          id: entryId,
          patch: { ...amounts, date, time: time ?? undefined, note: note === null ? '' : note },
        });
      }
    }
    if (patch.status === 'confirmed' && now.kind === 'interledger') {
      await transactions.confirmTransaction(exec, { id: entryId });
    } else if (patch.status !== undefined) {
      await transactions.updateTransaction(exec, { id: entryId, patch: { status: patch.status } });
    }
  } else if (Object.keys(patch).length > 0) {
    await transactions.updateTransaction(exec, { id: entryId, patch: await withFullMoney(exec, patch, now) });
  }

  if (splits?.length) await transactions.setTransactionSplits(exec, { id: entryId, splits });
  if (args.reviewed !== undefined) await transactions.setReviewed(exec, { id: entryId, reviewed: args.reviewed });

  for (const id of args.removeAttachmentIds ?? []) {
    const row = await getAttachmentFile(exec, id);
    if (!row) continue;
    await deleteAttachment(exec, id);
    deferAttachmentCleanup(exec, [row.relPath]);
  }
  return { skippedLocked: 0, entryId };
}

export async function editTransaction(exec: Exec, args: Args['editTransaction']): Promise<MutationOutcome> {
  // All or nothing on its own, not only inside the write route's transaction.
  await exec('SAVEPOINT edit_transaction');
  try {
    const outcome = await write(exec, args);
    await exec('RELEASE edit_transaction');
    return outcome;
  } catch (err) {
    await exec('ROLLBACK TO edit_transaction');
    await exec('RELEASE edit_transaction');
    throw err;
  }
}
