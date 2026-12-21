import { test, expect, beforeAll, afterEach, afterAll, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';

// Other test files import Base UI before these globals exist, which caches
// @base-ui/utils/useIsoLayoutEffect as a noop for the whole test process.
// Restore the real layout effect for the Select modules loaded below.
mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

// Behavioral tests for a Base UI Select inside the Base UI Dialog wrapper: the
// open Select owns Escape (closing only itself and returning focus to its
// trigger), keyboard selection works, and only a second Escape closes the
// dialog.
let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let NextIntlClientProvider: typeof import('next-intl').NextIntlClientProvider;
let Dialog: typeof import('@/components/ui/dialog').Dialog;
let DialogContent: typeof import('@/components/ui/dialog').DialogContent;
let DialogTitle: typeof import('@/components/ui/dialog').DialogTitle;
let Select: typeof import('@/components/ui/select').Select;
let SelectContent: typeof import('@/components/ui/select').SelectContent;
let SelectItem: typeof import('@/components/ui/select').SelectItem;
let SelectTrigger: typeof import('@/components/ui/select').SelectTrigger;
let SelectValue: typeof import('@/components/ui/select').SelectValue;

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

  // happy-dom ignores focus() options. Base UI probes support for `preventScroll`
  // with a getter on that option; touch the option the way a browser would.
  const nativeFocus = win.HTMLElement.prototype.focus;
  win.HTMLElement.prototype.focus = function (
    this: HTMLElement,
    options?: { preventScroll?: boolean },
  ) {
    if (options && typeof options === 'object' && 'preventScroll' in options) {
      void options.preventScroll;
    }
    return nativeFocus.call(this);
  };

  ({ createRoot } = await import('react-dom/client'));
  ({ NextIntlClientProvider } = await import('next-intl'));
  ({ Dialog, DialogContent, DialogTitle } = await import('@/components/ui/dialog'));
  ({ Select, SelectContent, SelectItem, SelectTrigger, SelectValue } = await import(
    '@/components/ui/select'
  ));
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
  // Let Radix Dialog's focus-scope unmount timer and Base UI's timers run
  // before the DOM globals are removed or the next test mounts.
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

function SelectField({ onChange }: { onChange?: (value: string) => void }) {
  const [value, setValue] = React.useState('a');
  return (
    <Select
      value={value}
      items={{ a: 'Alpha', b: 'Beta' }}
      onValueChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    >
      <SelectTrigger aria-label="Pick">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="a">Alpha</SelectItem>
        <SelectItem value="b">Beta</SelectItem>
      </SelectContent>
    </Select>
  );
}

function SelectDialog({
  withSelect = true,
  onChange,
}: {
  withSelect?: boolean;
  onChange?: (value: string) => void;
}) {
  const [open, setOpen] = React.useState(true);
  return (
    <NextIntlClientProvider locale="en" messages={{ ui: { dialogClose: 'Close' } }}>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Dialog</DialogTitle>
          {withSelect ? <SelectField onChange={onChange} /> : <button type="button">Plain</button>}
        </DialogContent>
      </Dialog>
    </NextIntlClientProvider>
  );
}

async function openSelect() {
  const trigger = document.querySelector('[data-slot="select-trigger"]') as HTMLElement;
  expect(trigger).not.toBeNull();
  const event = new win.MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: 1,
  });
  await act(async () => {
    trigger.dispatchEvent(event as unknown as Event);
  });
  await flush(30);
  const popup = document.querySelector('[data-slot="select-content"]') as HTMLElement | null;
  expect(popup).not.toBeNull();
  expect(document.querySelector('[data-slot="select-content"][data-open]')).not.toBeNull();
  return { trigger, popup: popup! };
}

async function pressKey(key: string) {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const event = new win.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    target.dispatchEvent(event as unknown as Event);
  });
  await flush(20);
  return event;
}

test('Escape with an open Select closes only the Select, then a second Escape closes the dialog', async () => {
  await render(<SelectDialog />);
  await openSelect();

  await pressKey('Escape');
  expect(document.querySelector('[data-slot="select-content"][data-open]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();

  await pressKey('Escape');
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
});

test('Escape without an open Select closes the dialog', async () => {
  await render(<SelectDialog />);
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();

  await pressKey('Escape');
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
});

test('keyboard opens the Select inside the dialog, moves focus into the popup and selects an item', async () => {
  const changes: string[] = [];
  await render(<SelectDialog onChange={(value) => changes.push(value)} />);
  const trigger = document.querySelector('[data-slot="select-trigger"]') as HTMLElement;
  trigger.focus();
  await pressKey('ArrowDown');
  await flush(30);
  const popup = document.querySelector('[data-slot="select-content"]') as HTMLElement | null;
  expect(popup).not.toBeNull();
  expect(popup!.contains(document.activeElement)).toBe(true);
  await pressKey('ArrowDown');
  await pressKey('Enter');
  await flush(30);
  expect(changes).toEqual(['b']);
  expect(document.querySelector('[data-slot="select-content"][data-open]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(document.activeElement === trigger).toBe(true);
});
