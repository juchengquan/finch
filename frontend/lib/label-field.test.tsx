import { test, expect, beforeAll, afterEach, afterAll, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';

// Accessible-name association for controls inside a Field. Base UI's
// Field.Label registers its id with the field's labelable context in a layout
// effect, and Select's trigger / Switch's root read that label id back as
// `aria-labelledby`. Other test files can load Base UI before these globals
// exist, which caches @base-ui/utils/useIsoLayoutEffect as a noop for the
// whole test process. Restore the real layout effect for the modules loaded
// below.
mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let Field: typeof import('@/components/ui/label').Field;
let Label: typeof import('@/components/ui/label').Label;
let Select: typeof import('@/components/ui/select').Select;
let SelectContent: typeof import('@/components/ui/select').SelectContent;
let SelectItem: typeof import('@/components/ui/select').SelectItem;
let SelectTrigger: typeof import('@/components/ui/select').SelectTrigger;
let SelectValue: typeof import('@/components/ui/select').SelectValue;
let Switch: typeof import('@/components/ui/switch').Switch;

const previousGlobals = new Map<string, PropertyDescriptor | undefined>();
let previousActEnvironment: PropertyDescriptor | undefined;

beforeAll(async () => {
  win = new Window({ url: 'http://localhost/' });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Element: win.Element,
    Node: win.Node,
    SVGElement: win.SVGElement,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent,
    FocusEvent: win.FocusEvent,
    InputEvent: win.InputEvent,
    MutationObserver: win.MutationObserver,
    ResizeObserver: win.ResizeObserver,
    DOMRect: win.DOMRect,
    NodeFilter: win.NodeFilter,
    TreeWalker: win.TreeWalker,
    Document: win.Document,
    ShadowRoot: win.ShadowRoot,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  };
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  previousActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
    writable: true,
  });

  ({ createRoot } = await import('react-dom/client'));
  ({ Field, Label } = await import('@/components/ui/label'));
  ({ Select, SelectContent, SelectItem, SelectTrigger, SelectValue } = await import(
    '@/components/ui/select'
  ));
  ({ Switch } = await import('@/components/ui/switch'));
});

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

async function flush(ms = 10) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
  });
  await flush();
  return container;
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

afterAll(() => {
  for (const [key, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  if (previousActEnvironment) {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
  } else {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  }
});

test('Select inside Field takes its accessible name from Label', async () => {
  const el = await render(
    <Field className="flex flex-col gap-1.5">
      <Label>From account</Label>
      <Select value="a" items={{ a: 'Checking' }} onValueChange={() => {}}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Checking</SelectItem>
        </SelectContent>
      </Select>
    </Field>,
  );

  const label = el.querySelector<HTMLLabelElement>('label[data-slot="label"]');
  const trigger = el.querySelector<HTMLElement>('[data-slot="select-trigger"]');
  expect(label).not.toBeNull();
  expect(trigger).not.toBeNull();
  expect(label!.id).toBeTruthy();
  expect(label!.textContent).toBe('From account');
  expect(trigger!.getAttribute('aria-labelledby')).toBe(label!.id);
});

test('Switch inside Field takes its accessible name from Label', async () => {
  const el = await render(
    <Field className="flex items-center justify-between gap-3">
      <Label>Recurring</Label>
      <Switch checked={false} onCheckedChange={() => {}} />
    </Field>,
  );

  const label = el.querySelector<HTMLLabelElement>('label[data-slot="label"]');
  const control = el.querySelector<HTMLElement>('[role="switch"]');
  expect(label).not.toBeNull();
  expect(control).not.toBeNull();
  expect(label!.id).toBeTruthy();
  expect(label!.textContent).toBe('Recurring');
  expect(control!.getAttribute('aria-labelledby')).toBe(label!.id);
});
