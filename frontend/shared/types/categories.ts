// shared/types/categories.ts — a category as the server projects it, and the inputs that make or
// change one.

export interface CategoryRow {
  id: string;
  ledgerId: string;
  /** NULL = top-level category. Non-NULL = child whose parent is a top-level row. */
  parentId: string | null;
  name: string;
  /** `expense` / `income` / `transfer`. (DB column is `kind` for historical reasons.) */
  type: string;
  icon: string | null;
  /** Hex `#rrggbb`. Use lib/colors `categoryHex(hue)` to generate from a palette hue. */
  color: string | null;
  /** Sibling (and cross-group) ordering, as stored. Optional because the static
   *  seed JSON predates it; the server projection always fills it. */
  sortOrder?: number;
}

export interface CategoryTreeNode {
  parent: CategoryRow;
  children: CategoryRow[];
}

export interface CategoryPatch {
  name?: string;
  type?: string;
  icon?: string | null;
  color?: string | null;
  parentId?: string | null;
}

export interface CategorySpend {
  id: string;
  name: string;
  spent: number; // positive magnitude of expenses
}
