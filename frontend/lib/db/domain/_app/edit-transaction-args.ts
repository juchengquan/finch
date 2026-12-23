// Reads an `editTransaction` request strictly. It is refused whole when anything in it
// isn't understood: a part that was skipped would be answered as saved, and a misspelt
// `expect` would check nothing.

import type { TransactionEdit } from '@/shared/types/transactions';
import { I18nError } from '@/shared/i18n-error';

type Check = (value: unknown) => boolean;

const text: Check = (v) => typeof v === 'string';
const filled: Check = (v) => typeof v === 'string' && v.trim() !== '';
const flag: Check = (v) => typeof v === 'boolean';
const number: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const nonZero: Check = (v) => number(v) && v !== 0;
const positive: Check = (v) => number(v) && (v as number) > 0;
const day: Check = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};
const time: Check = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v);
const oneOf = (...values: string[]): Check => (v) => values.includes(v as string);
const orNull = (check: Check): Check => (v) => v === null || check(v);
const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.every(check);

type Shape = Record<string, Check>;
/** An object with no other keys than these. Every key is optional unless `required`. */
const object = (shape: Shape, required: readonly string[] = []): Check => (v) => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const given = Object.entries(v).filter(([, value]) => value !== undefined);
  return given.every(([key, value]) => Object.hasOwn(shape, key) && shape[key](value))
    && required.every((key) => given.some(([k]) => k === key));
};

const STATUS = oneOf('pending', 'confirmed');

const PARTS: Shape = {
  id: filled,
  expect: object({
    kind: text, merchant: text, account: text, amount: number, currency: text, otherAmount: orNull(number), date: text,
    time: text, note: text, status: STATUS, category: orNull(text), splits: text, refundOf: orNull(text), reviewed: flag,
  }),
  patch: object({
    kind: oneOf('expense', 'income', 'refund'), merchant: filled, account: filled, amount: nonZero, currency: filled, date: day,
    time: orNull(time), note: orNull(text), status: STATUS, category: orNull(filled), refundedTransactionId: orNull(filled),
  }),
  transfer: object({ fromAmount: positive, toAmount: positive, date: day, time: orNull(time), note: orNull(text) }),
  splits: listOf(object({ categoryId: orNull(filled), amount: nonZero, description: orNull(text) }, ['categoryId', 'amount'])),
  createMerchant: flag,
  verifyMerchantId: filled,
  newTags: listOf(object({ id: filled, name: filled }, ['id', 'name'])),
  addTagIds: listOf(filled),
  removeTagIds: listOf(filled),
  reviewed: flag,
  removeAttachmentIds: listOf(filled),
};

const refuse = (what: string): never => {
  throw new I18nError('error.invalidArgs', {}, `Invalid editTransaction request: ${what}`);
};

export function readEdit(args: unknown): TransactionEdit {
  if (!object(PARTS, ['id'])(args)) {
    const parts = typeof args === 'object' && args !== null && !Array.isArray(args) ? args : {};
    const bad = Object.entries(parts).filter(([k, v]) => v !== undefined && !(Object.hasOwn(PARTS, k) && PARTS[k](v))).map(([k]) => k);
    refuse(bad.join(', ') || 'id');
  }
  const edit = args as TransactionEdit;
  if (edit.createMerchant && edit.patch?.merchant === undefined) refuse('createMerchant without a merchant');
  return edit;
}

/** The parts have to be ones this kind of transaction has. */
export function checkEditFits(edit: TransactionEdit, kind: string): void {
  const moves = kind === 'transfer' || kind === 'interledger';
  if (!moves && edit.transfer !== undefined) refuse(`transfer, on ${kind}`);
  if (!moves) return;
  const other = Object.entries(edit.patch ?? {}).filter(([k, v]) => k !== 'status' && v !== undefined).map(([k]) => `patch.${k}`);
  if (edit.splits !== undefined) other.push('splits');
  if (edit.verifyMerchantId !== undefined) other.push('verifyMerchantId');
  if (other.length > 0) refuse(`${other.join(', ')}, on a transfer`);
}
