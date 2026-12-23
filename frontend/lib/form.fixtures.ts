// Working a form in a screen test the way a person does: by what its rows and
// buttons are called.

import * as React from 'react';
import en from '@/shared/messages/en.json';
import type { setupDom } from './dom.fixtures';

export function formTester(dom: ReturnType<typeof setupDom>) {
  const visible = <T extends Element>(els: Iterable<T>) => [...els].filter((el) => !el.closest('[data-closed], [data-ending-style]'));
  const sheets = () => visible(document.querySelectorAll('[data-slot="form-sheet"]'));
  const sheet = () => sheets().at(-1) as HTMLElement;
  const button = (name: string, root: ParentNode = document) => {
    const found = visible(root.querySelectorAll('button, [role="switch"]')).find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
    if (!found) throw new Error(`no button "${name}"`);
    return found;
  };
  /** A row of the form by its label: "Account", "Category". */
  const field = (label: string, root: ParentNode = sheet()) => {
    const found = [...root.querySelectorAll('button')].find((b) => b.querySelector('span span')?.textContent === label);
    if (!found) throw new Error(`no field "${label}"`);
    return found;
  };
  const input = (label: string, root: ParentNode = sheet()) => {
    const found = [...root.querySelectorAll('input')].find((i) =>
      i.getAttribute('aria-label') === label || root.querySelector(`label[for="${i.id}"]`)?.textContent === label);
    if (!found) throw new Error(`no input "${label}"`);
    return found;
  };
  /** Whether the form has no such button, field or input. (`toThrow` on the finder would
   *  print the element it found, with the whole page behind it, and never finish.) */
  const missing = (find: () => Element) => {
    try {
      find();
      return false;
    } catch {
      return true;
    }
  };
  /** A control by its id, for rows whose label carries more than its name. */
  const byId = (id: string, root: ParentNode = document) => {
    const found = root.querySelector(`#${id}`);
    if (!found) throw new Error(`no #${id}`);
    return found as HTMLElement;
  };
  const asked = () => visible(document.querySelectorAll('[role$="dialog"]')).some((d) => d.textContent!.includes(en.form.unsaved.title));
  /** ✓, whatever it is called on this form. */
  const save = () => dom.click(sheet().querySelector('[data-slot="form-bar"] > button:last-of-type')!);
  const close = () => dom.click(button(en.form.close, sheet()));
  const alerts = () => [...sheet().querySelectorAll('[role="alert"], [role="status"]')].map((a) => a.textContent).join('\n');

  /** The search box of the open picker. A page can have short lists too, which are
   *  comboboxes without a field. */
  const search = () => document.querySelector('input[role="combobox"]')!;
  /** Pick from the open picker by typing. */
  async function pick(query: string) {
    await dom.type(search(), query);
    await dom.key('Enter', search());
  }
  async function choose(label: string, query: string) {
    await dom.click(field(label));
    await pick(query);
  }
  async function attach(...names: string[]) {
    const el = sheet().querySelector('input[type="file"]')!;
    Object.defineProperty(el, 'files', { configurable: true, value: names.map((n) => new File(['x'], n, { type: 'image/jpeg' })) });
    await React.act(async () => { el.dispatchEvent(new window.Event('change', { bubbles: true })); });
    await dom.flush();
  }
  return { search, missing, byId, sheets, sheet, button, field, input, asked, save, close, alerts, pick, choose, attach };
}
