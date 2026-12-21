import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Field, Label, labelClassName } from '@/components/ui/label';

// The Label wrapper is Base UI's Field.Label; Base UI has no standalone
// Label, so the wrapper exports Field (Field.Root) and every Label must sit
// inside one. Consumers that label a bare, non-field control use a plain
// native <label> with `labelClassName` instead. These tests pin the wrapper's
// markup, class merging, htmlFor wiring and required Field context.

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

test('Label renders a label inside Field with its base and custom classes', () => {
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
});

test('Label keeps explicit htmlFor wiring', () => {
  const html = renderToStaticMarkup(
    <Field>
      <Label htmlFor="edit-name">Name</Label>
      <input id="edit-name" />
    </Field>,
  );

  expect(html).toContain('for="edit-name"');
  expect(html).toContain('id="edit-name"');
});

test('Label requires a Field ancestor (Base UI Field.Label reads Field context)', () => {
  expect(() => renderToStaticMarkup(<Label>Name</Label>)).toThrow(/Field/);
});

test('labelClassName carries the shared base label styling for plain labels', () => {
  expect(labelClassName).toContain('text-sm leading-none font-medium select-none');
  expect(labelClassName).toContain('group-data-[disabled=true]:opacity-50');
  expect(labelClassName).toContain('peer-disabled:cursor-not-allowed peer-disabled:opacity-50');
});
