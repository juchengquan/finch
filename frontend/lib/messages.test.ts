// The two languages say the same things, in one voice.

import { expect, test } from 'bun:test';
import { ACCOUNT_TYPE_VALUES } from '@/shared/account-types';
import en from '@/shared/messages/en.json';
import zh from '@/shared/messages/zh-CN.json';

type Catalog = { [key: string]: string | Catalog };
const texts = (catalog: Catalog, at = ''): [string, string][] =>
  Object.entries(catalog).flatMap(([key, text]) => (typeof text === 'string' ? [[at + key, text] as [string, string]] : texts(text, `${at}${key}.`)));

test('English and Chinese have the same keys', () => {
  const keys = (catalog: Catalog) => texts(catalog).map(([key]) => key).sort();
  expect(keys(zh)).toEqual(keys(en));
});

test('every account type has a name in both', () => {
  for (const { accounts } of [en, zh]) expect(Object.keys(accounts.types).sort()).toEqual([...ACCOUNT_TYPE_VALUES].sort());
  expect(zh.accounts.types.savings).toBe('储蓄');
});

test('Chinese says 你, and calls a scheduled item 计划项', () => {
  expect(texts(zh).filter(([, text]) => /您|定期项目/.test(text))).toEqual([]);
});
