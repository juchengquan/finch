import { test, expect, beforeAll, afterEach, afterAll, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';
import { NextIntlClientProvider } from 'next-intl';

// Other test files import Base UI before these globals exist, which caches
// @base-ui/utils/useIsoLayoutEffect as a noop for the whole test process.
// Restore the real layout effect for the menu modules loaded below.
mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

// Behavioral tests for a Base UI menu inside the Base UI Dialog (#981). The
// menu portals into the dialog automatically through Base UI's portal context,
// Escape and outside presses close only the topmost layer, and focus returns
// to the trigger. These need a real DOM, so install happy-dom before loading
// React DOM and the components.
let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let DropdownMenu: typeof import('@/components/ui/dropdown-menu').DropdownMenu;
let DropdownMenuContent: typeof import('@/components/ui/dropdown-menu').DropdownMenuContent;
let DropdownMenuItem: typeof import('@/components/ui/dropdown-menu').DropdownMenuItem;
let DropdownMenuTrigger: typeof import('@/components/ui/dropdown-menu').DropdownMenuTrigger;
let Dialog: typeof import('@/components/ui/dialog').Dialog;
let DialogContent: typeof import('@/components/ui/dialog').DialogContent;
let DialogTitle: typeof import('@/components/ui/dialog').DialogTitle;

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
  ({ DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } = await import(
    '@/components/ui/dropdown-menu'
  ));
  ({ Dialog, DialogContent, DialogTitle } = await import('@/components/ui/dialog'));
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
    root!.render(
      <NextIntlClientProvider
        locale="en"
        messages={{ ui: { dialogClose: 'Close' } }}
        timeZone="UTC"
      >
        {element}
      </NextIntlClientProvider>,
    );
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
  // Let Base UI's focus and unmount timers run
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
      <DialogContent showCloseButton={false}>
        <DialogTitle className="sr-only">Dialog</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function StatefulDialog({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent showCloseButton={false}>
        <DialogTitle className="sr-only">Dialog</DialogTitle>
        {children}
      </DialogContent>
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

async function press(target: Element) {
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
    target.dispatchEvent(pointerDown as unknown as Event);
    target.dispatchEvent(pointerUp as unknown as Event);
    target.dispatchEvent(click as unknown as Event);
  });
  await flush(20);
}

test('menu opened from inside a dialog portals its popup into the dialog portal', async () => {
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
  // Base UI's FloatingPortal reads its parent dialog portal from context and
  // nests this popup's portal inside it, without an explicit container prop.
  const dialogPortal = dialog.closest('[data-base-ui-portal]');
  expect(dialogPortal).not.toBeNull();
  const popupPortal = popup!.closest('[data-base-ui-portal]');
  expect(popupPortal).not.toBeNull();
  // The popup has its own portal wrapper, nested directly inside the dialog's.
  expect(popupPortal !== dialogPortal && popupPortal!.parentElement === dialogPortal).toBe(true);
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
          <DialogContent showCloseButton={false}>
            <DialogTitle className="sr-only">New ledger</DialogTitle>
            <button type="button">Create</button>
          </DialogContent>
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

test('pressing the dialog overlay closes only the menu first, then the dialog', async () => {
  await render(
    <StatefulDialog>
      <Menu />
    </StatefulDialog>,
  );
  const trigger = await openMenu();
  const overlay = document.querySelector('[data-slot="dialog-overlay"]')!;
  // One press is pointerdown + click: the menu dismisses on the press, the
  // dialog on the click. The tie-break must swallow that click.
  await press(overlay);
  await flush(30);

  expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(document.activeElement).toBe(trigger);

  await press(overlay);
  await flush(30);
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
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
  // A real press: the tie-break must not treat a press on the portaled menu
  // popup as a backdrop press and swallow the item's click.
  await press(item);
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
          <DialogContent showCloseButton={false}>
            <DialogTitle className="sr-only">Confirm delete</DialogTitle>
            <button type="button">Confirm</button>
          </DialogContent>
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

