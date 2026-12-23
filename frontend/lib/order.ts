// Manual list order, shared by the ledger switcher and the budgets page.
//
// The order is a list of ids in app_state (native writes the same keys:
// `ledgerOrder` and `budgetOrderByLedger`). It is deliberately NOT a
// `sort_order` column: no schema change, no migration, and an id that no longer
// exists (its row deleted) is simply ignored on read.

/** Apply a stored id order to `items`.
 *
 *  - unset/empty order → the incoming order, untouched (today's default);
 *  - ids missing from the order (a row created since the last drag) keep their
 *    incoming relative order and sit AFTER the ordered ones;
 *  - stale ids in the order are ignored, and a repeated id only counts once
 *    (its first position).
 *
 *  Mirrors the native `LedgerOrder.sorted` / `applyBudgetOrder` rules. */
export function applyIdOrder<T extends { id: string }>(
  items: readonly T[],
  order?: readonly string[] | null,
): T[] {
  if (!order?.length) return items.slice();
  const pos = new Map<string, number>();
  order.forEach((id, i) => {
    if (!pos.has(id)) pos.set(id, i);
  });
  return items
    .map((item, index) => ({ item, index, pos: pos.get(item.id) }))
    .sort((a, b) => {
      const ap = a.pos ?? order.length + a.index;
      const bp = b.pos ?? order.length + b.index;
      return ap - bp;
    })
    .map((x) => x.item);
}

/** A ledger's budgets as the page lists them, with the stored per-ledger order
 *  (`budgetOrderByLedger[ledgerId]`) applied: spending budgets and income goals in
 *  one list, those without a group (or whose group is gone) and then the groups.
 *
 *  `flatIds` is the ledger's whole order, which a move persists. Keeping this pure
 *  lets the page and the tests share one definition of "the stored order is what
 *  the user sees". */
export function ledgerBudgetList<B extends { id: string; ledgerId: string; groupId: string | null }>(
  budgets: readonly B[],
  opts: { ledgerId: string; groups: readonly { id: string }[]; order?: readonly string[] | null },
): { flatIds: string[]; ungrouped: B[]; groups: { id: string; items: B[] }[] } {
  const listed = applyIdOrder(budgets.filter((b) => b.ledgerId === opts.ledgerId), opts.order);
  const groupIds = new Set(opts.groups.map((g) => g.id));
  return {
    flatIds: listed.map((b) => b.id),
    ungrouped: listed.filter((b) => !b.groupId || !groupIds.has(b.groupId)),
    groups: opts.groups.map((g) => ({ id: g.id, items: listed.filter((b) => b.groupId === g.id) })),
  };
}

/** Move `id` one slot up (-1) or down (1) among `visible`, then return the new
 *  full `order` with the two ids' positions swapped.
 *
 *  `visible` is the list the user actually sees (one budget group);
 *  `order` is the whole flat order being persisted. Swapping in the full list
 *  keeps every other id exactly where it was, even when other groups' ids sit
 *  between the two. Returns null at a boundary (or if an id is missing) so the
 *  caller can no-op instead of writing a bogus order. */
export function moveAmongVisible(
  order: readonly string[],
  visible: readonly string[],
  id: string,
  dir: -1 | 1,
): string[] | null {
  const i = visible.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= visible.length) return null;
  const a = order.indexOf(visible[i]);
  const b = order.indexOf(visible[j]);
  if (a < 0 || b < 0) return null;
  const next = [...order];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

// ---- Accounts and their groups -----------------------------------------------------
//
// These do have a `sort_order` column, one count per group and one for the ledger's
// groups; equal ones go by name (`listAccounts`, `listAccountGroups`; the same on iOS).

/** A group's accounts in order. `groupId` null is those without a group. */
export interface AccountSection {
  groupId: string | null;
  ids: string[];
}

interface OrderedAccount { id: string; groupId: string | null; sortOrder: number }
interface OrderedGroup { id: string; sortOrder: number }

/** One ledger's open accounts as the list shows them, from rows that come in order:
 *  first those without a group (or whose group is gone), then the groups. */
export function accountSections(groups: readonly { id: string }[], accounts: readonly { id: string; groupId: string | null }[]): AccountSection[] {
  const groupOf = (a: { groupId: string | null }) => (groups.some((g) => g.id === a.groupId) ? a.groupId : null);
  return [null, ...groups.map((g) => g.id)].map((groupId) => ({ groupId, ids: accounts.filter((a) => groupOf(a) === groupId).map((a) => a.id) }));
}

const without = <T,>(list: readonly T[], item: T): T[] => list.filter((other) => other !== item);
const insert = <T,>(list: readonly T[], at: number, item: T): T[] => [...list.slice(0, at), item, ...list.slice(at)];

/** Move an account one place up or down. Past the end of its group it goes to the near
 *  end of the next one. Null where there is no further to go. */
export function moveAccount(sections: readonly AccountSection[], id: string, dir: -1 | 1): AccountSection[] | null {
  const s = sections.findIndex((section) => section.ids.includes(id));
  if (s < 0) return null;
  const { ids } = sections[s];
  const i = ids.indexOf(id);
  if (i + dir >= 0 && i + dir < ids.length) {
    return sections.map((section, at) => (at === s ? { ...section, ids: insert(without(ids, id), i + dir, id) } : section));
  }
  if (!sections[s + dir]) return null;
  return sections.map((section, at) => {
    if (at === s) return { ...section, ids: without(ids, id) };
    if (at === s + dir) return { ...section, ids: dir < 0 ? [...section.ids, id] : [id, ...section.ids] };
    return section;
  });
}

/** Move a whole group one place up or down. The accounts without one stay first. */
export function moveAccountGroup(sections: readonly AccountSection[], groupId: string, dir: -1 | 1): AccountSection[] | null {
  const i = sections.findIndex((section) => section.groupId === groupId);
  if (i < 0 || !sections[i + dir] || sections[i + dir].groupId === null) return null;
  return insert(without(sections, sections[i]), i + dir, sections[i]);
}

/** An order being made, over what the ledger holds by now: what is gone is left out, and
 *  what is new is at the end of its place. */
export function currentSections(draft: readonly AccountSection[], now: readonly AccountSection[]): AccountSection[] {
  const kept = draft.filter((section) => now.some((n) => n.groupId === section.groupId));
  const all = [...kept, ...now.filter((n) => !kept.some((section) => section.groupId === n.groupId)).map((n) => ({ ...n, ids: [] }))];
  const placed = new Set(kept.flatMap((section) => section.ids));
  const there = new Set(now.flatMap((n) => n.ids));
  return all.map(({ groupId, ids }) => ({
    groupId,
    ids: [...ids.filter((id) => there.has(id)), ...now.find((n) => n.groupId === groupId)!.ids.filter((id) => !placed.has(id))],
  }));
}

/** New places for rows in the order given, for as few of them as possible: either all are
 *  counted from 0, as iOS does, or those already in order stay and the others go after
 *  the one before them. `order` null is a row that has no place here yet. */
function places(rows: readonly { id: string; order: number | null }[]): Map<string, number> {
  const counted = new Map<string, number>();
  const fitted = new Map<string, number>();
  let last = -1;
  rows.forEach(({ id, order }, i) => {
    if (order !== i) counted.set(id, i);
    if (order !== null && order > last) last = order;
    else fitted.set(id, ++last);
  });
  return fitted.size < counted.size ? fitted : counted;
}

export interface AccountOrderChanges {
  groups: { id: string; patch: { sortOrder: number } }[];
  accounts: { id: string; patch: { sortOrder: number; groupId?: string | null } }[];
}

/** What to write for the accounts and groups to be in this order. A list that is in it
 *  already is left alone, whatever its numbers are. */
export function accountOrderChanges(
  sections: readonly AccountSection[],
  groups: readonly OrderedGroup[],
  accounts: readonly OrderedAccount[],
): AccountOrderChanges {
  const now = accountSections(groups, accounts);
  const same = (a: readonly (string | null)[], b: readonly (string | null)[]) => a.length === b.length && a.every((id, i) => id === b[i]);
  const real = sections.flatMap(({ groupId }) => groups.find((g) => g.id === groupId) ?? []);
  const groupPlaces = same(real.map((g) => g.id), groups.map((g) => g.id))
    ? new Map<string, number>()
    : places(real.map((g) => ({ id: g.id, order: g.sortOrder })));
  return {
    groups: [...groupPlaces].map(([id, sortOrder]) => ({ id, patch: { sortOrder } })),
    accounts: sections.flatMap(({ groupId, ids }) => {
      const before = now.find((n) => n.groupId === groupId)?.ids ?? [];
      // Accounts that only left it don't change the order of the others.
      if (same(ids, before.filter((id) => ids.includes(id)))) return [];
      const stays = (id: string) => before.includes(id);
      const rows = ids.map((id) => ({ id, order: stays(id) ? accounts.find((a) => a.id === id)!.sortOrder : null }));
      return [...places(rows)].map(([id, sortOrder]) => ({ id, patch: stays(id) ? { sortOrder } : { sortOrder, groupId } }));
    }),
  };
}

const byPlace = (a: { sortOrder: number; name: string }, b: { sortOrder: number; name: string }) =>
  a.sortOrder - b.sortOrder || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Groups and accounts with those changes, in the order the server lists them. */
export function withAccountOrder<G extends OrderedGroup & { ledgerId: string; name: string }, A extends OrderedAccount & { name: string; groupName: string | null }>(
  groups: readonly G[],
  accounts: readonly A[],
  changes: AccountOrderChanges,
): { groups: G[]; accounts: A[] } {
  const next = groups
    .map((g) => ({ ...g, ...changes.groups.find((c) => c.id === g.id)?.patch }))
    .sort((a, b) => (a.ledgerId < b.ledgerId ? -1 : a.ledgerId > b.ledgerId ? 1 : byPlace(a, b)));
  const groupOf = (a: A) => next.find((g) => g.id === a.groupId);
  const place = (a: A) => groupOf(a)?.sortOrder ?? -Infinity;
  return {
    groups: next,
    accounts: accounts
      .map((a) => {
        const moved = { ...a, ...changes.accounts.find((c) => c.id === a.id)?.patch };
        return { ...moved, groupName: groupOf(moved)?.name ?? null };
      })
      .sort((a, b) => (place(a) === place(b) ? byPlace(a, b) : place(a) - place(b))),
  };
}
