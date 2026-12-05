import type { PluginThemeTokens } from '@atd/agent-contracts';
import type { Theme } from '../panel-background/derive';
import { BUILTIN_COLORS } from './builtin';

/** What a theme's preview swatch shows of one appearance: its page with text and a button. */
export interface ThemeSwatch {
  background: string;
  foreground: string;
  secondary: string;
  primary: string;
  border: string;
}

/** The swatch colors of one appearance; a token the theme leaves out shows the built-in one. */
export function themeSwatch(tokens: PluginThemeTokens | undefined, theme: Theme): ThemeSwatch {
  const builtin = BUILTIN_COLORS[theme];
  return {
    background: tokens?.background ?? builtin.background,
    foreground: tokens?.foreground ?? builtin.foreground,
    secondary: tokens?.['muted-foreground'] ?? builtin['muted-foreground'],
    primary: tokens?.primary ?? builtin.primary,
    border: tokens?.border ?? builtin.border,
  };
}
