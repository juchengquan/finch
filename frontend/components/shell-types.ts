// frontend/components/shell-types.ts — shared types for the DesktopShell
// and MobileShell components. Extracted from PageShell.tsx:22-98 (the
// original types lived inline in the file). The Tab shape is used by
// the catalog in components/nav-tabs.ts; the NavGroup shape is used
// by the consumer in app/(main)/layout.tsx.

import type { ReactNode } from 'react';

export interface Tab {
  id: string;
  icon: string;
  label: string;
  path?: string;
  warnDot?: boolean;
}

export interface NavGroup {
  label: string;
  tabs: Tab[];
}

export interface Brand {
  glyph?: string;
  label: string;
  toggleable?: boolean;
}

export interface PageShellProps {
  children: ReactNode;
  tabs?: Tab[];
  navGroups?: NavGroup[];
  /** The phone's bottom tabs. */
  mobileTabs?: Tab[];
  /** The lit phone tab. The sidebar works its own out from the path. */
  activeTab?: string;
  /** Show the phone's floating + (add a transaction). */
  mobileAdd?: boolean;
  brand?: Brand;
  user?: { name: string; label: string };
  sidebarOpen?: boolean;
  onSidebarToggle?: () => void;
  showAdd?: boolean;
  sidebarFooter?: ReactNode;
}

// The chrome pieces (sidebar, top bar, bottom tab bar) take every PageShell
// prop except the page children, which PageShell renders once in its stable
// content slot.
export type ShellChromeProps = Omit<PageShellProps, 'children'>;
