import { test, expect, beforeAll, afterEach, afterAll, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';
import { NextIntlClientProvider } from 'next-intl';

// Other test files import Base UI before these globals exist, which caches
// @base-ui/utils/useIsoLayoutEffect as a noop for the whole test process.
// Restore the real layout effect for the dialog modules loaded below.
mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

// Behavioural and DOM-markup tests for the Base UI Dialog wrapper: structure,
// labelling, open/close, Escape, backdrop press, focus return, scroll lock,
// nested dialogs and the built-in close button.

let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let Dialog: typeof import('@/components/ui/dialog').Dialog;
let DialogClose: typeof import('@/components/ui/dialog').DialogClose;
let DialogContent: typeof import('@/components/ui/dialog').DialogContent;
let DialogDescription: typeof import('@/components/ui/dialog').DialogDescription;
let DialogFooter: typeof import('@/components/ui/dialog').DialogFooter;
let DialogHeader: typeof import('@/components/ui/dialog').DialogHeader;
let DialogTitle: typeof import('@/components/ui/dialog').DialogTitle;
let DialogTrigger: typeof import('@/components/ui/dialog').DialogTrigger;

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
  // with a getter on that option before it allows focus to return after an
  // outside press; touch the option the way a browser would.
  const nativeFocus = win.HTMLElement.prototype.focus;
  win.HTMLElement.prototype.focus = function (this: HTMLElement, options?: { preventScroll?: boolean }) {
    if (options && typeof options === 'object' && 'preventScroll' in options) {
      void options.preventScroll;
    }
    return nativeFocus.call(this);
  };

  ({ createRoot } = await import('react-dom/client'));
  ({
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
  } = await import('@/components/ui/dialog'));
});

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

const messages = { ui: { dialogClose: 'Close' } };

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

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
    root!.render(wrap(element));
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
  document.documentElement.removeAttribute('data-base-ui-scroll-locked');
  document.documentElement.style.cssText = '';
  document.body.style.cssText = '';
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

function openingTagFor(html: string, marker: string, occurrence = 0): string {
  const tags = [...html.matchAll(new RegExp(`<[a-z]+[^>]*${marker}[^>]*>`, 'g'))].map((m) => m[0]);
  const tag = tags[occurrence];
  if (!tag) throw new Error(`no element #${occurrence} with ${marker} in: ${html}`);
  return tag;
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
  await flush(30);
  return event;
}

async function clickElement(el: Element) {
  const pointerDown = new win.PointerEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerType: 'mouse',
  });
  const pointerUp = new win.PointerEvent('pointerup', {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerType: 'mouse',
  });
  const click = new win.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    button: 0,
    detail: 1,
  });
  await act(async () => {
    el.dispatchEvent(pointerDown as unknown as Event);
    el.dispatchEvent(pointerUp as unknown as Event);
    el.dispatchEvent(click as unknown as Event);
  });
  await flush(30);
}

test('DialogContent renders Base UI Portal > Backdrop > Viewport > Popup with labelled title and description', async () => {
  await render(
    <Dialog open>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit account</DialogTitle>
          <DialogDescription>Change the account name.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button type="button">Save</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>,
  );
  const html = document.body.innerHTML;

  expect(html).toContain('data-slot="dialog-portal"');
  const overlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
  expect(overlay).not.toBeNull();
  expect(overlay.getAttribute('role')).toBe('presentation');
  expect(overlay.className).toContain('bg-black/50');
  expect(overlay.className).toContain('state-open:animate-in');
  expect(overlay.className).toContain('state-closed:animate-out');
  expect(overlay.hasAttribute('data-open')).toBe(true);

  const viewport = document.querySelector('[data-slot="dialog-viewport"]') as HTMLElement;
  expect(viewport).not.toBeNull();
  expect(viewport.getAttribute('role')).toBe('presentation');
  expect(viewport.hidden).toBe(false);

  const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  expect(content).not.toBeNull();
  expect(content.getAttribute('role')).toBe('dialog');
  expect(content.hasAttribute('data-open')).toBe(true);
  expect(content.className).toContain('bg-background');
  expect(content.className).toContain('state-open:animate-in');
  expect(content.className).toContain('state-closed:animate-out');
  expect(content.className).toContain('sm:max-w-md');
  expect(content.className).not.toContain('radix');
  expect(viewport.contains(content)).toBe(true);

  const title = document.querySelector('[data-slot="dialog-title"]') as HTMLElement;
  const description = document.querySelector('[data-slot="dialog-description"]') as HTMLElement;
  expect(title).not.toBeNull();
  expect(description).not.toBeNull();
  expect(title.id).toBeTruthy();
  expect(description.id).toBeTruthy();
  expect(content.getAttribute('aria-labelledby')).toBe(title.id);
  expect(content.getAttribute('aria-describedby')).toBe(description.id);
  expect(title.textContent).toBe('Edit account');
  expect(description.textContent).toBe('Change the account name.');

  // Structure check: Viewport wraps the popup, which holds children.
  const structure = openingTagFor(html, 'data-slot="dialog-viewport"');
  expect(html.indexOf(structure)).toBeLessThan(html.indexOf(html.match(/<div[^>]*data-slot="dialog-content"[^>]*>/)?.[0] ?? ''));
  expect(document.querySelector('[data-slot="dialog-header"]')).not.toBeNull();
  expect(document.querySelector('[data-slot="dialog-footer"]')).not.toBeNull();
});

test('the built-in close button is labelled from messages and hidden when showCloseButton is false', async () => {
  await render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Confirm</DialogTitle>
      </DialogContent>
    </Dialog>,
  );
  const closeButtons = document.querySelectorAll('[data-slot="dialog-close"]');
  expect(closeButtons).toHaveLength(1);
  const close = closeButtons[0] as HTMLElement;
  expect(close.tagName).toBe('BUTTON');
  expect(close.textContent).toContain('Close');

  await act(async () => root!.render(wrap(<div />)));
  await flush();
  await render(
    <Dialog open>
      <DialogContent showCloseButton={false}>
        <DialogTitle>Command</DialogTitle>
      </DialogContent>
    </Dialog>,
  );
  expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
});

test('trigger opens the dialog, focuses the first control, and Escape closes and returns focus', async () => {
  await render(
    <Dialog>
      <DialogTrigger>Open dialog</DialogTrigger>
      <DialogContent>
        <DialogTitle>Title</DialogTitle>
        <button type="button">First</button>
        <button type="button">Last</button>
      </DialogContent>
    </Dialog>,
  );
  const trigger = document.querySelector('[data-slot="dialog-trigger"]') as HTMLElement;
  await act(async () => {
    trigger.click();
  });
  await flush(30);
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  const first = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'First')!;
  expect(document.activeElement).toBe(first);

  await pressKey('Escape');
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('touch-opened dialog focuses the first control, not the popup', async () => {
  await render(
    <Dialog>
      <DialogTrigger>Open dialog</DialogTrigger>
      <DialogContent>
        <DialogTitle>Title</DialogTitle>
        <input aria-label="First field" />
        <button type="button">Last</button>
      </DialogContent>
    </Dialog>,
  );
  const trigger = document.querySelector('[data-slot="dialog-trigger"]') as HTMLElement;
  const pointerDown = new win.PointerEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerType: 'touch',
  });
  const click = new win.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    button: 0,
    detail: 1,
  });
  await act(async () => {
    trigger.dispatchEvent(pointerDown as unknown as Event);
    trigger.dispatchEvent(click as unknown as Event);
  });
  await flush(30);
  const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  const first = document.querySelector('input[aria-label="First field"]') as HTMLElement;
  expect(content).not.toBeNull();
  // Base UI's touch default focuses the popup to avoid opening the virtual
  // keyboard; the wrapper keeps Radix's first-tabbable behavior.
  expect(document.activeElement).toBe(first);
  expect(document.activeElement).not.toBe(content);
});

test('clicking the built-in close button closes the dialog and returns focus', async () => {
  await render(
    <Dialog>
      <DialogTrigger>Open dialog</DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogTitle>Title</DialogTitle>
        <DialogClose>Cancel</DialogClose>
      </DialogContent>
    </Dialog>,
  );
  const trigger = document.querySelector('[data-slot="dialog-trigger"]') as HTMLElement;
  await act(async () => {
    trigger.click();
  });
  await flush(30);
  const close = document.querySelector('[data-slot="dialog-close"]') as HTMLElement;
  await clickElement(close);
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('pressing the backdrop closes the dialog and returns focus to the trigger', async () => {
  await render(
    <Dialog>
      <DialogTrigger>Open dialog</DialogTrigger>
      <DialogContent>
        <DialogTitle>Title</DialogTitle>
        <button type="button">First</button>
      </DialogContent>
    </Dialog>,
  );
  const trigger = document.querySelector('[data-slot="dialog-trigger"]') as HTMLElement;
  await act(async () => {
    trigger.click();
  });
  await flush(30);
  const overlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
  await clickElement(overlay);
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('opening a modal dialog locks page scroll and closing restores it', async () => {
  await render(
    <Dialog>
      <DialogTrigger>Open dialog</DialogTrigger>
      <DialogContent>
        <DialogTitle>Title</DialogTitle>
        <button type="button">First</button>
      </DialogContent>
    </Dialog>,
  );
  const body = document.body;
  expect(body.style.overflowY).toBe('');
  const trigger = document.querySelector('[data-slot="dialog-trigger"]') as HTMLElement;
  await act(async () => {
    trigger.click();
  });
  await flush(30);
  const locked =
    body.style.overflowY === 'hidden' ||
    document.documentElement.style.overflowY === 'hidden' ||
    document.documentElement.hasAttribute('data-base-ui-scroll-locked');
  expect(locked).toBe(true);

  await pressKey('Escape');
  const stillLocked =
    body.style.overflowY === 'hidden' ||
    document.documentElement.style.overflowY === 'hidden' ||
    document.documentElement.hasAttribute('data-base-ui-scroll-locked');
  expect(stillLocked).toBe(false);
});

test('nested dialogs render both backdrops', async () => {
  await render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Parent</DialogTitle>
        <Dialog open>
          <DialogContent>
            <DialogTitle>Child</DialogTitle>
            <button type="button">Child action</button>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>,
  );
  expect(document.querySelectorAll('[data-slot="dialog-overlay"]')).toHaveLength(2);
  expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(2);
});

test('controlled nested dialog: Escape closes the inner dialog before the outer one', async () => {
  function Nested() {
    const [parentOpen, setParentOpen] = React.useState(true);
    const [childOpen, setChildOpen] = React.useState(true);
    return (
      <Dialog open={parentOpen} onOpenChange={setParentOpen}>
        <DialogContent>
          <DialogTitle>Parent</DialogTitle>
          <button type="button">Parent action</button>
          <Dialog open={childOpen} onOpenChange={setChildOpen}>
            <DialogContent>
              <DialogTitle>Child</DialogTitle>
              <button type="button">Child action</button>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>
    );
  }
  await render(<Nested />);
  expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(2);
  // Focus the child popup's action so the keydown originates inside it.
  const childContent = document.querySelectorAll('[data-slot="dialog-content"]')[1] as HTMLElement;
  const childAction = Array.from(childContent.querySelectorAll('button')).find(
    (b) => b.textContent === 'Child action',
  ) as HTMLElement;
  childAction.focus();
  await pressKey('Escape');
  expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(1);
  await pressKey('Escape');
  expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(0);
});
