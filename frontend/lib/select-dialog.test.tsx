import { test, expect, beforeAll, afterEach, afterAll, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';

// Other test files import Base UI before these globals exist, which caches
// @base-ui/utils/useIsoLayoutEffect as a noop for the whole test process.
// Restore the real layout effect for the Select modules loaded below.
mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

// Behavioral tests for the temporary Dialog/Select interop bridge (#981
// migrates Dialog). While a Base UI Select popup is open inside the still-Radix
// Dialog, DialogContent must not dismiss the dialog on Escape (the popup owns
// that Escape) and must keep the popup's focus events away from Radix
// FocusScope's document listeners, while leaving outside focus events alone.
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

function SelectField() {
  return (
    <Select value="a" items={{ a: 'Alpha', b: 'Beta' }} onValueChange={() => {}}>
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

function SelectDialog({ withSelect = true }: { withSelect?: boolean }) {
  const [open, setOpen] = React.useState(true);
  return (
    <NextIntlClientProvider locale="en" messages={{ ui: { dialogClose: 'Close' } }}>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Dialog</DialogTitle>
          {withSelect ? <SelectField /> : <button type="button">Plain</button>}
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

function focusEvent(type: 'focusin' | 'focusout', relatedTarget: EventTarget | null): Event {
  const event = new win.FocusEvent(type, {
    bubbles: true,
    cancelable: true,
    relatedTarget: relatedTarget as never,
  });
  if ((event as unknown as { relatedTarget: EventTarget | null }).relatedTarget !== relatedTarget) {
    Object.defineProperty(event, 'relatedTarget', { value: relatedTarget, configurable: true });
  }
  return event as unknown as Event;
}

async function dispatchFocus(target: EventTarget, event: Event) {
  await act(async () => {
    target.dispatchEvent(event);
  });
  await flush(5);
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

test('focusin involving the open Select popup does not propagate to document', async () => {
  await render(<SelectDialog />);
  const { trigger, popup } = await openSelect();
  const seen: string[] = [];
  const onFocusIn = () => seen.push('focusin');
  document.addEventListener('focusin', onFocusIn);
  try {
    await dispatchFocus(popup, focusEvent('focusin', trigger));
    await dispatchFocus(trigger, focusEvent('focusin', popup));
    expect(seen).toEqual([]);
  } finally {
    document.removeEventListener('focusin', onFocusIn);
  }
});

test('focusout involving the open Select popup does not propagate to document', async () => {
  await render(<SelectDialog />);
  const { trigger, popup } = await openSelect();
  const seen: string[] = [];
  const onFocusOut = () => seen.push('focusout');
  document.addEventListener('focusout', onFocusOut);
  try {
    await dispatchFocus(popup, focusEvent('focusout', trigger));
    await dispatchFocus(trigger, focusEvent('focusout', popup));
    expect(seen).toEqual([]);
  } finally {
    document.removeEventListener('focusout', onFocusOut);
  }
});

test('focusin and focusout outside the open Select popup still propagate to document', async () => {
  await render(<SelectDialog />);
  const { trigger } = await openSelect();
  const seen: string[] = [];
  const onFocusIn = () => seen.push('focusin');
  const onFocusOut = () => seen.push('focusout');
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  try {
    await dispatchFocus(trigger, focusEvent('focusin', document.body));
    await dispatchFocus(trigger, focusEvent('focusout', document.body));
    expect(seen).toEqual(['focusin', 'focusout']);
  } finally {
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
  }
});
