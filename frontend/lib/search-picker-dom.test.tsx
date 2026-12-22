// The searchable pickers: keyboard, tree, names for a screen reader.

import { expect, test } from 'bun:test';
import * as React from 'react';
import { AccountRow, CategoryRow } from '@/components/form-pickers';
import { SearchPicker, type PickerOption } from '@/components/ui/search-picker';
import { categoryOptions } from './category-options';
import { setupDom } from './dom.fixtures';

const dom = setupDom();

const box = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
const options = () => [...document.querySelectorAll('[role="option"]')];
const active = () => document.getElementById(box().getAttribute('aria-activedescendant') ?? '')?.textContent;

const FRUIT: PickerOption[] = ['Apple', 'Banana', 'Cherry'].map((label) => ({ id: label.toLowerCase(), label }));

function Fruit({ selected, onPick, onCreate }: { selected: string | null | string[]; onPick: (id: string) => void; onCreate?: (name: string) => void }) {
  const [open, setOpen] = React.useState(true);
  return (
    <SearchPicker
      open={open} onOpenChange={setOpen} title="Fruit" searchLabel="Search fruit" options={FRUIT} selected={selected} onPick={onPick}
      create={onCreate && { label: (n) => `Add ${n}`, onCreate }}
    />
  );
}

test('arrows move, Enter picks and closes, and the picked one is where it starts', async () => {
  dom.setStore();
  const picked: string[] = [];
  await dom.render(<Fruit selected="banana" onPick={(id) => picked.push(id)} />);
  expect(document.activeElement === box()).toBe(true);
  expect(active()).toBe('Banana');
  expect(options().map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
  await dom.key('ArrowDown', box());
  expect(active()).toBe('Cherry');
  await dom.key('ArrowDown', box()); // the end: stays
  await dom.key('Home', box());
  expect(active()).toBe('Apple');
  await dom.key('Enter', box());
  expect(picked).toEqual(['apple']);
  expect(document.querySelectorAll('[role="combobox"]:not([data-closed] *)')).toHaveLength(0);
});

test('typing narrows it and starts at the first match; a new name can be added', async () => {
  dom.setStore();
  const made: string[] = [];
  await dom.render(<Fruit selected={null} onPick={() => {}} onCreate={(n) => made.push(n)} />);
  await dom.type(box(), 'an');
  expect(options().map((o) => o.textContent)).toEqual(['Banana', 'Add an']);
  await dom.type(box(), 'banana'); // that name exists
  expect(options().map((o) => o.textContent)).toEqual(['Banana']);
  await dom.type(box(), ' Kiwi ');
  expect(active()).toBe('Add Kiwi');
  await dom.key('Enter', box());
  expect(made).toEqual(['Kiwi']);
});

test('where several can be picked it stays open', async () => {
  dom.setStore();
  const picked: string[] = [];
  await dom.render(<Fruit selected={['apple']} onPick={(id) => picked.push(id)} />);
  expect(document.querySelector('[role="listbox"]')!.getAttribute('aria-multiselectable')).toBe('true');
  await dom.key('Enter', box());
  await dom.click(options()[2]);
  expect(picked).toEqual(['apple', 'cherry']);
  expect(box()).toBeTruthy();
});

const category = (id: string, over: Record<string, unknown> = {}) => ({
  id, ledgerId: 'personal', parentId: null, name: id, type: 'expense', icon: null, color: null, ...over,
});

test('categories are a tree, the type being filed first, and none can be chosen', async () => {
  dom.setStore({ categories: [
    category('Food', { icon: 'cart', color: '#31a773' }), category('Salary', { type: 'income' }), category('Rent'),
    category('Coffee', { parentId: 'Food' }), category('Elsewhere', { ledgerId: 'other' }),
  ] });
  const picked: (string | null)[] = [];
  const el = await dom.render(<CategoryRow ledgerId="personal" income={false} value="Coffee" onChange={(id) => picked.push(id)} allowNone />);
  expect(el.textContent).toContain('Food › Coffee');
  await dom.click(el.querySelector('button')!);
  expect(options().map((o) => o.textContent)).toEqual(['Uncategorized', 'Food', 'Coffee', 'Rent', 'Salary']);
  expect(document.querySelector('[role="listbox"]')!.textContent).toMatch(/Spending.*Food.*Income.*Salary/);
  // Found by its parent's name too, and then it says where it is.
  await dom.type(box(), 'food');
  expect(options().map((o) => o.textContent)).toEqual(['Food', 'CoffeeFood › Coffee']);
  await dom.type(box(), 'uncat');
  await dom.key('Enter', box());
  expect(picked).toEqual([null]);
});

test('a category whose parent is missing stands alone; a child takes its parent\'s look', () => {
  const list = categoryOptions([category('Orphan', { parentId: 'gone' }), category('Food', { color: '#123456' }), category('Tea', { parentId: 'Food' })], 'personal', false);
  expect(list.map((c) => [c.id, c.depth, c.color === '#123456'])).toEqual([['Orphan', 0, false], ['Food', 0, true], ['Tea', 1, true]]);
});

test('an archived account is offered only where it is already in use', async () => {
  const account = (id: string, isActive: boolean) => ({
    id, ledgerId: 'personal', name: id, currency: 'USD', type: 'savings', color: null, groupId: null, balance: 0,
    openingBalance: 0, openingBalanceBase: 0, isActive, includeInNetWorth: 1, sortOrder: 0,
  });
  for (const [value, offered] of [['Main', ['Main']], ['Old', ['Main', 'Old']]] as const) {
    dom.setStore({ accounts: [account('Main', true), account('Old', false)] });
    const el = await dom.render(<AccountRow ledgerId="personal" value={value} onChange={() => {}} />);
    await dom.click(el.querySelector('button')!);
    expect(options().map((o) => o.textContent!.replace(/Archived|USD/g, ''))).toEqual([...offered]);
  }
});
