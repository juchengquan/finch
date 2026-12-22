'use client';

import * as React from 'react';
import { Menu } from '@base-ui/react/menu';

import { cn } from '@/lib/utils';
import { MOBILE_INSTANT_CLOSE } from './motion';

const DIALOG_CONTENT = '[data-slot="dialog-content"]';
const MENU_POPUP = '[data-slot="dropdown-menu-content"]';

// Base UI closes a menu on the press (pointerdown) but a modal dialog on the
// following click, so pressing the backdrop with a menu open would close both
// at once. Radix's menu hit the dialog's pointerdown listener first, so only
// the menu closed. Remember a press made outside the dialog while one of its
// menus is open and swallow that gesture's click before the dialog's dismiss
// handler sees it: the menu closes (returning focus to its trigger) and a
// second press closes the dialog. Scoped to a menu opened inside a dialog.
function useMenuInDialogPressTieBreak() {
  React.useEffect(() => {
    let menuOwnedPress = false;
    function openMenuInsideDialog() {
      const triggers = document.querySelectorAll(
        '[data-slot="dropdown-menu-trigger"][aria-expanded="true"]',
      );
      for (const trigger of triggers) {
        const dialogContent = trigger.closest(DIALOG_CONTENT);
        if (dialogContent) return dialogContent;
      }
      return null;
    }
    function handlePointerDownCapture(event: PointerEvent) {
      const dialogContent = openMenuInsideDialog();
      const target = event.target instanceof Node ? event.target : null;
      // A press on the menu itself (its popup is portaled next to the dialog
      // viewport, not inside the dialog content) belongs to the menu, not to
      // the backdrop.
      const onOpenMenu = target instanceof Element && target.closest(MENU_POPUP) != null;
      menuOwnedPress =
        dialogContent != null && target != null && !onOpenMenu && !dialogContent.contains(target);
    }
    let resetTimeout: ReturnType<typeof setTimeout> | null = null;
    // The click that follows the press must still be swallowed, so clear the
    // flag just after pointerup rather than inside it; a cancelled gesture
    // produces no click and resets at once.
    function scheduleReset() {
      if (resetTimeout != null) clearTimeout(resetTimeout);
      resetTimeout = setTimeout(() => {
        resetTimeout = null;
        menuOwnedPress = false;
      }, 0);
    }
    function handlePointerCancel() {
      if (resetTimeout != null) clearTimeout(resetTimeout);
      resetTimeout = null;
      menuOwnedPress = false;
    }
    function handleClickCapture(event: MouseEvent) {
      if (!menuOwnedPress) return;
      menuOwnedPress = false;
      if (resetTimeout != null) clearTimeout(resetTimeout);
      resetTimeout = null;
      event.stopPropagation();
    }
    document.addEventListener('pointerdown', handlePointerDownCapture, true);
    document.addEventListener('pointerup', scheduleReset, true);
    document.addEventListener('pointercancel', handlePointerCancel, true);
    document.documentElement.addEventListener('click', handleClickCapture, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDownCapture, true);
      document.removeEventListener('pointerup', scheduleReset, true);
      document.removeEventListener('pointercancel', handlePointerCancel, true);
      document.documentElement.removeEventListener('click', handleClickCapture, true);
      if (resetTimeout != null) clearTimeout(resetTimeout);
    };
  }, []);
}

function DropdownMenu({ ...props }: React.ComponentProps<typeof Menu.Root>) {
  useMenuInDialogPressTieBreak();
  return <Menu.Root data-slot="dropdown-menu" {...props} />;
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
  const setRef = React.useCallback(
    (node: HTMLElement | null) => {
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        (ref as React.RefObject<HTMLElement | null>).current = node;
      }
    },
    [ref],
  );
  if (asChild) {
    // Radix's `asChild` composes the trigger onto its single child. Base UI
    // uses `render` for the same composition, so keep the call-site API and
    // translate here. Omit `children`: they are the element being rendered.
    const child = React.Children.only(children) as React.ReactElement;
    return (
      <Menu.Trigger data-slot="dropdown-menu-trigger" {...props} ref={setRef} render={child} />
    );
  }
  return (
    <Menu.Trigger data-slot="dropdown-menu-trigger" {...props} ref={setRef}>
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
    <Menu.Portal>
      <Menu.Positioner
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className="z-50"
        {...props}
      >
        <Menu.Popup
          data-slot="dropdown-menu-content"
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
            MOBILE_INSTANT_CLOSE,
            className,
          )}
        >
          <Menu.List className="outline-hidden">{children}</Menu.List>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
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
