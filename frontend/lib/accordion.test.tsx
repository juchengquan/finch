import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';

// The Accordion wrapper (components/ui/accordion.tsx) now sits on Base UI's
// Accordion. Its public parts must keep their data-slot hooks, expose Base
// UI's open-state attributes (the trigger's data-panel-open rotates the
// chevron via state-open), animate the panel height through Base UI's CSS
// variable and starting/ending styles, and keep the Accounts page's
// chevronSide and sibling action props.

function htmlOf(node: React.ReactNode) {
  return renderToStaticMarkup(node);
}

function triggerGroups(html: string) {
  return [...html.matchAll(/<button\b[^>]*data-slot="accordion-trigger"[^>]*>/g)].map((m) => m[0]);
}

test('Accordion renders Base UI parts with multiple open panels and panel height var', () => {
  const html = htmlOf(
    <Accordion multiple defaultValue={['a']}>
      <AccordionItem value="a">
        <AccordionTrigger>Group A</AccordionTrigger>
        <AccordionContent>Body A</AccordionContent>
      </AccordionItem>
      <AccordionItem value="b">
        <AccordionTrigger>Group B</AccordionTrigger>
        <AccordionContent>Body B</AccordionContent>
      </AccordionItem>
    </Accordion>,
  );

  expect(html).toContain('data-slot="accordion"');
  expect(html).toContain('data-slot="accordion-item"');
  expect(html).toContain('data-slot="accordion-trigger"');
  expect(html).toContain('data-slot="accordion-content"');

  const triggers = triggerGroups(html);
  expect(triggers).toHaveLength(2);
  expect(triggers[0]).toContain('data-panel-open');
  expect(triggers[0]).toContain('aria-expanded="true"');
  expect(triggers[1]).not.toContain('data-panel-open');
  expect(triggers[1]).toContain('aria-expanded="false"');

  // Open panel is rendered with Base UI's data-open and height CSS variable.
  expect(html).toContain('data-open');
  expect(html).toContain('--accordion-panel-height');
  expect(html).toContain('Body A');
  // A closed panel is not rendered (Base UI's default).
  expect(html).not.toContain('Body B');

  // The panel animates its height through Base UI's CSS variable and
  // starting/ending-style attributes (transition, not keyframes).
  const panel = html.match(/<div\b[^>]*data-slot="accordion-content"[^>]*>/)?.[0] ?? '';
  expect(panel).toContain('h-[var(--accordion-panel-height)]');
  expect(panel).toContain('data-starting-style:h-0');
  expect(panel).toContain('data-ending-style:h-0');
  expect(panel).toContain('transition-[height]');
});

test('AccordionTrigger keeps chevronSide and renders action as a sibling button', () => {
  const html = htmlOf(
    <Accordion multiple>
      <AccordionItem value="left">
        <AccordionTrigger chevronSide="left">Left chevron</AccordionTrigger>
        <AccordionContent>Left body</AccordionContent>
      </AccordionItem>
      <AccordionItem value="right">
        <AccordionTrigger
          action={
            <button type="button" data-testid="group-menu">
              menu
            </button>
          }
        >
          Right chevron
        </AccordionTrigger>
        <AccordionContent>Right body</AccordionContent>
      </AccordionItem>
    </Accordion>,
  );

  const triggers = triggerGroups(html);
  expect(triggers).toHaveLength(2);

  // chevronSide="left" puts the chevron before the label; the default right
  // puts it after.
  const leftTrigger = html.slice(html.indexOf(triggers[0]), html.indexOf('</button>', html.indexOf(triggers[0])));
  expect(leftTrigger.indexOf('<svg')).toBeGreaterThan(-1);
  expect(leftTrigger.indexOf('<svg')).toBeLessThan(leftTrigger.indexOf('Left chevron'));

  const rightTrigger = html.slice(html.indexOf(triggers[1]), html.indexOf('</button>', html.indexOf(triggers[1])));
  expect(rightTrigger.indexOf('<svg')).toBeGreaterThan(rightTrigger.indexOf('Right chevron'));

  // action is a sibling of the trigger inside the header, never nested in it.
  expect(html).toContain('data-testid="group-menu"');
  expect(rightTrigger).not.toContain('group-menu');
});

test('AccordionItem and AccordionTrigger accept Base UI state className callbacks', () => {
  const html = htmlOf(
    <Accordion multiple defaultValue={['a']}>
      <AccordionItem
        value="a"
        className={(state) => (state.open ? 'item-open' : 'item-closed')}
      >
        <AccordionTrigger className={(state) => (state.open ? 'trigger-open' : 'trigger-closed')}>
          Group A
        </AccordionTrigger>
        <AccordionContent className="inner-class">Body A</AccordionContent>
      </AccordionItem>
    </Accordion>,
  );

  expect(html).toContain('item-open');
  expect(html).not.toContain('item-closed');
  expect(html).toContain('trigger-open');
  expect(html).not.toContain('trigger-closed');
  expect(html).toContain('inner-class');
});
