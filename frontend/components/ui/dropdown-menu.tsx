'use client';

import * as React from 'react';
import { Menu } from '@base-ui/react/menu';

import { cn } from '@/lib/utils';

type MenuRootContextValue = {
  portalContainerRef: React.RefObject<HTMLElement | null>;
  triggerElRef: React.RefObject<HTMLElement | null>;
  triggerInDialog: boolean;
  setTriggerEl: (el: HTMLElement | null) => void;
};

const MenuRootContext = React.createContext<MenuRootContextValue | null>(null);

const RADIX_DIALOG_CONTENT = '[data-slot="dialog-content"]';

function DropdownMenu({ ...props }: React.ComponentProps<typeof Menu.Root>) {
  // Radix DropdownMenu coordinates with a surrounding Radix Dialog, but Base
  // UI's Menu does not: a menu portaled to <body> sits outside the dialog's
  // focus trap and pointer-events layer. Portal into the dialog content when
  // the trigger is inside one (see DropdownMenuContent).
  const portalContainerRef = React.useRef<HTMLElement | null>(null);
  const triggerElRef = React.useRef<HTMLElement | null>(null);
  const pressToBlockRef = React.useRef<PointerEvent | null>(null);
  const [triggerInDialog, setTriggerInDialog] = React.useState(false);

  // Radix Dialog and Base UI Menu keep separate dismissal layers, so Escape
  // and outside presses need tie-breaks when both are open. Radix Dialog
  // listens on document; Base UI Menu closes from its own listeners (or the
  // popup's keydown handler).
  React.useEffect(() => {
    function isOpenTrigger() {
      const trigger = triggerElRef.current;
      return trigger?.getAttribute('aria-expanded') === 'true' ? trigger : null;
    }
    function handleWindowEscapeCapture(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const trigger = isOpenTrigger();
      if (!trigger || !trigger.closest(RADIX_DIALOG_CONTENT)) return;
      // The menu is inside the dialog and sits above it: mark Escape handled
      // before the dialog's capture listener runs so the dialog does not
      // dismiss, while Base UI still closes the menu itself.
      event.preventDefault();
    }
    function handleDocumentEscapeBubble(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      const trigger = isOpenTrigger();
      if (!trigger || trigger.closest(RADIX_DIALOG_CONTENT)) return;
      if (!document.querySelector(RADIX_DIALOG_CONTENT)) return;
      // A dialog opened above a menu that stayed open (ledger switcher › New
      // ledger): let the dialog dismiss on Escape and keep this menu open, as
      // the Radix menu did. Registered before Base UI's menu listener, which
      // is added when the menu opens.
      event.stopImmediatePropagation();
    }
    function isOutsideDialogPress(event: PointerEvent) {
      const trigger = isOpenTrigger();
      const dialogContent = trigger?.closest(RADIX_DIALOG_CONTENT);
      if (!trigger || !dialogContent) return false;
      const target = event.target as Node | null;
      return (
        !!target &&
        typeof target.contains === 'function' &&
        !dialogContent.contains(target)
      );
    }
    function handleDocumentPointerDownCapture(event: PointerEvent) {
      // Record the open menu before Base UI's target listener closes it and
      // clears the trigger's aria-expanded attribute, during this same press.
      pressToBlockRef.current = isOutsideDialogPress(event) ? event : null;
    }
    function handleDocumentElementPointerDownBubble(event: PointerEvent) {
      if (pressToBlockRef.current !== event) return;
      pressToBlockRef.current = null;
      // The menu sits inside the Radix Dialog's DOM, so Base UI's own backdrop
      // does not cover the dialog overlay. On a press outside the dialog, Base
      // UI has already queued the menu close from its capture listener; stop the
      // press before it bubbles to Radix Dialog's document listener so the
      // overlay closes only the menu, as it did with Radix's menu.
      event.stopPropagation();
    }
    window.addEventListener('keydown', handleWindowEscapeCapture, true);
    document.addEventListener('keydown', handleDocumentEscapeBubble);
    document.addEventListener('pointerdown', handleDocumentPointerDownCapture, true);
    document.documentElement.addEventListener('pointerdown', handleDocumentElementPointerDownBubble);
    return () => {
      window.removeEventListener('keydown', handleWindowEscapeCapture, true);
      document.removeEventListener('keydown', handleDocumentEscapeBubble);
      document.removeEventListener('pointerdown', handleDocumentPointerDownCapture, true);
      document.documentElement.removeEventListener('pointerdown', handleDocumentElementPointerDownBubble);
    };
  }, []);

  const setTriggerEl = React.useCallback((el: HTMLElement | null) => {
    triggerElRef.current = el;
    const dialogContent = el?.closest<HTMLElement>(RADIX_DIALOG_CONTENT) ?? null;
    portalContainerRef.current = dialogContent;
    setTriggerInDialog(dialogContent != null);
  }, []);
  const context = React.useMemo<MenuRootContextValue>(
    () => ({
      portalContainerRef,
      triggerElRef,
      triggerInDialog,
      setTriggerEl,
    }),
    [triggerInDialog, setTriggerEl],
  );
  return (
    <MenuRootContext.Provider value={context}>
      <Menu.Root data-slot="dropdown-menu" {...props} />
    </MenuRootContext.Provider>
  );
}

type TriggerProps = Omit<
  React.ComponentProps<typeof Menu.Trigger>,
  'className' | 'render' | 'children' | 'ref'
> & {
  className?: string;
  asChild?: boolean;
  children?: React.ReactNode;
  ref?: React.Ref<HTMLElement>;
};

function DropdownMenuTrigger({ asChild, children, ref, ...props }: TriggerProps) {
  const context = React.useContext(MenuRootContext);
  const setTriggerEl = context?.setTriggerEl;
  const composedRef = React.useCallback(
    (node: HTMLElement | null) => {
      setTriggerEl?.(node);
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        (ref as React.RefObject<HTMLElement | null>).current = node;
      }
    },
    [ref, setTriggerEl],
  );

  if (asChild) {
    // Radix's `asChild` composes the trigger onto its single child. Base UI
    // uses `render` for the same composition, so keep the call-site API and
    // translate here. Omit `children`: they are the element being rendered.
    const child = React.Children.only(children) as React.ReactElement;
    return (
      <Menu.Trigger data-slot="dropdown-menu-trigger" {...props} ref={composedRef} render={child} />
    );
  }
  return (
    <Menu.Trigger data-slot="dropdown-menu-trigger" {...props} ref={composedRef}>
      {children}
    </Menu.Trigger>
  );
}

type ContentProps = Omit<
  React.ComponentProps<typeof Menu.Positioner>,
  'className' | 'children' | 'render'
> & {
  className?: string;
  children?: React.ReactNode;
};

function DropdownMenuContent({
  className,
  sideOffset = 4,
  // Radix's menu content had no viewport inset, so edge-clamped menus sat
  // flush against the viewport; Base UI's Positioner defaults to 5px.
  collisionPadding = 0,
  children,
  ...props
}: ContentProps) {
  return (
    <MenuRootContext.Consumer>
      {(context) => (
        <Menu.Portal container={context?.portalContainerRef}>
          <Menu.Positioner
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            className="z-50"
            {...props}
          >
            <Menu.Popup
              data-slot="dropdown-menu-content"
              finalFocus={context?.triggerInDialog ? context.triggerElRef : undefined}
              onKeyDown={(event) => {
                // Radix's menu swallowed Tab while open; Base UI lets it move
                // focus out (or close on Shift+Tab). Keep the focus inside.
                if (event.key === 'Tab') {
                  event.preventDefault();
                  event.preventBaseUIHandler();
                }
              }}
              className={cn(
                'bg-popover text-popover-foreground state-open:animate-in state-closed:animate-out state-closed:fade-out-0 state-open:fade-in-0 state-closed:zoom-out-95 state-open:zoom-in-95 pointer-events-auto max-h-(--available-height) min-w-[8rem] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md border p-1 shadow-md',
                className,
              )}
            >
              <Menu.List className="outline-hidden">{children}</Menu.List>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      )}
    </MenuRootContext.Consumer>
  );
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof Menu.Group>) {
  return <Menu.Group data-slot="dropdown-menu-group" {...props} />;
}

type ItemProps = Omit<React.ComponentProps<typeof Menu.Item>, 'className' | 'render' | 'children'> & {
  className?: string;
  inset?: boolean;
  variant?: 'default' | 'destructive';
  asChild?: boolean;
  children?: React.ReactNode;
};

function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  asChild,
  children,
  ...props
}: ItemProps) {
  const classes = cn(
    "data-highlighted:bg-accent data-highlighted:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:bg-destructive/10 data-[variant=destructive]:*:[svg]:!text-destructive [&_svg:not([class*='text-'])]:text-muted-foreground relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    className,
  );
  if (asChild) {
    const child = React.Children.only(children) as React.ReactElement;
    return (
      <Menu.Item
        data-slot="dropdown-menu-item"
        data-inset={inset}
        data-variant={variant}
        className={classes}
        {...props}
        render={child}
      />
    );
  }
  return (
    <Menu.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={classes}
      {...props}
    >
      {children}
    </Menu.Item>
  );
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<'div'> & { inset?: boolean }) {
  // Base UI's Menu.GroupLabel requires a Menu.Group parent; Radix's Label was
  // a standalone div and ledger-switcher uses it that way, so keep it a div.
  return (
    <div
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn('px-2 py-1.5 text-sm font-medium data-[inset]:pl-8', className)}
      {...props}
    />
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Menu.Separator>, 'className'> & { className?: string }) {
  return (
    <Menu.Separator
      data-slot="dropdown-menu-separator"
      className={cn('bg-border -mx-1 my-1 h-px', className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn('text-muted-foreground ml-auto text-xs tracking-widest', className)}
      {...props}
    />
  );
}

type CheckboxItemProps = Omit<
  React.ComponentProps<typeof Menu.CheckboxItem>,
  'className' | 'children' | 'render'
> & {
  className?: string;
  children?: React.ReactNode;
};

function DropdownMenuCheckboxItem({
  className,
  children,
  closeOnClick = true,
  ...props
}: CheckboxItemProps) {
  // Radix closes the menu after selecting a checkbox item; Base UI defaults
  // CheckboxItem to closeOnClick={false}, so default to true to match.
  return (
    <Menu.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      closeOnClick={closeOnClick}
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground relative flex cursor-default items-center gap-2 rounded-sm py-1.5 pr-2 pl-8 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <Menu.CheckboxItemIndicator>
          <span className="bg-foreground size-2 rounded-sm" />
        </Menu.CheckboxItemIndicator>
      </span>
      {children}
    </Menu.CheckboxItem>
  );
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuCheckboxItem,
};
