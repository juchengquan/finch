// Which cards Insights shows, and in what order. A choice of this device, as in the
// native app (`InsightsLayout`): kept in the browser, never in the ledger. The same
// shape and card ids as there, plus the web's own cards.

/** Every card, in the order they start in. The first six are the starting set. */
export const INSIGHTS_CARDS = [
  'tips',
  'monthlySpending',
  'savingsRate',
  'netWorth',
  'categoryBreakdown',
  'forecast',
  'cashflow',
  'incomeSankey',
  'categoryDeltas',
  'weeklyDigest',
  'monthlyIncome',
  'netWorthExplained',
  'netWorthByType',
  'spendingHeatmap',
  'whatIf',
] as const;

export type InsightsCardId = (typeof INSIGHTS_CARDS)[number];

const STARTING: readonly InsightsCardId[] = INSIGHTS_CARDS.slice(0, 6);
/** Also on from the start where there is room for two columns. */
const STARTING_WIDE: readonly InsightsCardId[] = INSIGHTS_CARDS.slice(0, 10);

export interface InsightsLayout {
  /** Every card, shown or not, so a hidden one keeps its place. */
  order: readonly InsightsCardId[];
  hidden: ReadonlySet<InsightsCardId>;
}

/** The layout before the user changes anything, and after a reset. */
export function defaultLayout(wide: boolean): InsightsLayout {
  const shown = new Set(wide ? STARTING_WIDE : STARTING);
  return { order: INSIGHTS_CARDS, hidden: new Set(INSIGHTS_CARDS.filter((id) => !shown.has(id))) };
}

const isCard = (id: unknown): id is InsightsCardId => INSIGHTS_CARDS.includes(id as InsightsCardId);
const idsIn = (value: unknown): InsightsCardId[] => (Array.isArray(value) ? [...new Set(value.filter(isCard))] : []);

/**
 * Read a saved layout; null when there is none, or it can't be read. A card this
 * version doesn't have is dropped. One the layout has never heard of (added since)
 * comes last and is shown, so it is seen without a reset.
 */
export function parseLayout(raw: string | null): InsightsLayout | null {
  if (raw === null) return null;
  let saved: { order?: unknown; hidden?: unknown } | null;
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(saved?.order)) return null;
  const known = idsIn(saved.order);
  const order = [...known, ...INSIGHTS_CARDS.filter((id) => !known.includes(id))];
  return { order, hidden: new Set(idsIn(saved.hidden).filter((id) => known.includes(id))) };
}

export function serializeLayout({ order, hidden }: InsightsLayout): string {
  return JSON.stringify({ order, hidden: order.filter((id) => hidden.has(id)) });
}

export function shownCards({ order, hidden }: InsightsLayout): InsightsCardId[] {
  return order.filter((id) => !hidden.has(id));
}

/**
 * The shown cards in two columns. Left and right take turns down the whole order,
 * hidden cards included, so turning one off leaves the others where they are. Only
 * where a column would run two ahead does the next card go to the shorter one.
 */
export function columnsOf(layout: InsightsLayout): [InsightsCardId[], InsightsCardId[]] {
  const columns: [InsightsCardId[], InsightsCardId[]] = [[], []];
  layout.order.forEach((id, i) => {
    if (layout.hidden.has(id)) return;
    const own = i % 2;
    const ahead = columns[own].length - columns[1 - own].length;
    columns[ahead >= 2 ? 1 - own : own].push(id);
  });
  return columns;
}

export function withCardShown(layout: InsightsLayout, id: InsightsCardId, shown: boolean): InsightsLayout {
  const hidden = new Set(layout.hidden);
  if (shown) hidden.delete(id);
  else hidden.add(id);
  return { ...layout, hidden };
}

/** Put a card at `index`; an index past either end means that end. */
export function withCardAt(layout: InsightsLayout, id: InsightsCardId, index: number): InsightsLayout {
  const order = layout.order.filter((other) => other !== id);
  order.splice(Math.max(0, Math.min(index, order.length)), 0, id);
  return { ...layout, order };
}

export const sameLayout = (a: InsightsLayout, b: InsightsLayout): boolean => serializeLayout(a) === serializeLayout(b);

/** A window with room for two columns of cards beside the sidebar. */
export const WIDE_QUERY = '(min-width: 1024px)';
