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

/**
 * Returns crisp dark or white text color based on WCAG relative luminance
 * (prevents unreadable white text on bright yellow lines like Line 7 / Line 13 / Line 9).
 */
export function contrastOnHex(hex: string): '#111827' | '#ffffff' {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return '#ffffff';
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = toLinear((num >> 16) & 0xff);
  const g = toLinear((num >> 8) & 0xff);
  const b = toLinear(num & 0xff);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.42 ? '#111827' : '#ffffff';
}

/**
 * Generates authentic Material Design 3 Tonal Spot dynamic color CSS variables
 * from any Beijing rail line color (or default BIRT indigo #0B173B).
 */
export function buildM3StyleVars(seedHex: string, darkMode: boolean): string {
  const key = `${seedHex.toUpperCase()}|${darkMode ? 1 : 0}`;
  const hit = cache.get(key);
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
  ].join(';');

  cache.set(key, css);
  return css;
}
