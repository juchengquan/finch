import { test, expect, beforeAll, afterEach, afterAll, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';

// Other test files import Base UI before these globals exist, which caches
// @base-ui/utils/useIsoLayoutEffect as a noop for the whole test process.
// Restore the real layout effect for the menu modules loaded below.
mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

// Behavioral tests for the menu's coordination with the still-Radix Dialog
// (#981 migrates Dialog later). The wrapper resolves a portal container from
// the trigger, breaks Escape and outside-press ties between the two dismissal
// layers, and returns focus to the trigger. These need a real DOM, so install
// happy-dom before loading React DOM and the components.
let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let DialogPrimitive: typeof import('@radix-ui/react-dialog');
let DropdownMenu: typeof import('@/components/ui/dropdown-menu').DropdownMenu;
let DropdownMenuContent: typeof import('@/components/ui/dropdown-menu').DropdownMenuContent;
let DropdownMenuItem: typeof import('@/components/ui/dropdown-menu').DropdownMenuItem;
let DropdownMenuTrigger: typeof import('@/components/ui/dropdown-menu').DropdownMenuTrigger;
let Dialog: typeof import('@radix-ui/react-dialog').Root;
let Portal: typeof import('@radix-ui/react-dialog').Portal;
let Overlay: typeof import('@radix-ui/react-dialog').Overlay;
let Content: typeof import('@radix-ui/react-dialog').Content;
let Title: typeof import('@radix-ui/react-dialog').Title;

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
  DialogPrimitive = await import('@radix-ui/react-dialog');
  ({ Root: Dialog, Portal, Overlay, Content, Title } = DialogPrimitive);
  ({ DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } = await import(
    '@/components/ui/dropdown-menu'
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

function Menu({ onItemClick }: { onItemClick?: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Wrap in group</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onClick={onItemClick}>Wrap in ALL group</DropdownMenuItem>
        <DropdownMenuItem onClick={() => {}}>Wrap in NOT</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MenuDialog({ children, open = true }: { children: React.ReactNode; open?: boolean }) {
  return (
    <Dialog open={open}>
      <Portal>
        <Overlay data-slot="dialog-overlay" />
        <Content data-slot="dialog-content" aria-describedby={undefined}>
          <Title className="sr-only">Dialog</Title>
          {children}
        </Content>
      </Portal>
    </Dialog>
  );
}

function StatefulDialog({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Portal>
        <Overlay data-slot="dialog-overlay" />
        <Content data-slot="dialog-content" aria-describedby={undefined}>
          <Title className="sr-only">Dialog</Title>
          {children}
        </Content>
      </Portal>
    </Dialog>
  );
}

async function openMenu() {
  const trigger = document.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
  await act(async () => {
    trigger.click();
  });
  await flush(30);
  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).not.toBeNull();
  return trigger;
}

async function pressKey(key: string, options: { shiftKey?: boolean } = {}) {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const event = new win.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    shiftKey: options.shiftKey ?? false,
  });
  await act(async () => {
    target.dispatchEvent(event as unknown as Event);
  });
  await flush(20);
  return event;
}

async function pressOutside(target: Element) {
  const event = new win.PointerEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerType: 'mouse',
  });
  await act(async () => {
    target.dispatchEvent(event as unknown as Event);
  });
  await flush(20);
}

test('menu opened from inside a dialog portals its popup into the dialog content', async () => {
  await render(
    <MenuDialog>
      <Menu />
    </MenuDialog>,
  );
  const dialog = document.querySelector('[data-slot="dialog-content"]')!;
  const trigger = document.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
  await act(async () => {
    trigger.click();
  });
  await flush();
  const popup = document.querySelector('[data-slot="dropdown-menu-content"]');
  expect(popup).not.toBeNull();
  expect(dialog.contains(popup!)).toBe(true);
});

test('menu opened outside a dialog portals its popup to the document body', async () => {
  await render(<Menu />);
  const trigger = document.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
  await act(async () => {
    trigger.click();
  });
  await flush();
  const popup = document.querySelector('[data-slot="dropdown-menu-content"]');
  expect(popup).not.toBeNull();
  expect(popup!.closest('[data-slot="dialog-content"]')).toBeNull();
});

test('Escape with a menu inside a dialog closes only the menu and returns focus to its trigger', async () => {
  await render(
    <StatefulDialog>
      <Menu />
    </StatefulDialog>,
  );
  const trigger = await openMenu();
  await pressKey('Escape');

  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(document.activeElement).toBe(trigger);

  await pressKey('Escape');
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
});

test('Escape with a dialog above an open menu closes only the dialog first, then the menu', async () => {
  function LedgerSwitcherDialog() {
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [dialogOpen, setDialogOpen] = React.useState(false);
    return (
      <>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger>Switch ledger</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem closeOnClick={false} onClick={() => setDialogOpen(true)}>
              New ledger
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <Portal>
            <Overlay data-slot="dialog-overlay" />
            <Content data-slot="dialog-content" aria-describedby={undefined}>
              <Title className="sr-only">New ledger</Title>
              <button type="button">Create</button>
            </Content>
          </Portal>
        </Dialog>
      </>
    );
  }

  await render(<LedgerSwitcherDialog />);
  const trigger = await openMenu();
  const newLedger = Array.from(document.querySelectorAll('[data-slot="dropdown-menu-item"]')).find(
    (el) => el.textContent === 'New ledger',
  ) as HTMLElement;
  await act(async () => {
    newLedger.click();
  });
  await flush(30);
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).not.toBeNull();

  // The dialog sits above the menu that stayed open behind it.
  await pressKey('Escape');
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).not.toBeNull();

  await pressKey('Escape');
  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('pressing the dialog overlay closes only the menu and returns focus to its trigger', async () => {
  await render(
    <StatefulDialog>
      <Menu />
    </StatefulDialog>,
  );
  const trigger = await openMenu();
  const overlay = document.querySelector('[data-slot="dialog-overlay"]')!;
  // In a browser, Base UI clears the trigger's aria-expanded synchronously
  // while this press is still dispatching (before it bubbles to the dialog's
  // document listener). Mirror that here so the tie-break cannot rely on
  // reading aria-expanded at bubble time.
  overlay.addEventListener(
    'pointerdown',
    () => trigger.setAttribute('aria-expanded', 'false'),
    { once: true },
  );
  await pressOutside(overlay);
  await flush(30);

  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('selecting a menu item inside a dialog returns focus to the trigger', async () => {
  let selected = 0;
  await render(
    <StatefulDialog>
      <Menu onItemClick={() => (selected += 1)} />
    </StatefulDialog>,
  );
  const trigger = await openMenu();
  const item = document.querySelector('[data-slot="dropdown-menu-item"]') as HTMLElement;
  await act(async () => {
    item.click();
  });
  await flush(30);

  expect(selected).toBe(1);
  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('Tab and Shift+Tab are swallowed while the menu is open', async () => {
  await render(
    <StatefulDialog>
      <Menu />
    </StatefulDialog>,
  );
  await openMenu();

  const tab = await pressKey('Tab');
  expect(tab.defaultPrevented).toBe(true);
  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).not.toBeNull();

  const shiftTab = await pressKey('Tab', { shiftKey: true });
  expect(shiftTab.defaultPrevented).toBe(true);
  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).not.toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
});

test('menu item that opens a dialog leaves focus in the dialog', async () => {
  function RowActions() {
    const [confirmOpen, setConfirmOpen] = React.useState(false);
    return (
      <>
        <DropdownMenu>
          <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onClick={() => setConfirmOpen(true)}>Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <Portal>
            <Overlay data-slot="dialog-overlay" />
            <Content data-slot="dialog-content" aria-describedby={undefined}>
              <Title className="sr-only">Confirm delete</Title>
              <button type="button">Confirm</button>
            </Content>
          </Portal>
        </Dialog>
      </>
    );
  }
  await render(<RowActions />);
  const trigger = await openMenu();
  const item = document.querySelector('[data-slot="dropdown-menu-item"]') as HTMLElement;
  await act(async () => { item.click(); });
  await flush(50);
  const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  expect(dialog).not.toBeNull();
  expect(document.activeElement).not.toBe(trigger);
  expect(dialog.contains(document.activeElement)).toBe(true);
});

test('returns focus to the trigger when the dialog content already holds focus as the menu closes', async () => {
  await render(
    <StatefulDialog>
      <Menu />
    </StatefulDialog>,
  );
  const trigger = await openMenu();
  const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  // Radix Dialog's focus scope can move focus to the content while the menu
  // popup unmounts; Base UI's focus manager would then skip the trigger
  // unless the popup has an explicit final focus.
  dialog.focus();
  await flush(10);
  const item = document.querySelector('[data-slot="dropdown-menu-item"]') as HTMLElement;
  await act(async () => {
    item.click();
  });
  await flush(30);

  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(document.activeElement).toBe(trigger);
});
