// The shared pieces of the interface as they are used: the "Are you sure?" question, the
// short list, the phone's drawer and the tick list.

import { afterEach, expect, test } from 'bun:test';
import * as React from 'react';
import { CheckList } from '@/components/ui/check-list';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Drawer } from '@/components/ui/drawer';
import { MergeDialog } from '@/components/merge-dialog';
import { RuleBuilderDialog } from '@/components/rule-builder-dialog';
import en from '@/shared/messages/en.json';
import zh from '@/shared/messages/zh-CN.json';
import { OptionSelect } from '@/components/ui/option-select';
import { SearchPicker } from '@/components/ui/search-picker';
import { setupDom } from './dom.fixtures';

const dom = setupDom();
const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;

const visible = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => !el.closest('[data-closed], [data-ending-style]'));
const buttonIn = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!;

/** happy-dom has no `matchMedia` of its own that the tests could widen. */
const wide = (on: boolean) => Object.defineProperty(window, 'matchMedia', {
  configurable: true, value: (query: string) => ({ matches: query.includes('min-width') === on, addEventListener() {}, removeEventListener() {} }),
});
afterEach(() => wide(false));

// --- "Are you sure?" -----------------------------------------------------------------

const question = () => visible('[role="alertdialog"]')[0];

function Asks({ log, ...props }: { log: string[] } & Partial<React.ComponentProps<typeof ConfirmDialog>>) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>ask</button>
      <ConfirmDialog
        open={open} onOpenChange={(o) => { log.push(o ? 'open' : 'close'); setOpen(o); }}
        title="Delete it?" description="It is gone then." confirmLabel="Delete"
        onConfirm={() => { log.push('confirm'); setOpen(false); }}
        {...props}
      />
    </>
  );
}
const ask = async (props: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) => {
  dom.setStore();
  const log: string[] = [];
  const el = await dom.render(<Asks log={log} {...props} />);
  await dom.press(el.querySelector('button')!);
  return log;
};

test('a question is an alertdialog that says what it asks, and starts on the button that changes nothing', async () => {
  await ask();
  const named = (attr: string) => document.getElementById(question().getAttribute(attr)!)!.textContent;
  expect(named('aria-labelledby')).toBe('Delete it?');
  expect(named('aria-describedby')).toBe('It is gone then.');
  expect(document.activeElement!.textContent).toBe('Cancel');
});

test('a press beside a question does nothing; Escape and Cancel close it without doing the thing', async () => {
  const log = await ask();
  await dom.press(document.querySelector('[data-slot="dialog-overlay"]')!);
  expect(question()).toBeTruthy();
  expect(log).toEqual([]);
  await dom.key('Escape');
  expect(question()).toBeUndefined();
  expect(log).toEqual(['close']);
  await dom.press(document.querySelector('button')!);
  await dom.press(buttonIn(question(), 'Cancel'));
  expect(question()).toBeUndefined();
  expect(log).toEqual(['close', 'close']);
});

test('while it is being done a question can’t be answered again or closed', async () => {
  const log = await ask({ busy: true });
  expect(buttonIn(question(), 'Delete').disabled).toBe(true);
  expect(buttonIn(question(), 'Cancel').disabled).toBe(true);
  await dom.key('Escape');
  await dom.press(buttonIn(question(), 'Delete'));
  expect(question()).toBeTruthy();
  expect(log).toEqual([]);
});

test('while it waits a question keeps its button, which does nothing yet', async () => {
  const log = await ask({ waiting: true });
  const confirm = buttonIn(question(), 'Delete');
  expect(confirm.disabled).toBe(false);
  expect(confirm.getAttribute('aria-disabled')).toBe('true');
  await dom.press(confirm);
  expect(log).toEqual([]);
  await dom.key('Escape');
  expect(log).toEqual(['close']);
});

test('an Enter still held down doesn’t answer', async () => {
  await ask();
  const down = (repeat: boolean) => {
    const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat });
    buttonIn(question(), 'Delete').dispatchEvent(event);
    return event.defaultPrevented; // the browser presses the button unless this is so
  };
  await act(() => {
    expect(down(true)).toBe(true);
    expect(down(false)).toBe(false);
  });
});

test('afterwards the focus goes to the very place that was named, not to the first button in it', async () => {
  dom.setStore();
  function Page() {
    const [open, setOpen] = React.useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>ask</button>
        <div data-home tabIndex={-1}><button type="button">something else</button></div>
        <ConfirmDialog
          open={open} onOpenChange={setOpen} title="Delete it?" confirmLabel="Delete" onConfirm={() => setOpen(false)}
          finalFocus={() => document.querySelector<HTMLElement>('[data-home]')}
        />
      </>
    );
  }
  const el = await dom.render(<Page />);
  await dom.press(el.querySelector('button')!);
  await dom.press(buttonIn(question(), 'Delete'));
  expect(document.activeElement!.hasAttribute('data-home')).toBe(true);
});

// --- A short list ----------------------------------------------------------------------

const FRUIT = [{ id: 'a', label: 'Apple' }, { id: 'b', label: 'Banana' }];
const choose = async (label: string) => {
  const option = [...document.querySelectorAll('[role="option"]')].findLast((o) => o.textContent === label)!;
  // A Select only takes a press that starts on the option.
  await act(() => { option.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })); });
  await dom.click(option);
};

test('a short list says its placeholder while nothing is picked, then the option’s label or what it is told to', async () => {
  dom.setStore();
  const picked: string[] = [];
  function Pick({ shown }: { shown?: string }) {
    const [value, setValue] = React.useState('');
    return <OptionSelect aria-label="Fruit" placeholder="Pick one" value={value} onChange={(v) => { picked.push(v); setValue(v); }} options={FRUIT} shown={shown} />;
  }
  const el = await dom.render(<Pick />);
  const box = () => el.querySelector('[role="combobox"]')!;
  expect(box().getAttribute('aria-label')).toBe('Fruit');
  expect(box().textContent).toBe('Pick one');
  await dom.click(box());
  await choose('Banana');
  expect(picked).toEqual(['b']);
  expect(box().textContent).toBe('Banana');
  await dom.rerender(<Pick shown="B." />);
  expect(box().textContent).toBe('B.');
});

test('plain strings name themselves, and a list that can’t be used doesn’t open', async () => {
  dom.setStore();
  const el = await dom.render(<OptionSelect disabled value="USD" onChange={() => {}} options={['USD', 'EUR']} />);
  expect(el.querySelector('[role="combobox"]')!.textContent).toBe('USD');
  await dom.click(el.querySelector('[role="combobox"]')!);
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);
});

// --- A phone's drawer --------------------------------------------------------------------

function Shows({ log }: { log: boolean[] }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>show</button>
      <Drawer open={open} onOpenChange={(o) => { log.push(o); setOpen(o); }} title="Fruit"><p>Apple</p></Drawer>
    </>
  );
}

test('a drawer is a named dialog, and ✕, Escape and a press on the dimmed page close it', async () => {
  dom.setStore();
  const log: boolean[] = [];
  const el = await dom.render(<Shows log={log} />);
  const drawer = () => visible('[data-slot="drawer"]')[0];
  const close = [
    () => dom.press(buttonIn(drawer(), 'Close')),
    () => dom.key('Escape'),
    () => dom.press(document.querySelector('[data-slot="drawer-overlay"]')!),
  ];
  for (const [i, away] of close.entries()) {
    await dom.press(el.querySelector('button')!);
    expect(drawer().getAttribute('role')).toBe('dialog');
    expect(document.getElementById(drawer().getAttribute('aria-labelledby')!)!.textContent).toBe('Fruit');
    await away();
    expect([i, visible('[data-slot="drawer"]').length]).toEqual([i, 0]);
  }
  expect(log).toEqual([false, false, false]);
});

function Picks({ picked }: { picked: string[] }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>pick</button>
      <SearchPicker open={open} onOpenChange={setOpen} title="Fruit" searchLabel="Search fruit" options={FRUIT} selected="a" onPick={(id) => picked.push(id)} />
    </>
  );
}

test('a picker is a drawer on a phone and a dialog on a wide screen, and starts afresh each time', async () => {
  for (const isWide of [false, true]) {
    wide(isWide);
    dom.setStore();
    const picked: string[] = [];
    const el = await dom.render(<Picks picked={picked} />);
    const box = () => visible('[role="combobox"]')[0];
    await dom.press(el.querySelector('button')!);
    expect(visible('[data-slot="drawer"]')).toHaveLength(isWide ? 0 : 1);
    expect(visible('[data-slot="dialog-content"]')).toHaveLength(isWide ? 1 : 0);
    await dom.type(box(), 'ban');
    expect(visible('[role="option"]').map((o) => o.textContent)).toEqual(['Banana']);
    await dom.press(visible('[role="option"]')[0]);
    expect(picked).toEqual(['b']);
    expect(box()).toBeUndefined();
    await dom.press(el.querySelector('button')!);
    expect(visible('[role="option"]')).toHaveLength(2);
  }
});

// --- Ticking rows ---------------------------------------------------------------------------

test('a tick list: the words tick the box, and one that can’t be ticked stays as it is', async () => {
  dom.setStore();
  const toggled: string[] = [];
  const items = [{ id: 'a', label: 'Apple', hint: 'Fruit' }, { id: 'b', label: 'Beet' }, { id: 'c', label: 'Corn' }];
  const el = await dom.render(<CheckList label="Food" items={items} checked={new Set(['a'])} onToggle={(id) => toggled.push(id)} isDisabled={(id) => id === 'c'} />);
  expect(el.querySelector('[role="group"]')!.getAttribute('aria-label')).toBe('Food');
  const boxes = [...el.querySelectorAll('[role="checkbox"]')];
  expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  expect(boxes[2].getAttribute('aria-disabled')).toBe('true');
  const words = (name: string) => [...el.querySelectorAll('label span')].find((s) => s.textContent === name)!;
  await dom.click(words('Beet'));
  await dom.click(words('Corn'));
  expect(toggled).toEqual(['b']);
  expect((await dom.render(<CheckList label="Food" items={[]} checked={new Set()} onToggle={() => {}} emptyText="Nothing here" />)).textContent).toBe('Nothing here');
});

// --- A menu that shows what is on ---------------------------------------------------------------

test('a menu ticks what is on, with something that has a size', async () => {
  dom.setStore();
  const { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } = await import('@/components/ui/dropdown-menu');
  const el = await dom.render(
    <DropdownMenu>
      <DropdownMenuTrigger>sort</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuCheckboxItem checked>Newest</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={false}>Oldest</DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  await dom.click(el.querySelector('button')!);
  // An empty inline span was there before, and nobody could see it.
  expect([...document.querySelectorAll('[role="menuitemcheckbox"]')].map((i) => [i.textContent, i.querySelectorAll('svg').length])).toEqual([['Newest', 1], ['Oldest', 0]]);
});

// --- Merging -------------------------------------------------------------------------

/** The merge dialog with nothing ticked, from the page's own menu. */
async function openMerge(page: HTMLElement, item: string) {
  for (const trigger of page.querySelectorAll('[aria-haspopup="menu"]')) {
    await dom.click(trigger);
    const found = visible('[role^="menuitem"]').find((i) => i.textContent === item);
    if (found) return dom.click(found);
    await dom.key('Escape');
  }
  throw new Error(`no "${item}"`);
}

/** What "Into" says when it is no list to choose from. */
const mergeHint = () => visible('[role="dialog"] .border-dashed').map((el) => el.textContent);

for (const [kind, path, menu] of [
  ['categories', '/categories', en.categories.merge], ['merchants', '/merchants', en.merchants.merge], ['tags', '/tags', en.tags.merge],
] as const) {
  test(`merging ${kind}: it asks what to merge first, and only then says when there is nothing to merge into`, async () => {
    const one = { id: 'only', ledgerId: 'personal', name: 'Only', color: null };
    dom.setStore({
      tags: [one], counterparties: [{ id: 'only', name: 'Only', verified: true }],
      categories: [{ ...one, parentId: null, type: 'expense', icon: null }],
    });
    const { default: Page } = await ({
      categories: () => import('@/app/(main)/categories/page'), merchants: () => import('@/app/(main)/merchants/page'), tags: () => import('@/app/(main)/tags/page'),
    })[kind]();
    const el = await dom.render(<Page />, { pathname: path });
    await openMerge(el, menu.menu);
    expect(mergeHint()).toEqual([en.common.mergePickFirst]);
    await dom.click(visible('[role="dialog"] label span').find((words) => words.textContent === 'Only')!);
    expect(visible('[role="dialog"] [role="checkbox"]')[0].getAttribute('aria-checked')).toBe('true');
    expect(mergeHint()).toEqual([menu.noTargets]);
  });
}

test('merging: with something ticked and somewhere to go, there is a list', async () => {
  dom.setStore();
  const items = [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }];
  await dom.render(
    <MergeDialog open onOpenChange={() => {}} items={items} initialSourceIds={['a']} multi title="Merge" sourceLabel="These" targetLabel="Into"
      noTargetsHint="none" confirmLabel="Merge" targetOptions={(ids) => items.filter((i) => !ids.includes(i.id))} onConfirm={() => {}} />,
  );
  expect(mergeHint()).toEqual([]);
  expect(visible('[role="dialog"] [role="combobox"]')).toHaveLength(1);
});

// --- The rule builder ----------------------------------------------------------------

test('every short list of the rule builder says what it is for', async () => {
  dom.setStore({ rules: [], tags: [{ id: 'a', ledgerId: 'personal', name: 'Alpha', color: null }] });
  const leaves = [
    { field: 'merchant', op: 'is', value: 'x' }, { field: 'amount', op: 'lt', value: 1 }, { field: 'account_id', op: 'is', value: 'chk' },
    { field: 'category_id', op: 'is', value: 'food' }, { field: 'counterparty_id', op: 'is', value: '' }, { field: 'date_dom', op: 'eq', value: 1 },
    { field: 'kind', op: 'is', value: 'expense' }, { field: 'tag_id', op: 'has', value: 'a' },
  ];
  const actions = [
    { type: 'set_category', categoryId: 'food' }, { type: 'set_counterparty', counterpartyId: '' }, { type: 'set_kind', kind: 'expense' },
    { type: 'add_tag', tagId: 'a' }, { type: 'remove_tag', tagId: 'a' }, { type: 'split', splits: [{ categoryId: 'food', fraction: 1 }] },
  ];
  await dom.render(<RuleBuilderDialog rule={null} open onClose={() => {}} prefill={{ name: 'All', leaves, actions } as never} />);
  const { fields, fieldLabels: l } = en.ruleBuilder;
  expect(visible('[role="dialog"] [role="combobox"]').map((b) => b.getAttribute('aria-label'))).toEqual([
    l.groupKindAria,
    l.fieldAria, l.comparisonAria,
    l.fieldAria, l.comparisonAria,
    l.fieldAria, fields.account_id,
    l.fieldAria, l.comparisonAria, fields.category_id,
    l.fieldAria, l.comparisonAria, fields.counterparty_id,
    l.fieldAria, l.comparisonAria,
    l.fieldAria, fields.kind,
    l.fieldAria, fields.tag_id,
    l.actionAria, fields.category_id, l.actionAria, fields.counterparty_id, l.actionAria, fields.kind,
    l.actionAria, fields.tag_id, l.actionAria, fields.tag_id, l.actionAria, fields.category_id,
  ]);
  // In Chinese too.
  expect(Object.values(zh.ruleBuilder.fieldLabels).every((word) => word.trim() !== '')).toBe(true);
});
