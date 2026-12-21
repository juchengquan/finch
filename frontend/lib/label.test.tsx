import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Field, Label, labelClassName } from '@/components/ui/label';

// The Label wrapper is Base UI's Field.Label inside a Field: it registers the
// label with the field's labelable context so Base UI controls (Select,
// Switch) get their accessible name from it. Outside a Field it is always a
// plain native <label> with the same classes and data-slot: with htmlFor it
// wires `for` natively, without it there is no generated id or `for` pointing
// at nothing. (Field.Label throws outside Field.Root, so it must never be
// rendered for a bare label such as the settings PDF dialog's date labels.)
// Consumers that label a bare, non-field control directly use a plain native
// <label> with `labelClassName`. These tests pin the wrapper's markup, class
// merging, htmlFor wiring and fallback; the Select/Switch accessible-name
// association (which runs through a layout effect) is covered in
// label-field.test.tsx.

test('Field renders a div with the data-slot hook and forwards className', () => {
  const html = renderToStaticMarkup(
    <Field className="flex flex-col gap-1.5" data-testid="field">
      <Label>Name</Label>
    </Field>,
  );

  expect(html).toContain('<div');
  expect(html).toContain('data-slot="field"');
  expect(html).toContain('class="flex flex-col gap-1.5"');
});

test('Label inside Field without htmlFor renders via Field.Label with generated id and for', () => {
  const html = renderToStaticMarkup(
    <Field>
      <Label className="text-muted-foreground text-[11px]">Name</Label>
    </Field>,
  );

  expect(html).toContain('<label');
  expect(html).toContain('data-slot="label"');
  expect(html).toContain('text-muted-foreground text-[11px]');
  expect(html).toContain('group-data-[disabled=true]:pointer-events-none');
  expect(html).toContain('peer-disabled:cursor-not-allowed');
  expect(html).toContain('>Name</label>');

  const labelTag = html.match(/<label[^>]*>/)?.[0] ?? '';
  // Field.Label generates its own id and binds `for` to the field provider's
  // control id. With no Base UI control registered the `for` points at
  // nothing (the accepted unbound-label nit); Select/Switch association is
  // through the label id registered in the field's labelable context.
  expect(labelTag).toContain(' for=');
  expect(labelTag).toContain(' id=');
});

test('Label without htmlFor outside a Field renders a plain native label with no for or generated id', () => {
  const html = renderToStaticMarkup(
    <Label className="text-muted-foreground text-[11px]">Name</Label>,
  );

  expect(html).toContain('<label');
  expect(html).toContain('data-slot="label"');
  expect(html).toContain('text-muted-foreground text-[11px]');
  expect(html).toContain('group-data-[disabled=true]:pointer-events-none');
  expect(html).toContain('peer-disabled:cursor-not-allowed');
  expect(html).toContain('>Name</label>');

  const labelTag = html.match(/<label[^>]*>/)?.[0] ?? '';
  expect(labelTag).not.toContain(' for=');
  expect(labelTag).not.toContain(' id=');
});

test('Label with htmlFor renders via Field.Label and keeps the explicit wiring', () => {
  const html = renderToStaticMarkup(
    <Field>
      <Label htmlFor="edit-name" className="text-muted-foreground">Name</Label>
      <input id="edit-name" />
    </Field>,
  );

  expect(html).toContain('for="edit-name"');
  expect(html).toContain('id="edit-name"');
  expect(html).toContain('text-muted-foreground');
  expect(html).toContain('peer-disabled:cursor-not-allowed');
});

test('Label with htmlFor outside a Field renders a plain native label with the explicit for', () => {
  const html = renderToStaticMarkup(
    <Label htmlFor="pdf-from" className="text-muted-foreground">From</Label>,
  );

  expect(html).toContain('<label');
  expect(html).toContain('data-slot="label"');
  expect(html).toContain('text-muted-foreground');
  // Native label wiring, not Base UI's generated Field.Label ids.
  expect(html).not.toContain('base-ui-');
  const labelTag = html.match(/<label[^>]*>/)?.[0] ?? '';
  expect(labelTag).toContain(' for="pdf-from"');
  expect(labelTag).not.toContain(' id=');
});

test('labelClassName carries the shared base label styling for plain labels', () => {
  expect(labelClassName).toContain('text-sm leading-none font-medium select-none');
  expect(labelClassName).toContain('group-data-[disabled=true]:opacity-50');
  expect(labelClassName).toContain('peer-disabled:cursor-not-allowed peer-disabled:opacity-50');
});
