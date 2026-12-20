// Pure drop math for the category tree, ported from the native
// `CategoryReorder` (FinchShared/PowerTools/CategoryReorder.swift). The page
// turns a drop into moves with these, then sends the whole batch as one
// `setCategoryOrder` action. Cycle and depth validity is enforced server-side.

/** One category move: set `id`'s parent + sort order. */
export interface CategoryMove {
  id: string;
  parentId: string | null;
  sortOrder: number;
}

/** The fields the drop math needs from a category row. */
export interface ReorderRow {
  id: string;
  parentId: string | null;
  sortOrder: number;
}

/** Where a drop lands relative to the row under the pointer. */
export type DropPosition = 'before' | 'after' | 'into';

/** Nest `sourceId` under `destParentId` (null = top level), appended after the
 *  destination's current children. Null for a no-op (dropping onto itself).
 *  Uses max(sortOrder)+1 so the moved row lands last even when sibling values
 *  are sparse. */
export function categoryReparent(
  sourceId: string,
  destParentId: string | null,
  rows: ReorderRow[],
): CategoryMove | null {
  if (destParentId != null && destParentId === sourceId) return null; // onto itself
  const siblings = rows.filter((r) => r.parentId === destParentId && r.id !== sourceId);
  const nextSort = (siblings.length ? Math.max(...siblings.map((r) => r.sortOrder)) : -1) + 1;
  return { id: sourceId, parentId: destParentId, sortOrder: nextSort };
}

/** Insert `sourceId` before/after `targetId` within the target's sibling group
 *  (parent = the target's parent), renumbering that group 0,1,2,…. Returns a
 *  move for every member in the new order, or [] for a no-op (source == target,
 *  target missing, or the order unchanged). `rows` must be in sort order. */
export function categoryReorder(
  sourceId: string,
  position: 'before' | 'after',
  targetId: string,
  rows: ReorderRow[],
): CategoryMove[] {
  if (sourceId === targetId) return [];
  const target = rows.find((r) => r.id === targetId);
  const source = rows.find((r) => r.id === sourceId);
  if (!target || !source) return [];
  const destParent = target.parentId;
  const group = rows.filter((r) => r.parentId === destParent && r.id !== sourceId);
  const ti = group.findIndex((r) => r.id === targetId);
  if (ti < 0) return [];
  group.splice(position === 'before' ? ti : ti + 1, 0, source);
  // No-op: the group already has exactly this id order.
  const currentIds = rows.filter((r) => r.parentId === destParent).map((r) => r.id);
  if (currentIds.length === group.length && currentIds.every((id, i) => id === group[i].id)) return [];
  return group.map((r, idx) => ({ id: r.id, parentId: destParent, sortOrder: idx }));
}

/** The moves one drop produces: 'into' nests under the target, before/after
 *  reorders within its sibling group. */
export function categoryDropMoves(
  sourceId: string,
  position: DropPosition,
  targetId: string,
  rows: ReorderRow[],
): CategoryMove[] {
  if (position === 'into') {
    const target = rows.find((r) => r.id === targetId);
    if (!target) return [];
    const move = categoryReparent(sourceId, target.id, rows);
    return move ? [move] : [];
  }
  return categoryReorder(sourceId, position, targetId, rows);
}
