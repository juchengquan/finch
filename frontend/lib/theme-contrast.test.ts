// WCAG AA (4.5:1) for every colour the app prints text in, on every surface it
// prints it on, read from app/globals.css itself so a token edit is checked.

import { test, expect } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

// WCAG contrast for the colour forms globals.css uses: hex and neutral oklch.
type Rgb = readonly [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** `#rgb`, `#rrggbb` or `oklch(L% 0 0)` → sRGB, 0–1 per channel. */
function parseColor(value: string): Rgb {
  const grey = value.match(/^oklch\(([\d.]+)%\s+0\s+0\)$/);
  if (grey) {
    const v = toGamma((Number(grey[1]) / 100) ** 3);
    return [v, v, v];
  }
  const hex = value.replace('#', '');
  if (!/^([\da-f]{3}|[\da-f]{6})$/i.test(hex)) throw new Error(`unsupported colour: ${value}`);
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  const at = (i: number) => parseInt(full.slice(i, i + 2), 16) / 255;
  return [at(0), at(2), at(4)];
}

/** `top` painted over `under` at `alpha`. */
function mix(top: Rgb, under: Rgb, alpha: number): Rgb {
  const at = (i: 0 | 1 | 2) => top[i] * alpha + under[i] * (1 - alpha);
  return [at(0), at(1), at(2)];
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2 contrast ratio, 1–21. */
function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const root = path.join(import.meta.dir, '..');
const css = readFileSync(path.join(root, 'app/globals.css'), 'utf8');

function tokens(selector: string): Map<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  const body = css.slice(start, css.indexOf('\n}', start));
  return new Map([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const themes = { light: tokens(':root'), dark: tokens('.dark') };

function color(theme: Map<string, string>, name: string): Rgb {
  const raw = theme.get(name);
  if (!raw) throw new Error(`no --${name}`);
  const alias = raw.match(/^var\(--([\w-]+)\)$/);
  return alias ? color(theme, alias[1]) : parseColor(raw);
}

const INKS = ['primary', 'negative', 'success', 'warning', 'chart-4', 'chart-5'];

for (const [name, theme] of Object.entries(themes)) {
  test(`${name}: body and muted text meet AA on page, card, muted and sidebar`, () => {
    for (const text of ['foreground', 'muted-foreground']) {
      for (const surface of ['background', 'card', 'popover', 'muted', 'sidebar']) {
        expect({ text, surface, ok: contrastRatio(color(theme, text), color(theme, surface)) >= 4.5 })
          .toEqual({ text, surface, ok: true });
      }
    }
  });

  test(`${name}: accents used as text meet AA on page, card, muted and their own tint`, () => {
    for (const accent of INKS) {
      const ink = color(theme, `${accent}-ink`);
      const surfaces: [string, Rgb][] = ['background', 'card', 'muted'].map((s) => [s, color(theme, s)]);
      // The badges: `bg-warning/10 text-warning` on the page or a card.
      for (const s of ['background', 'card']) surfaces.push([`tint on ${s}`, mix(color(theme, accent), color(theme, s), 0.1)]);
      for (const [surface, rgb] of surfaces) {
        expect({ accent, surface, ok: contrastRatio(ink, rgb) >= 4.5 }).toEqual({ accent, surface, ok: true });
      }
    }
  });

  test(`${name}: the stripe colours stand out from the card (3:1)`, () => {
    for (const accent of ['negative', 'success', 'chart-4', 'chart-5']) {
      expect({ accent, ok: contrastRatio(color(theme, accent), color(theme, 'card')) >= 3 }).toEqual({ accent, ok: true });
    }
  });

  test(`${name}: a budget's bar stands out from its track (3:1)`, () => {
    for (const bar of ['success', 'warning-bar', 'negative']) {
      expect({ bar, ok: contrastRatio(color(theme, bar), color(theme, 'secondary')) >= 3 }).toEqual({ bar, ok: true });
    }
  });
}

test('dark: the words and icons on a terracotta button meet AA, also under the pointer', () => {
  const { dark } = themes;
  for (const name of ['primary', 'sidebar-primary']) {
    const [fill, text] = [color(dark, name), color(dark, `${name}-foreground`)];
    expect(contrastRatio(text, fill)).toBeGreaterThanOrEqual(4.5);
    for (const under of ['background', 'card']) expect(contrastRatio(text, mix(fill, color(dark, under), 0.9))).toBeGreaterThanOrEqual(4.5);
  }
});

test('every accent text shade is what the text-* utilities resolve to', () => {
  for (const accent of INKS) expect(css).toContain(`--text-color-${accent}: var(--${accent}-ink);`);
  expect(css).toContain('--text-color-destructive: var(--negative-ink);');
});

test('no copy of the old beige and near-black surfaces is left in app or components', () => {
  const old = /#(f5f1ea|0e0d0c|faf7f1|1c1a17|ece5d9|1a1816|2a2722|d8cfc1|f1ece2|8a7e6e|9a8f7e|3a322c|c9c0b1)\b/gi;
  const files = ['app', 'components'].flatMap((dir) =>
    (readdirSync(path.join(root, dir), { recursive: true }) as string[])
      .filter((f) => /\.(tsx?|css)$/.test(f))
      .map((f) => path.join(root, dir, f)));
  expect(files.length).toBeGreaterThan(50);
  const hits = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(old)].map((m) => `${path.relative(root, f)}: ${m[0]}`));
  expect(hits).toEqual([]);
});
