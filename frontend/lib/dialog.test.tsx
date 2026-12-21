import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

// The Dialog wrapper (components/ui/dialog.tsx) now sits on Base UI's Dialog.
// These static tests cover the call-site contract that renders without a DOM:
// Root is Base UI's Root, `asChild` composes Trigger and Close onto their
// single child (via Base UI's `render`), and the overhaul/backdrop wrapper
// keeps its classes and forces nested backdrops. Content markup and behaviour
// are covered in dialog-behavior.test.tsx, which needs a live DOM.

const messages = { ui: { dialogClose: 'Close' } };

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

function htmlOf(node: React.ReactNode) {
  return renderToStaticMarkup(wrap(node));
}

function openingTagFor(html: string, marker: string): string {
  const tag = html.match(new RegExp(`<[a-z]+[^>]*${marker}[^>]*>`))?.[0];
  if (!tag) throw new Error(`no element with ${marker} in: ${html}`);
  return tag;
}

test('DialogTrigger renders a Base UI trigger button by default', () => {
  const html = htmlOf(
    <Dialog>
      <DialogTrigger className="extra">Open dialog</DialogTrigger>
    </Dialog>,
  );
  const tag = openingTagFor(html, 'data-slot="dialog-trigger"');
  expect(tag).toContain('<button');
  expect(tag).toContain('type="button"');
  expect(tag).toContain('aria-haspopup="dialog"');
  expect(tag).toContain('extra');
  expect(html).toContain('Open dialog');
});

test('DialogTrigger asChild composes onto its single child instead of nesting a button', () => {
  const html = htmlOf(
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" aria-label="Open" className="child-class">
          <span>…</span>
        </button>
      </DialogTrigger>
    </Dialog>,
  );
  expect(html.match(/<button\b/g)).toHaveLength(1);
  const tag = openingTagFor(html, 'data-slot="dialog-trigger"');
  expect(tag).toContain('aria-label="Open"');
  expect(tag).toContain('child-class');
  expect(tag).toContain('aria-haspopup="dialog"');
  expect(html).toContain('<span>…</span>');
});

test('DialogTrigger asChild rejects multiple children', () => {
  expect(() =>
    htmlOf(
      <Dialog>
        <DialogTrigger asChild>
          <button key="a" type="button">A</button>
          <button key="b" type="button">B</button>
        </DialogTrigger>
      </Dialog>,
    ),
  ).toThrow();
});

test('DialogClose renders a close button and asChild composes onto its child', () => {
  const direct = htmlOf(
    <Dialog open>
      <DialogClose>Dismiss</DialogClose>
    </Dialog>,
  );
  const directTag = openingTagFor(direct, 'data-slot="dialog-close"');
  expect(directTag).toContain('<button');
  expect(directTag).toContain('type="button"');
  expect(direct).toContain('Dismiss');

  const composed = htmlOf(
    <Dialog open>
      <DialogClose asChild>
        <button type="button" className="cancel-class">
          Cancel
        </button>
      </DialogClose>
    </Dialog>,
  );
  expect(composed.match(/<button\b/g)).toHaveLength(1);
  const composedTag = openingTagFor(composed, 'data-slot="dialog-close"');
  expect(composedTag).toContain('cancel-class');
  expect(composed).toContain('Cancel');
});

test('DialogClose asChild rejects multiple children like Radix Slot', () => {
  expect(() =>
    htmlOf(
      <Dialog open>
        <DialogClose asChild>
          <button key="a" type="button">A</button>
          <button key="b" type="button">B</button>
        </DialogClose>
      </Dialog>,
    ),
  ).toThrow();
});

test('DialogOverlay wraps Base UI Backdrop, forces nested rendering and keeps state classes', () => {
  const tree = DialogOverlay({ className: 'custom-overlay', children: null }) as React.ReactElement<{
    'data-slot'?: string;
    forceRender?: boolean;
    className?: string;
  }>;
  expect(tree.type).toBe(BaseDialog.Backdrop);
  expect(tree.props['data-slot']).toBe('dialog-overlay');
  expect(tree.props.forceRender).toBe(true);
  const cls = tree.props.className as string;
  expect(cls).toContain('fixed inset-0 z-50 bg-black/50');
  expect(cls).toContain('state-open:animate-in');
  expect(cls).toContain('state-closed:animate-out');
  expect(cls).toContain('custom-overlay');
});
