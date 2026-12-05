/**
 * Whether a plugin theme keeps text readable: body and secondary text at 4.5:1 or more over every
 * surface they sit on, in light and in dark. The service only checks a theme's shape; this is the
 * check that decides whether the renderer applies it, and the picker shows its result.
 */
import type {
  PanelBackground,
  PluginThemeDefinition,
  PluginThemeTokens,
} from '@atd/agent-contracts';
import { fillColor, type Theme } from '../panel-background/derive';
import { SECONDARY_TEXT } from '../panel-background/measured';
import { BUILTIN_COLORS, FOREGROUND_FOLLOWERS, type ForegroundFollower } from './builtin';

/** WCAG AA for body text. */
export const MINIMUM_TEXT_CONTRAST = 4.5;

/**
 * Where the recipe's secondary text sits over the translucent panel at its readable floor: 4.6:1
 * over the worst of the eight measured backdrops (`READABLE_FLOORS` in measured.ts).
 */
const READABLE_FLOOR_CONTRAST = 4.6;

type Rgb = readonly [number, number, number];

/** The whitelisted tokens a text pair reads; the popover is checked on its own. */
type OwnToken = Exclude<
  keyof PluginThemeTokens,
  'popover' | 'destructive' | 'border' | 'input' | 'ring' | `chart-${number}`
>;
type CheckedToken = OwnToken | ForegroundFollower;

const toLinear = (channel: number) => {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance of an sRGB color. */
function luminance([r, g, b]: Rgb): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function rgbOf(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const FOLLOWERS: ReadonlySet<string> = new Set(FOREGROUND_FOLLOWERS);
const isFollower = (token: CheckedToken): token is ForegroundFollower => FOLLOWERS.has(token);

const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * The translucent panel as the luminance its fill reaches over the worst backdrop at the readable
 * floor: the level at which the recipe's secondary text measures 4.6:1. Dark text-on-panel has
 * the panel no lighter than that, light no darker; a lighter fill than the floor only helps.
 */
function panelLimit(theme: Theme): number {
  const secondary = luminance(rgbOf(SECONDARY_TEXT[theme]));
  return theme === 'dark'
    ? (secondary + 0.05) / READABLE_FLOOR_CONTRAST - 0.05
    : READABLE_FLOOR_CONTRAST * (secondary + 0.05) - 0.05;
}

/**
 * Contrast of text over the panel: over its worst translucent state, and over its opaque fill
 * (Reduce Transparency). Text inside the translucent range reads at 1:1, since some backdrop
 * matches it.
 */
function overPanel(text: number, theme: Theme, opaque: number): number {
  const limit = panelLimit(theme);
  const [low, high] = theme === 'dark' ? [0, limit] : [limit, 1];
  const translucent = text >= high ? ratio(text, high) : text <= low ? ratio(text, low) : 1;
  return Math.min(translucent, ratio(text, opaque));
}

/** The lowest text contrast of one appearance's colors over the given panel. */
function lowestContrast(
  tokens: PluginThemeTokens | undefined,
  theme: Theme,
  background: PanelBackground,
  accentColor: string,
): number {
  const builtin = BUILTIN_COLORS[theme];
  const color = (token: CheckedToken) => {
    const value = isFollower(token) ? tokens?.foreground : tokens?.[token];
    return luminance(rgbOf(value ?? builtin[token]));
  };
  const opaque = luminance(fillColor(theme, background, accentColor));
  const popover = tokens?.popover;
  const overPopover = (text: number) =>
    popover === undefined ? overPanel(text, theme, opaque) : ratio(text, luminance(rgbOf(popover)));
  const foreground = color('foreground');
  const secondaryText = color('muted-foreground');
  return Math.min(
    ratio(foreground, color('background')),
    overPanel(foreground, theme, opaque),
    ratio(foreground, color('muted')),
    ratio(color('card-foreground'), color('card')),
    overPopover(color('popover-foreground')),
    ratio(color('secondary-foreground'), color('secondary')),
    ratio(color('accent-foreground'), color('accent')),
    ratio(color('primary-foreground'), color('primary')),
    ratio(secondaryText, color('background')),
    ratio(secondaryText, color('card')),
    ratio(secondaryText, color('muted')),
    overPanel(secondaryText, theme, opaque),
    overPopover(secondaryText),
  );
}

export type ContrastCheck =
  | { readable: true }
  /** The lowest contrast found, rounded down to a tenth, and the appearance it is in. */
  | { readable: false; ratio: number; appearance: Theme };

/**
 * Checks both appearances of a theme over `background`, the panel background it would show (the
 * user's setting with the theme's suggestions merged in). Reports the less readable appearance.
 */
export function checkContrast(
  definition: PluginThemeDefinition,
  background: PanelBackground,
  accentColor: string,
): ContrastCheck {
  const found = (['light', 'dark'] as const).map((appearance) => ({
    appearance,
    ratio: lowestContrast(definition[appearance], appearance, background, accentColor),
  }));
  const worst = found.reduce((a, b) => (b.ratio < a.ratio ? b : a));
  if (worst.ratio >= MINIMUM_TEXT_CONTRAST) return { readable: true };
  return {
    readable: false,
    ratio: Math.floor(worst.ratio * 10) / 10,
    appearance: worst.appearance,
  };
}
