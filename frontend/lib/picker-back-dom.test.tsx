// The Back button with a picker open over a form: it closes the picker, and only then
// asks about the form.

import { expect, test } from 'bun:test';
import { useAddExpense } from '@/components/add-expense-dialog';
import en from '@/shared/messages/en.json';
import { guardBack } from './back-guard';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';

const dom = setupDom();
const { sheets, field, input, asked, choose } = formTester(dom);
const picker = () => document.querySelector('[role="combobox"]') !== null;

function Opener() {
  const { openAddExpense } = useAddExpense();
  return <button type="button" onClick={() => openAddExpense()}>open</button>;
}
async function form() {
  dom.setStore();
  const page = await dom.render(<Opener />);
  await dom.click(page.querySelector('button')!);
  await dom.type(input(en.add.fields.amount), '12');
}

test('Back closes the picker, then asks about the form', async () => {
  await form();
  await dom.click(field('Category'));
  expect(picker()).toBe(true);
  await dom.back();
  expect([picker(), asked(), sheets().length]).toEqual([false, false, 1]);
  await dom.back();
  expect([asked(), sheets().length]).toEqual([true, 1]);
});

test('closed by a pick, the next Back is the form’s', async () => {
  await form();
  await choose('Category', 'Vegetables');
  expect(field('Category').textContent).toContain('Vegetables');
  await dom.flush();
  await dom.back();
  expect([asked(), sheets().length]).toEqual([true, 1]);
});

// The transaction page watches Back from its first change, which can be made in a picker
// that stays open for more (tags).
test('a form that starts to watch under an open picker comes after it, and leaves no entry behind', async () => {
  const said: string[] = [];
  const start = window.history.state;
  const releasePicker = guardBack(() => { said.push('picker'); return false; }, { over: true });
  const releaseForm = guardBack(() => { said.push('form'); return true; });
  await dom.flush();
  await dom.back();
  await releasePicker();
  await dom.back();
  await dom.back();
  expect(said).toEqual(['picker', 'form', 'form']);
  await releaseForm();
  expect(window.history.state).toEqual(start);

  // The change is taken back in the picker: the form stops watching first.
  const picker = guardBack(() => false, { over: true });
  const changed = guardBack(() => true);
  await changed();
  await picker();
  expect(window.history.state).toEqual(start);
});
