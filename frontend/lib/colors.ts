// OKLCH → hex sRGB conversion.
//
// Categories and tags used to store an OKLCH hue (0–360) at fixed lightness +
// chroma so everything visually rhymed. They now store hex strings directly
// (one consistent `color` column across accounts/categories/tags). This module
// converts hue → hex using the same OKLCH formulas the render code used, so
// migrated seed values look identical to before. New picks go through the same
// helpers when the UI offers a hue/swatch picker.

/** Fixed lightness/chroma used by the category palette (matches the legacy
 *  `oklch(0.65 0.13 ${hue})` formula). */
export const CATEGORY_L = 0.65;
export const CATEGORY_C = 0.13;

/** Fixed lightness/chroma used by the tag palette (matches the legacy
 *  `oklch(0.65 0.18 ${hue})` formula). */
export const TAG_L = 0.65;
export const TAG_C = 0.18;

/** OKLCH (L 0–1, C 0–~0.4, H 0–360) → sRGB hex `#rrggbb`. */
export function oklchToHex(L: number, C: number, Hdeg: number): string {
  const Hrad = (Hdeg * Math.PI) / 180;
  const a = C * Math.cos(Hrad);
  const b = C * Math.sin(Hrad);

  // OKLab → linear sRGB (Björn Ottosson's matrix).
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  const rLin =  4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  // Linear sRGB → gamma-encoded sRGB, then clamp + pack.
  const toGamma = (x: number): number => {
    const c = Math.max(0, Math.min(1, x));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  };
  const r8 = Math.round(toGamma(rLin) * 255);
  const g8 = Math.round(toGamma(gLin) * 255);
  const b8 = Math.round(toGamma(bLin) * 255);
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(r8)}${hex(g8)}${hex(b8)}`;
}

/** Category palette colour for a hue (0–360). Legacy seed/migration only:
 *  the pickers now offer `CATEGORY_PALETTE` directly. */
export const categoryHex = (hue: number) => oklchToHex(CATEGORY_L, CATEGORY_C, hue);

/** Tag palette colour for a hue (0–360). Legacy seed/migration only. */
export const tagHex = (hue: number) => oklchToHex(TAG_L, TAG_C, hue);

// The shared swatch palettes. These are the SAME eight hexes the native app
// ships (FinchShared `CategoryPalette` / `TagPalette`), so a category or tag
// created on either app offers the same choices. Keep the two in step: the
// native file names this module as its parity source.
export const CATEGORY_PALETTE = [
  '#d16b7a',
  '#d1714f',
  '#ae8a0d',
  '#31a773',
  '#00a6ae',
  '#00a0c5',
  '#8085dc',
  '#b273c0',
] as const;

export const TAG_PALETTE = [
  '#e75572',
  '#e65f2a',
  '#ba8600',
  '#00af67',
  '#00adba',
  '#00a5da',
  '#7d7df9',
  '#be64d2',
] as const;

/** Fallback hex used when a category has no colour set (native parity). */
export const DEFAULT_CATEGORY_HEX: string = '#00a0c5';
/** Fallback hex used when a tag has no colour set (native parity). */
export const DEFAULT_TAG_HEX: string = '#00a5da';

// Account swatches. These are deliberately not the category palette: an
// account's colour is its own identity, and these are the values the web app
// has always used. Named here so pages don't scatter the greys.
/** Default swatch for a new account (the create dialog). */
export const ACCOUNT_DEFAULT_HEX = '#3a4a5f';
/** Swatch shown for an account row that has no colour stored. */
export const ACCOUNT_SWATCH_FALLBACK_HEX = '#6b7280';
/** Hero-card background for an account that has no colour stored. */
export const ACCOUNT_CARD_FALLBACK_HEX = '#374151';
