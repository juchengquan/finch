import { test, expect, beforeAll, afterEach, afterAll } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';

// The Toaster must be mounted on mobile as well as desktop: the mobile
// layout puts it top-centre, narrow enough not to span the viewport, and
// below the fixed ScreenHeader + safe-area inset (owner decision Q33, option
// A) so it never covers the header buttons or the Add Expense sheet's
// title/Close/Save. Desktop keeps Sonner's default bottom-right stack. These
// tests run the real Toaster in a DOM with a controllable matchMedia so the
// breakpoint switch exercises useIsDesktop.

let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let Toaster: typeof import('@/components/ui/sonner').Toaster;
let toast: typeof import('sonner').toast;
let MOBILE_SCREEN_HEADER_HEIGHT_PX: number;

const previousGlobals = new Map<string, PropertyDescriptor | undefined>();
let previousActEnvironment: PropertyDescriptor | undefined;

let desktopMatches = false;
const mediaListeners = new Set<() => void>();

type LooseMatchMedia = (query: string) => unknown;

function installMatchMedia(target: Window) {
  const matchMedia: LooseMatchMedia = (query) => {
    const isDesktopQuery = query === '(min-width: 768px)';
    return {
      get matches() {
        if (isDesktopQuery) return desktopMatches;
        return false;
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: () => void) => {
        if (isDesktopQuery) mediaListeners.add(cb);
      },
      removeEventListener: (_type: string, cb: () => void) => {
        if (isDesktopQuery) mediaListeners.delete(cb);
      },
      addListener: (cb: () => void) => {
        if (isDesktopQuery) mediaListeners.add(cb);
      },
      removeListener: (cb: () => void) => {
        if (isDesktopQuery) mediaListeners.delete(cb);
      },
      dispatchEvent: () => true,
    };
  };
  (target as unknown as { matchMedia: LooseMatchMedia }).matchMedia = matchMedia;
}

beforeAll(async () => {
  win = new Window({ url: 'http://localhost/' });
  installMatchMedia(win);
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
    matchMedia: (win as unknown as { matchMedia: LooseMatchMedia }).matchMedia,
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
  ({ Toaster } = await import('@/components/ui/sonner'));
  ({ toast } = await import('sonner'));
  ({ MOBILE_SCREEN_HEADER_HEIGHT_PX } = await import('@/components/shell-metrics'));
});

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

async function flush(ms = 20) {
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
  toast.dismiss();
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  await flush();
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  mediaListeners.clear();
  desktopMatches = false;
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

test('Toaster mounts on mobile with a top-centre narrow toast below the header + safe area', async () => {
  desktopMatches = false;
  await render(<Toaster />);
  await act(async () => {
    toast.success('Saved search');
  });
  await flush(60);

  const toaster = document.querySelector<HTMLElement>('[data-sonner-toaster]');
  expect(toaster).not.toBeNull();
  const toastEl = document.querySelector<HTMLElement>('[data-sonner-toast]');
  expect(toastEl).not.toBeNull();
  expect(toastEl!.textContent).toContain('Saved search');

  expect(toaster!.getAttribute('data-x-position')).toBe('center');
  expect(toaster!.getAttribute('data-y-position')).toBe('top');
  expect(toaster!.style.bottom).toBe('');
  // Pin the narrow-width rule. happy-dom's CSS parser drops the CSS min()
  // width from `style.width`, so assert the raw style attribute (which keeps
  // the --width custom property that sizes each toast); the real-browser
  // geometry is checked to be 320px wide at 390px by the Playwright check.
  expect(toaster!.getAttribute('style')).toContain('min(20rem, calc(100vw - 2rem))');
  expect(toaster!.style.getPropertyValue('--width')).toBe('min(20rem, calc(100vw - 2rem))');
  expect(toaster!.style.left).toBe('50%');
  expect(toaster!.style.transform).toBe('translateX(-50%)');
  // Owner decision Q33 (option A): pushed below the fixed ScreenHeader and
  // the notch/Dynamic Island safe area, keeping the narrow width.
  const rawStyle = toaster!.getAttribute('style') ?? '';
  expect(rawStyle).toContain(`calc(${MOBILE_SCREEN_HEADER_HEIGHT_PX}px + env(safe-area-inset-top) + var(--finch-mobile-title-height, 0px) + var(--finch-notice-height, 0px) + 0.75rem)`);
  expect(rawStyle).toContain('env(safe-area-inset-top)');
  expect(rawStyle).toContain('--finch-mobile-toast-top: calc(');
});

test('Toaster keeps the default bottom-right position on desktop', async () => {
  desktopMatches = true;
  await render(<Toaster />);
  await act(async () => {
    toast.success('Saved search');
  });
  await flush(60);

  const toaster = document.querySelector<HTMLElement>('[data-sonner-toaster]');
  expect(toaster).not.toBeNull();
  expect(toaster!.getAttribute('data-x-position')).toBe('right');
  expect(toaster!.getAttribute('data-y-position')).toBe('bottom');
  expect(toaster!.style.top).toBe('');
  expect(toaster!.style.bottom).toBe('');
  expect(toaster!.style.getPropertyValue('--width')).toBe('356px');
  expect(toaster!.style.left).toBe('');
  expect(toaster!.getAttribute('style')).not.toContain('min(20rem');
});

test('Toaster switches to mobile geometry when the viewport crosses 768px', async () => {
  desktopMatches = true;
  await render(<Toaster />);
  await act(async () => {
    toast.success('Resize test');
  });
  await flush(60);
  expect(document.querySelector<HTMLElement>('[data-sonner-toaster]')!.getAttribute('data-x-position')).toBe('right');

  desktopMatches = false;
  await act(async () => {
    for (const cb of mediaListeners) cb();
  });
  await flush(60);

  const toaster = document.querySelector<HTMLElement>('[data-sonner-toaster]');
  expect(toaster).not.toBeNull();
  expect(toaster!.getAttribute('data-x-position')).toBe('center');
  expect(toaster!.getAttribute('data-y-position')).toBe('top');
  expect(toaster!.style.bottom).toBe('');
  expect(toaster!.getAttribute('style')).toContain('min(20rem, calc(100vw - 2rem))');
  expect(toaster!.getAttribute('style')).toContain(`calc(${MOBILE_SCREEN_HEADER_HEIGHT_PX}px + env(safe-area-inset-top) + var(--finch-mobile-title-height, 0px) + var(--finch-notice-height, 0px) + 0.75rem)`);
});
