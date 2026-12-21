import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectValueChangeHandler,
} from '@/components/ui/select';

// The Select wrapper (components/ui/select.tsx) sits on Base UI's Select.
// These tests pin the call-site contract that changed with the migration:
// - The root's value-change adapter narrows Base UI's `Value | null` callback
//   to the string callback call sites use (Base UI reports a clear as null;
//   nothing consumes that).
// - SelectValue resolves labels from Root `items`; Base UI does not portal
//   the selected item's text into the value the way Radix did.
// - The trigger keeps its data-slot / size styling hooks, forwards id /
//   aria-label / disabled, marks the placeholder state, and renders the
//   chevron as a direct <svg> (not Base UI's default ▼ text).
// - A value outside the option list (the 'uncategorized' sentinel) resolves
//   to the mapped empty label rather than showing raw text or the
//   placeholder.

function render(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

function openingTag(html: string, marker: string): string {
  const tag = html.match(new RegExp(`<[a-z]+[^>]*${marker}[^>]*>`))?.[0];
  if (!tag) throw new Error(`no element with ${marker} in: ${html}`);
  return tag;
}

function triggerInner(html: string): string {
  const inner = html.match(
    /<button\b[^>]*data-slot="select-trigger"[^>]*>([\s\S]*?)<\/button>/,
  )?.[1];
  if (inner == null) throw new Error(`no select trigger in: ${html}`);
  return inner;
}

test('toSelectValueChangeHandler forwards strings and drops Base UI null clears', () => {
  const seen: string[] = [];
  const onValueChange = toSelectValueChangeHandler((value) => seen.push(value));

  onValueChange(null);
  expect(seen).toEqual([]);

  onValueChange('b');
  expect(seen).toEqual(['b']);
});

test('SelectTrigger renders a Base UI combobox and SelectValue shows the items label', () => {
  const html = render(
    <Select value="a" items={{ a: 'Alpha', b: 'Beta' }} onValueChange={() => {}}>
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="a">Alpha</SelectItem>
        <SelectItem value="b">Beta</SelectItem>
      </SelectContent>
    </Select>,
  );

  const trigger = openingTag(html, 'data-slot="select-trigger"');
  expect(trigger).toContain('role="combobox"');
  expect(trigger).toContain('aria-haspopup="listbox"');
  expect(trigger).toContain('aria-expanded="false"');
  expect(trigger).toContain('data-size="default"');
  expect(trigger).toContain('data-[placeholder]:text-muted-foreground');
  expect(trigger).toContain('cursor-pointer');

  // The selected label resolves through `items`, not the raw value.
  expect(triggerInner(html)).toContain('Alpha');
  expect(triggerInner(html)).not.toContain('>a<');

  // The chevron is the lucide <svg> directly, with no Base UI ▼ fallback.
  expect(triggerInner(html)).toContain('lucide-chevron-down');
  expect(html).not.toContain('▼');
});

test('SelectTrigger keeps size, id, aria-label, disabled and placeholder state', () => {
  const html = render(
    <Select value="" disabled onValueChange={() => {}}>
      <SelectTrigger id="acct-type" size="sm" aria-label="Account type" className="w-full">
        <SelectValue placeholder="Pick one" />
      </SelectTrigger>
    </Select>,
  );

  const trigger = openingTag(html, 'data-slot="select-trigger"');
  expect(trigger).toContain('id="acct-type"');
  expect(trigger).toContain('aria-label="Account type"');
  expect(trigger).toContain('data-size="sm"');
  expect(trigger).toContain('data-placeholder');
  expect(trigger).toContain('disabled=""');
  expect(trigger).toContain('w-full');
  expect(triggerInner(html)).toContain('Pick one');
});

test('an empty value shows the placeholder even when items are supplied', () => {
  const html = render(
    <Select value="" items={{ a: 'Alpha' }} onValueChange={() => {}}>
      <SelectTrigger>
        <SelectValue placeholder="Pick one" />
      </SelectTrigger>
    </Select>,
  );

  expect(openingTag(html, 'data-slot="select-trigger"')).toContain('data-placeholder');
  expect(triggerInner(html)).toContain('Pick one');
  expect(triggerInner(html)).not.toContain('Alpha');
});

test('a sentinel value maps to its empty label without showing the placeholder', () => {
  const html = render(
    <Select
      value="uncategorized"
      items={{ uncategorized: '', a: 'Alpha' }}
      onValueChange={() => {}}
    >
      <SelectTrigger>
        <SelectValue placeholder="Uncategorized" />
      </SelectTrigger>
    </Select>,
  );

  const trigger = openingTag(html, 'data-slot="select-trigger"');
  expect(trigger).not.toContain('data-placeholder');
  const inner = triggerInner(html);
  expect(inner).not.toContain('Uncategorized');
  expect(inner).not.toContain('Alpha');
  // Only the chevron svg and the empty value span remain in the trigger.
  expect(inner).not.toContain('>uncategorized<');
});

test('SelectValue keeps static children over the item label', () => {
  const html = render(
    <Select value="0" items={{ '0': 'Never' }} onValueChange={() => {}}>
      <SelectTrigger>
        <SelectValue>Every day</SelectValue>
      </SelectTrigger>
    </Select>,
  );

  expect(triggerInner(html)).toContain('Every day');
  expect(triggerInner(html)).not.toContain('Never');
});
