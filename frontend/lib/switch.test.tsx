import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Switch } from '@/components/ui/switch';

// The Switch wrapper (components/ui/switch.tsx) renders Base UI's Switch. It
// must keep the call-site contract used across the app: `checked` /
// `onCheckedChange` drive `aria-checked`, the state attributes the styling
// variants key on (`data-checked` / `data-unchecked`) reach both the control
// and its thumb, `id` lands on the hidden checkbox a Label's `htmlFor`
// points at, and `disabled` marks the control disabled without making it
// interactive.

function render(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

function openingTag(html: string, marker: string): string {
  const tag = html.match(new RegExp(`<[a-z]+[^>]*${marker}[^>]*>`))?.[0];
  if (!tag) throw new Error(`no element with ${marker} in: ${html}`);
  return tag;
}

function checkboxTag(html: string): string {
  const tag = html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0];
  if (!tag) throw new Error(`no checkbox input in: ${html}`);
  return tag;
}

test('checked Switch renders a Base UI switch with checked state on control and thumb', () => {
  const html = render(
    <Switch checked aria-label="Tracked currency" onCheckedChange={() => {}} />,
  );

  expect(html).toContain('role="switch"');
  expect(html).toContain('aria-checked="true"');
  expect(html).toContain('aria-label="Tracked currency"');

  const control = openingTag(html, 'data-slot="switch"');
  expect(control).toContain('data-checked');
  expect(control).toContain('state-checked:bg-primary');

  const thumb = openingTag(html, 'data-slot="switch-thumb"');
  expect(thumb).toContain('data-checked');
  expect(thumb).toContain('state-checked:translate-x-[calc(100%-2px)]');
});

test('unchecked Switch reports unchecked state', () => {
  const html = render(<Switch checked={false} aria-label="Privacy" onCheckedChange={() => {}} />);

  expect(html).toContain('aria-checked="false"');
  expect(openingTag(html, 'data-slot="switch"')).toContain('data-unchecked');
  expect(openingTag(html, 'data-slot="switch-thumb"')).toContain('data-unchecked');
});

test('Switch forwards id to the hidden checkbox for Label htmlFor', () => {
  const html = render(
    <Switch id="b-recurring" checked onCheckedChange={() => {}} aria-label="Recurring" />,
  );

  const input = checkboxTag(html);
  expect(input).toContain('id="b-recurring"');
  expect(input).toContain('checked=""');
});

test('disabled Switch marks the control as disabled', () => {
  const html = render(
    <Switch checked disabled aria-label="Rollover" onCheckedChange={() => {}} />,
  );

  // Base UI renders a span, so disabled is expressed as data-disabled /
  // aria-disabled and the styling must key on data-disabled rather than :disabled.
  const control = openingTag(html, 'data-slot="switch"');
  expect(control).toContain('data-disabled');
  expect(control).toContain('aria-disabled="true"');
  expect(control).toContain('data-disabled:opacity-50');
  expect(control).toContain('data-disabled:cursor-not-allowed');
  expect(checkboxTag(html)).toContain('disabled=""');
});

test('Switch merges its own className with the caller', () => {
  const html = render(
    <Switch className="tracked-currency" checked onCheckedChange={() => {}} aria-label="FX" />,
  );
  const control = openingTag(html, 'data-slot="switch"');
  expect(control).toContain('tracked-currency');
  // The wrapper's own classes survive the merge.
  expect(control).toContain('cursor-pointer');
});
