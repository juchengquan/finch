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
// variable and starting/ending styles, keep the Accounts page's chevronSide
// and sibling action props, and preserve Radix's keyboard focus movement
// between triggers.

function htmlOf(node: React.ReactNode) {
  return renderToStaticMarkup(node);
}

function triggerGroups(html: string) {
  return [...html.matchAll(/<button\b[^>]*data-slot="accordion-trigger"[^>]*>/g)].map((m) => m[0]);
}

function panelGroups(html: string) {
  return [...html.matchAll(/<div\b[^>]*data-slot="accordion-content"[^>]*>/g)].map((m) => m[0]);
}

test('Accordion supports multiple open panels and renders the Base UI panel height var', () => {
  const html = htmlOf(
    <Accordion multiple defaultValue={['a', 'b']}>
      <AccordionItem value="a">
        <AccordionTrigger>Group A</AccordionTrigger>
        <AccordionContent>Body A</AccordionContent>
      </AccordionItem>
      <AccordionItem value="b">
        <AccordionTrigger>Group B</AccordionTrigger>
        <AccordionContent>Body B</AccordionContent>
      </AccordionItem>
      <AccordionItem value="c">
        <AccordionTrigger>Group C</AccordionTrigger>
        <AccordionContent>Body C</AccordionContent>
      </AccordionItem>
    </Accordion>,
  );

  expect(html).toContain('data-slot="accordion"');
  expect(html).toContain('data-slot="accordion-item"');
  expect(html).toContain('data-slot="accordion-trigger"');
  expect(html).toContain('data-slot="accordion-content"');

  const triggers = triggerGroups(html);
  expect(triggers).toHaveLength(3);
  expect(triggers[0]).toContain('data-panel-open');
  expect(triggers[0]).toContain('aria-expanded="true"');
  expect(triggers[1]).toContain('data-panel-open');
  expect(triggers[1]).toContain('aria-expanded="true"');
  expect(triggers[2]).not.toContain('data-panel-open');
  expect(triggers[2]).toContain('aria-expanded="false"');

  // Both open panels render with Base UI's data-open and height CSS variable;
  // the closed one is not rendered (Base UI's default).
  const panels = panelGroups(html);
  expect(panels).toHaveLength(2);
  expect(panels[0]).toContain('data-open');
  expect(panels[1]).toContain('data-open');
  expect(html).toContain('--accordion-panel-height');
  expect(html).toContain('Body A');
  expect(html).toContain('Body B');
  expect(html).not.toContain('Body C');

  // The panel animates its height through Base UI's CSS variable and
  // starting/ending-style attributes (transition, not keyframes).
  for (const panel of panels) {
    expect(panel).toContain('h-[var(--accordion-panel-height)]');
    expect(panel).toContain('data-starting-style:h-0');
    expect(panel).toContain('data-ending-style:h-0');
    expect(panel).toContain('transition-[height]');
  }
});

test('Accordion forwards the multiple prop to Base UI Root', () => {
  const element = Accordion({ multiple: true }) as React.ReactElement<{ multiple?: boolean }>;
  expect(element.props.multiple).toBe(true);
  const single = Accordion({}) as React.ReactElement<{ multiple?: boolean }>;
  expect(single.props.multiple).toBeUndefined();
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

// A minimal fake DOM for the Root keydown handler: enough for closest /
// querySelectorAll / focus / activeElement without pulling in a DOM library.
type FakeTrigger = {
  attrs: Record<string, string>;
  disabled: boolean;
  ownerDocument: { activeElement: unknown };
  closest: (selector: string) => unknown;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  focus: () => void;
};

function fakeAccordion(count: number) {
  const doc = { activeElement: null as unknown };
  const triggers: FakeTrigger[] = [];
  const root = {
    querySelectorAll: (selector: string) =>
      selector === '[data-slot="accordion-trigger"]' ? triggers : [],
  };
  for (let i = 0; i < count; i++) {
    const trigger: FakeTrigger = {
      attrs: { 'data-slot': 'accordion-trigger' },
      disabled: false,
      ownerDocument: doc,
      closest(selector: string) {
        if (selector === '[data-slot="accordion-trigger"]') return trigger;
        if (selector === '[data-slot="accordion"]') return root;
        return null;
      },
      getAttribute(name: string) {
        return this.attrs[name] ?? null;
      },
      hasAttribute(name: string) {
        return name === 'disabled' ? this.disabled : name in this.attrs;
      },
      focus() {
        if (this.disabled) return;
        doc.activeElement = this;
      },
    };
    triggers.push(trigger);
  }
  doc.activeElement = triggers[0];
  return { root, triggers, doc };
}

function rootKeyDownHandler() {
  const element = Accordion({ multiple: true }) as React.ReactElement<{
    onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  }>;
  const handler = element.props.onKeyDown;
  expect(typeof handler).toBe('function');
  return handler!;
}

function pressKey(
  key: string,
  target: FakeTrigger,
  root: unknown,
  overrides: Partial<{
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  }> = {},
) {
  const event = {
    key,
    defaultPrevented: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target,
    currentTarget: root,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...overrides,
  };
  rootKeyDownHandler()(event as unknown as React.KeyboardEvent<HTMLDivElement>);
  return event;
}

test('Accordion Root moves focus between triggers with ArrowUp/ArrowDown and wraps', () => {
  const { root, triggers, doc } = fakeAccordion(3);

  const down = pressKey('ArrowDown', triggers[0], root);
  expect(doc.activeElement).toBe(triggers[1]);
  expect(down.defaultPrevented).toBe(true);

  // Last trigger wraps to the first.
  pressKey('ArrowDown', triggers[2], root);
  expect(doc.activeElement).toBe(triggers[0]);

  // First trigger wraps to the last on ArrowUp.
  const up = pressKey('ArrowUp', triggers[0], root);
  expect(doc.activeElement).toBe(triggers[2]);
  expect(up.defaultPrevented).toBe(true);

  pressKey('ArrowUp', triggers[1], root);
  expect(doc.activeElement).toBe(triggers[0]);
});

test('Accordion Root moves focus to first/last with Home/End and PageUp/PageDown', () => {
  const { root, triggers, doc } = fakeAccordion(3);

  const home = pressKey('Home', triggers[2], root);
  expect(doc.activeElement).toBe(triggers[0]);
  expect(home.defaultPrevented).toBe(true);

  const end = pressKey('End', triggers[0], root);
  expect(doc.activeElement).toBe(triggers[2]);
  expect(end.defaultPrevented).toBe(true);

  pressKey('PageUp', triggers[2], root);
  expect(doc.activeElement).toBe(triggers[0]);

  pressKey('PageDown', triggers[0], root);
  expect(doc.activeElement).toBe(triggers[2]);
});

test('Accordion Root skips disabled triggers and ignores modifier keys', () => {
  const { root, triggers, doc } = fakeAccordion(3);
  triggers[1].disabled = true;

  pressKey('ArrowDown', triggers[0], root);
  expect(doc.activeElement).toBe(triggers[2]);

  // A modified arrow key is left to the browser/consumer.
  doc.activeElement = triggers[0];
  const modified = pressKey('ArrowDown', triggers[0], root, { shiftKey: true });
  expect(doc.activeElement).toBe(triggers[0]);
  expect(modified.defaultPrevented).toBe(false);
});
