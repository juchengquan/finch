// A category's icon and colour as they are shown: its own, or the nearest
// ancestor's. Subcategories usually store neither, so reading only the row's own
// fields drew them all as a grey tag. Mirrors the native app's
// `effectiveIcon` / `effectiveColor` (CategoryForest.swift).

import { DEFAULT_CATEGORY_HEX } from '@/lib/colors';

export interface StyledCategory {
  id: string;
  parentId?: string | null;
  icon?: string | null;
  color?: string | null;
}

export interface CategoryStyle {
  /** Stored icon name (components/category-glyph.tsx draws it), or null. */
  icon: string | null;
  /** Hex, always set for a real category. */
  color: string;
}

export function effectiveCategory<T extends StyledCategory>(row: T, byId: ReadonlyMap<string, T>): CategoryStyle {
  let icon: string | null = null;
  let color: string | null = null;
  const seen = new Set<string>();
  for (let cur: T | undefined = row; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id);
    icon ??= cur.icon || null;
    color ??= cur.color || null;
    if (icon && color) break;
  }
  return { icon, color: color ?? DEFAULT_CATEGORY_HEX };
}
