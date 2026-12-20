// The web app's one shape scale. Screens read these instead of inventing
// pixel radii or their own divider classes, so cards and rows stay aligned.
//
// The scale itself lives in app/globals.css (--radius and its derived
// --radius-sm/md/lg/xl); these names are the rules for using it:
//   CARD_RADIUS    – grouped rows and cards (rounded-lg)
//   SURFACE_RADIUS – larger surfaces: sheets, hero cards (rounded-xl);
//                    floating overlays and the command palette keep their
//                    deliberate rounded-2xl
//   PILL_RADIUS    – pills, chips and segmented controls (rounded-full)

export const CARD_RADIUS = 'rounded-lg';
export const SURFACE_RADIUS = 'rounded-xl';
export const PILL_RADIUS = 'rounded-full';

/** The one row divider: a half-pixel top hairline in the border colour. */
export const ROW_DIVIDER = 'border-border border-t-[0.5px]';

/**
 * Divider class for row `index` inside a list. The first row has none, every
 * later row gets the same hairline (no per-screen one-offs).
 */
export function rowDivider(index: number): string {
  return index > 0 ? ROW_DIVIDER : '';
}
