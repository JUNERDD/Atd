/**
 * The built-in values of the theme tokens a plugin theme's check and preview read, in sRGB, as
 * `packages/ui/src/styles.css` sets them: its neutral OKLCH values convert exactly to these hex
 * steps, and secondary text is the panel recipe's (`SECONDARY_TEXT`). The popover is left out,
 * since it is the panel's own fill unless a theme gives it a color. Keep in step with styles.css.
 */
import type { Theme } from '../panel-background/derive';
import { SECONDARY_TEXT } from '../panel-background/measured';

/** The text tokens that follow a theme's `foreground`, since the whitelist leaves them out. */
export const FOREGROUND_FOLLOWERS = [
  'card-foreground',
  'popover-foreground',
  'secondary-foreground',
  'accent-foreground',
] as const;
export type ForegroundFollower = (typeof FOREGROUND_FOLLOWERS)[number];

type BuiltinToken =
  | 'background'
  | 'foreground'
  | 'card'
  | 'primary'
  | 'primary-foreground'
  | 'secondary'
  | 'muted'
  | 'muted-foreground'
  | 'accent'
  | 'border'
  | ForegroundFollower;

export const BUILTIN_COLORS: Record<Theme, Record<BuiltinToken, string>> = {
  light: {
    background: '#ffffff',
    foreground: '#0a0a0a',
    card: '#ffffff',
    'card-foreground': '#0a0a0a',
    'popover-foreground': '#0a0a0a',
    primary: '#171717',
    'primary-foreground': '#fafafa',
    secondary: '#f5f5f5',
    'secondary-foreground': '#171717',
    muted: '#f5f5f5',
    'muted-foreground': SECONDARY_TEXT.light,
    accent: '#f5f5f5',
    'accent-foreground': '#171717',
    border: '#0000001a',
  },
  dark: {
    background: '#171a1f',
    foreground: '#fafafa',
    card: '#171717',
    'card-foreground': '#fafafa',
    'popover-foreground': '#fafafa',
    primary: '#e5e5e5',
    'primary-foreground': '#171717',
    secondary: '#262626',
    'secondary-foreground': '#fafafa',
    muted: '#262626',
    'muted-foreground': SECONDARY_TEXT.dark,
    accent: '#262626',
    'accent-foreground': '#fafafa',
    border: '#ffffff1a',
  },
};
