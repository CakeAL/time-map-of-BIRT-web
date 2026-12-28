import {
  argbFromHex,
  Hct,
  hexFromArgb,
  SchemeTonalSpot,
} from '@material/material-color-utilities';

export interface M3PaletteTokens {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  surface: string;
  surfaceLow: string;
  surfaceContainer: string;
  surfaceHigh: string;
  surfaceHighest: string;
  onSurface: string;
  onSurfaceVariant: string;
  outline: string;
  outlineVariant: string;
}

const cache = new Map<string, string>();
const paletteCache = new Map<string, M3PaletteTokens>();

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (full.length !== 6) return null;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return null;
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff];
}

/**
 * Exact sRGB linear mix equivalent to CSS `color-mix(in srgb, hexA pctA%, hexB)`
 * (avoids `color-mix()`, which requires Safari/iOS 16.2+).
 */
export function mixHex(hexA: string, pctA: number, hexB: string): string {
  const a = parseHexRgb(hexA);
  const b = parseHexRgb(hexB);
  if (!a || !b) return hexA;
  const w = Math.max(0, Math.min(100, pctA)) / 100;
  const u = 1 - w;
  const r = Math.round(a[0] * w + b[0] * u);
  const g = Math.round(a[1] * w + b[1] * u);
  const bl = Math.round(a[2] * w + b[2] * u);
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
}

/** Converts a hex color string to an `rgba(r, g, b, alpha)` CSS string. */
export function hexToRgba(hex: string, alpha: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return hex;
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

/**
 * Returns crisp dark or white text color based on WCAG relative luminance
 * (prevents unreadable white text on bright yellow lines like Line 7 / Line 13 / Line 9).
 */
export function contrastOnHex(hex: string): '#111827' | '#ffffff' {
  const rgb = parseHexRgb(hex);
  if (!rgb) return '#ffffff';
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = toLinear(rgb[0]);
  const g = toLinear(rgb[1]);
  const b = toLinear(rgb[2]);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.42 ? '#111827' : '#ffffff';
}

/** Generates and caches raw M3 Tonal Spot hex tokens for JS-side color mixing. */
export function buildM3Palette(seedHex: string, darkMode: boolean): M3PaletteTokens {
  const key = `${seedHex.toUpperCase()}|${darkMode ? 1 : 0}`;
  const hit = paletteCache.get(key);
  if (hit) return hit;

  const source = Hct.fromInt(argbFromHex(seedHex));
  const scheme = new SchemeTonalSpot(source, darkMode, 0.0);
  const tokens: M3PaletteTokens = {
    primary: hexFromArgb(scheme.primary),
    onPrimary: hexFromArgb(scheme.onPrimary),
    primaryContainer: hexFromArgb(scheme.primaryContainer),
    onPrimaryContainer: hexFromArgb(scheme.onPrimaryContainer),
    secondaryContainer: hexFromArgb(scheme.secondaryContainer),
    onSecondaryContainer: hexFromArgb(scheme.onSecondaryContainer),
    tertiaryContainer: hexFromArgb(scheme.tertiaryContainer),
    onTertiaryContainer: hexFromArgb(scheme.onTertiaryContainer),
    surface: hexFromArgb(scheme.surface),
    surfaceLow: hexFromArgb(scheme.surfaceContainerLow),
    surfaceContainer: hexFromArgb(scheme.surfaceContainer),
    surfaceHigh: hexFromArgb(scheme.surfaceContainerHigh),
    surfaceHighest: hexFromArgb(scheme.surfaceContainerHighest),
    onSurface: hexFromArgb(scheme.onSurface),
    onSurfaceVariant: hexFromArgb(scheme.onSurfaceVariant),
    outline: hexFromArgb(scheme.outline),
    outlineVariant: hexFromArgb(scheme.outlineVariant),
  };
  paletteCache.set(key, tokens);
  return tokens;
}

/**
 * Generates authentic Material Design 3 Tonal Spot dynamic color CSS variables
 * from any Beijing rail line color (or default BIRT indigo #0B173B).
 */
export function buildM3StyleVars(seedHex: string, darkMode: boolean): string {
  const key = `${seedHex.toUpperCase()}|${darkMode ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const tokens = buildM3Palette(seedHex, darkMode);

  const css = [
    `--md-primary:${tokens.primary}`,
    `--md-on-primary:${tokens.onPrimary}`,
    `--md-primary-container:${tokens.primaryContainer}`,
    `--md-on-primary-container:${tokens.onPrimaryContainer}`,
    `--md-secondary-container:${tokens.secondaryContainer}`,
    `--md-on-secondary-container:${tokens.onSecondaryContainer}`,
    `--md-tertiary-container:${tokens.tertiaryContainer}`,
    `--md-on-tertiary-container:${tokens.onTertiaryContainer}`,
    `--md-surface:${tokens.surface}`,
    `--md-surface-low:${tokens.surfaceLow}`,
    `--md-surface-container:${tokens.surfaceContainer}`,
    `--md-surface-high:${tokens.surfaceHigh}`,
    `--md-surface-highest:${tokens.surfaceHighest}`,
    `--md-on-surface:${tokens.onSurface}`,
    `--md-on-surface-variant:${tokens.onSurfaceVariant}`,
    `--md-outline:${tokens.outline}`,
    `--md-outline-variant:${tokens.outlineVariant}`,
    `--md-primary-soft-bg:${mixHex(tokens.primary, 12, tokens.surfaceLow)}`,
    `--md-primary-soft-border:${hexToRgba(tokens.primary, 0.24)}`,
    `--md-primary-active-bg:${mixHex(tokens.primaryContainer, 55, tokens.surfaceLow)}`,
    `--md-primary-active-border:${mixHex(tokens.primary, 42, tokens.outlineVariant)}`,
    `--md-surface-container-94:${hexToRgba(tokens.surfaceContainer, 0.94)}`,
  ].join(';');

  cache.set(key, css);
  return css;
}
