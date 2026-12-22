// Layout constants shared by the single-render shell. The mobile bottom tab
// bar and the mobile top header are fixed, and anything that has to clear
// them (the page scroll padding, the mobile toaster) sizes itself from these
// heights so the pieces stay coupled.

/** Height of the fixed mobile bottom tab bar (`MobileTabBar`), in px. */
export const MOBILE_TAB_BAR_HEIGHT_PX = 88;

/**
 * Height of the fixed mobile top header (`ScreenHeader`) above the
 * safe-area inset, in px: `pt-4` (16) + the 44px touch-target row + `pb-4`
 * (16). The header's real height adds `env(safe-area-inset-top)`.
 */
export const MOBILE_SCREEN_HEADER_HEIGHT_PX = 76;

/**
 * CSS `max()` floor that keeps a mobile toast clear of the centered Add
 * Expense sheet's header (title + Close button). That sheet is a centered
 * 720px dialog capped at 90dvh with a 60px header, so its header bottom is
 * `max(5dvh + 60px, 50dvh - 300px)`; adding the 0.75rem gap gives
 * `max(5dvh + 4.5rem, 50dvh - 18rem)`.
 */
export const MOBILE_TOAST_SHEET_HEADER_CLEARANCE =
  'max(calc(5dvh + 4.5rem), calc(50dvh - 18rem))';
