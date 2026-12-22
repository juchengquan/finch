// The web app's one shape scale. Screens read these instead of inventing
// pixel radii or their own card chrome, so cards and rows stay aligned.
//
// The scale itself lives in app/globals.css (--radius and its derived
// --radius-sm/md/lg/xl/2xl); these names are the rules for using it:
//   CARD_RADIUS    – every card and grouped list (rounded-xl)
//   SURFACE_RADIUS – what floats above the page: dialogs, sheets, the command
//                    palette (rounded-2xl)
//   PILL_RADIUS    – pills, chips and segmented controls (rounded-full)
// Row dividers are the `list-rows` utility in globals.css.

export const CARD_RADIUS = 'rounded-xl';
export const SURFACE_RADIUS = 'rounded-2xl';
export const PILL_RADIUS = 'rounded-full';

/** The one card look. Use the Card / ListCard / GroupCard components; this is
 *  for an element that can't be one of them. */
export const CARD_CLASS = `bg-card text-card-foreground border-border border ${CARD_RADIUS}`;
