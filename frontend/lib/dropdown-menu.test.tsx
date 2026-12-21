import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Menu } from '@base-ui/react/menu';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

// The DropdownMenu wrapper (components/ui/dropdown-menu.tsx) now sits on Base
// UI's Menu. It must keep the call-site contract used across the app:
// `asChild` still composes Trigger and Item onto their single child (via Base
// UI's `render`), Content keeps its Portal > Positioner > Popup structure and
// data-slot/state styling while switching to Base UI's positioning CSS
// variables, items keep `variant`/`inset` and highlight styling, checkbox
// items keep Radix's close-on-select default, and menus opened from inside a
// Radix Dialog portal into that dialog's content so focus and pointer events
// stay inside the dialog's layers.

function openingTagFor(html: string, marker: string): string {
  const tag = html.match(new RegExp(`<[a-z]+[^>]*${marker}[^>]*>`))?.[0];
  if (!tag) throw new Error(`no element with ${marker} in: ${html}`);
  return tag;
}

type ContentProps = React.ComponentProps<typeof DropdownMenuContent>;
type PortalElement = React.ReactElement<{
  container?: React.RefObject<HTMLElement | null>;
  children?: React.ReactNode;
}>;
type PositionerElement = React.ReactElement<{
  sideOffset?: number;
  collisionPadding?: number;
  align?: string;
  side?: string;
  className?: string;
  children?: React.ReactNode;
}>;
type PopupElement = React.ReactElement<{
  'data-slot'?: string;
  className?: string;
  children?: React.ReactNode;
}>;
type ListElement = React.ReactElement<{ children?: React.ReactNode }>;
type TriggerContext = { portalContainerRef: React.RefObject<HTMLElement | null> };

// DropdownMenuContent consumes the menu-root context through a Consumer, so
// the returned element tree can be inspected by calling the render prop.
function contentPortal(props: ContentProps, context: TriggerContext | null = null): PortalElement {
  const consumer = DropdownMenuContent(props) as unknown as React.ReactElement<{
    children: (ctx: TriggerContext | null) => PortalElement;
  }>;
  return consumer.props.children(context);
}

function contentPositioner(props: ContentProps, context: TriggerContext | null = null): PositionerElement {
  const portal = contentPortal(props, context);
  return React.Children.only(portal.props.children) as PositionerElement;
}

test('DropdownMenuTrigger renders a Base UI trigger button by default', () => {
  const html = renderToStaticMarkup(
    <DropdownMenu>
      <DropdownMenuTrigger className="extra">Open menu</DropdownMenuTrigger>
    </DropdownMenu>,
  );
  const tag = openingTagFor(html, 'data-slot="dropdown-menu-trigger"');
  expect(tag).toContain('<button');
  expect(tag).toContain('type="button"');
  expect(tag).toContain('aria-haspopup="menu"');
  expect(tag).toContain('extra');
  expect(html).toContain('Open menu');
});

test('DropdownMenuTrigger asChild composes onto its single child instead of nesting a button', () => {
  const html = renderToStaticMarkup(
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Row actions" className="child-class">
          <span>…</span>
        </button>
      </DropdownMenuTrigger>
    </DropdownMenu>,
  );

  // Exactly one <button>: the child itself, carrying the trigger props.
  expect(html.match(/<button\b/g)).toHaveLength(1);
  const tag = openingTagFor(html, 'data-slot="dropdown-menu-trigger"');
  expect(tag).toContain('aria-label="Row actions"');
  expect(tag).toContain('child-class');
  expect(tag).toContain('aria-haspopup="menu"');
  expect(html).toContain('<span>…</span>');
});

test('DropdownMenuTrigger asChild rejects multiple children like Radix Slot', () => {
  expect(() =>
    renderToStaticMarkup(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button key="a" type="button">A</button>
          <button key="b" type="button">B</button>
        </DropdownMenuTrigger>
      </DropdownMenu>,
    ),
  ).toThrow();
});

test('DropdownMenuContent portals a positioned Base UI popup and list', () => {
  const portal = contentPortal({
    align: 'end',
    side: 'top',
    className: 'w-64',
    children: <span data-testid="child">body</span>,
  });

  // Portal > Positioner > Popup > List > children
  expect(portal.type).toBe(Menu.Portal);
  expect(portal.props.container).toBeUndefined();
  const positioner = React.Children.only(portal.props.children) as PositionerElement;
  expect(positioner.type).toBe(Menu.Positioner);
  expect(positioner.props.sideOffset).toBe(4);
  expect(positioner.props.collisionPadding).toBe(0);
  expect(positioner.props.align).toBe('end');
  expect(positioner.props.side).toBe('top');
  expect(positioner.props.className).toContain('z-50');

  const popup = React.Children.only(positioner.props.children) as PopupElement;
  expect(popup.type).toBe(Menu.Popup);
  expect(popup.props['data-slot']).toBe('dropdown-menu-content');
  const popupClass = popup.props.className as string;
  expect(popupClass).toContain('bg-popover');
  expect(popupClass).toContain('state-open:animate-in');
  expect(popupClass).toContain('state-closed:animate-out');
  expect(popupClass).toContain('pointer-events-auto');
  expect(popupClass).toContain('max-h-(--available-height)');
  expect(popupClass).toContain('origin-(--transform-origin)');
  expect(popupClass).not.toContain('radix-dropdown-menu');
  expect(popupClass).toContain('w-64');

  const list = React.Children.only(popup.props.children) as ListElement;
  expect(list.type).toBe(Menu.List);
  const child = React.Children.only(list.props.children) as React.ReactElement<{ 'data-testid'?: string }>;
  expect(child.props['data-testid']).toBe('child');
});

test('DropdownMenuContent forwards custom sideOffset and collisionPadding to the Positioner', () => {
  const positioner = contentPositioner({ sideOffset: 12, collisionPadding: 8, children: null });
  expect(positioner.props.sideOffset).toBe(12);
  expect(positioner.props.collisionPadding).toBe(8);
});

test('DropdownMenuContent portals into the dialog content ref supplied by the menu root', () => {
  const portalContainerRef = React.createRef<HTMLElement>();
  const portal = contentPortal({ children: null }, { portalContainerRef });
  expect(portal.type).toBe(Menu.Portal);
  expect(portal.props.container).toBe(portalContainerRef);
});

test('DropdownMenuItem keeps variant/inset data attributes and Base UI highlight classes', () => {
  const tree = DropdownMenuItem({
    inset: true,
    variant: 'destructive',
    onClick: () => {},
    children: 'Delete',
  }) as React.ReactElement<{
    'data-slot'?: string;
    'data-inset'?: boolean;
    'data-variant'?: string;
    className?: string;
    onClick?: () => void;
    children?: React.ReactNode;
  }>;

  expect(tree.type).toBe(Menu.Item);
  expect(tree.props['data-slot']).toBe('dropdown-menu-item');
  expect(tree.props['data-inset']).toBe(true);
  expect(tree.props['data-variant']).toBe('destructive');
  const cls = tree.props.className as string;
  expect(cls).toContain('data-highlighted:bg-accent');
  expect(cls).toContain('data-[variant=destructive]:data-highlighted:bg-destructive/10');
  expect(cls).toContain('data-[inset]:pl-8');
  expect(typeof tree.props.onClick).toBe('function');
  expect(tree.props.children).toBe('Delete');
});

test('DropdownMenuItem asChild renders its single child via Base UI render', () => {
  const link = (
    <a href="/settings" className="child-link">
      Settings
    </a>
  );
  const tree = DropdownMenuItem({
    asChild: true,
    children: link,
  }) as React.ReactElement<{
    render?: React.ReactNode;
    children?: React.ReactNode;
    'data-slot'?: string;
    className?: string;
  }>;

  expect(tree.type).toBe(Menu.Item);
  expect(tree.props.render).toBe(link);
  expect(tree.props.children).toBeUndefined();
  expect(tree.props['data-slot']).toBe('dropdown-menu-item');
  expect(tree.props.className).toContain('data-highlighted:bg-accent');
});

test('DropdownMenuCheckboxItem defaults to closing on select like Radix', () => {
  const tree = DropdownMenuCheckboxItem({
    checked: true,
    onCheckedChange: () => {},
    children: 'Include archived',
  }) as React.ReactElement<{
    closeOnClick?: boolean;
    checked?: boolean;
    'data-slot'?: string;
    className?: string;
    children?: React.ReactNode;
  }>;

  expect(tree.type).toBe(Menu.CheckboxItem);
  expect(tree.props.closeOnClick).toBe(true);
  expect(tree.props.checked).toBe(true);
  expect(tree.props['data-slot']).toBe('dropdown-menu-checkbox-item');
  expect(tree.props.className).toContain('data-highlighted:bg-accent');

  const supported = React.Children.toArray(tree.props.children) as (
    | React.ReactElement<{ children?: React.ReactNode }>
    | string
  )[];
  expect(supported).toHaveLength(2);
  const indicatorWrap = supported[0] as React.ReactElement<{ children?: React.ReactNode }>;
  const indicator = React.Children.only(
    indicatorWrap.props.children,
  ) as React.ReactElement;
  expect(indicator.type).toBe(Menu.CheckboxItemIndicator);
  expect(supported[1]).toBe('Include archived');
});

test('DropdownMenuCheckboxItem forwards closeOnClick={false}', () => {
  const tree = DropdownMenuCheckboxItem({
    closeOnClick: false,
    checked: false,
    onCheckedChange: () => {},
    children: 'Stay open',
  }) as React.ReactElement<{ closeOnClick?: boolean }>;
  expect(tree.props.closeOnClick).toBe(false);
});

test('DropdownMenuLabel renders a standalone div without requiring a Group', () => {
  const html = renderToStaticMarkup(<DropdownMenuLabel inset>Books</DropdownMenuLabel>);
  const tag = openingTagFor(html, 'data-slot="dropdown-menu-label"');
  expect(tag).toContain('<div');
  expect(tag).toContain('data-inset="true"');
  expect(html).toContain('Books');
});

test('DropdownMenuGroup and DropdownMenuSeparator map to Base UI parts', () => {
  const group = DropdownMenuGroup({ children: 'g' }) as React.ReactElement<{
    'data-slot'?: string;
  }>;
  expect(group.type).toBe(Menu.Group);
  expect(group.props['data-slot']).toBe('dropdown-menu-group');

  const separator = DropdownMenuSeparator({}) as React.ReactElement<{
    'data-slot'?: string;
    className?: string;
  }>;
  expect(separator.type).toBe(Menu.Separator);
  expect(separator.props['data-slot']).toBe('dropdown-menu-separator');
  expect(separator.props.className).toContain('bg-border');
});

test('DropdownMenu root wraps Base UI Menu.Root with the shared menu context', () => {
  const html = renderToStaticMarkup(
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
    </DropdownMenu>,
  );
  expect(html).toContain('data-slot="dropdown-menu-trigger"');
  expect(html).toContain('aria-haspopup="menu"');
});
