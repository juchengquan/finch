// Layout constants shared by the single-render shell. The mobile bottom tab
// bar, the + above it and the mobile top bar are fixed, and anything that has to
// clear them (the page scroll padding, the bulk-action bar, the mobile toaster)
// sizes itself from these heights so the pieces stay coupled.

/** Height of the fixed mobile bottom tab bar (`MobileTabBar`) above the
 *  safe-area inset, in px. Its real height adds `env(safe-area-inset-bottom)`;
 *  CSS reads the sum as `--finch-mobile-tab-bar-height` (set by PageShell). */
export const MOBILE_TAB_BAR_HEIGHT_PX = 60;

/** Diameter of the floating + (`AddTransactionButton`), in px. */
export const MOBILE_FAB_SIZE_PX = 56;

/** Gap between the tab bar and the floating +, and between the + and the last
 *  row of a page scrolled to its end, in px. */
export const MOBILE_FAB_GAP_PX = 16;

/**
 * Height of the fixed mobile top bar (`ScreenHeader`) above the safe-area
 * inset, in px: `pt-2` (8) + the 44px touch-target row + `pb-2` (8). The bar's
 * real height adds `env(safe-area-inset-top)`. The page's large title is below
 * it and scrolls with the page.
 */
export const MOBILE_SCREEN_HEADER_HEIGHT_PX = 60;

/** CSS variable on <html>: the height of the page's large title while it is on
 *  screen, set by `ScreenHeader`; unset once it has scrolled away. */
export const MOBILE_TITLE_HEIGHT_VAR = '--finch-mobile-title-height';

/** CSS variable on <html>: the height of the banner along the top while finch can't
 *  open the ledger (StoreHydration); unset without one. */
export const NOTICE_HEIGHT_VAR = '--finch-notice-height';

/**
 * CSS `max()` floor that keeps a mobile toast clear of the centered Add
 * Expense sheet's header (title + Close button). That sheet is a centered
 * 720px dialog capped at 90dvh with a 60px header, so its header bottom is
 * `max(5dvh + 60px, 50dvh - 300px)`; adding the 0.75rem gap gives
 * `max(5dvh + 4.5rem, 50dvh - 18rem)`.
 */
export const MOBILE_TOAST_SHEET_HEADER_CLEARANCE =
  'max(calc(5dvh + 4.5rem), calc(50dvh - 18rem))';
