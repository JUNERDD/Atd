/**
 * What the color theme setting resolves to in a window: the plugin theme that applies, if any,
 * the panel background it shows, and the custom properties it sets. A chosen plugin theme applies
 * only while the service offers it (enabled, its definition valid) and its text passes the
 * contrast check; otherwise the built-in colors show and the setting stays as the user left it.
 */
import {
  BUILTIN_THEME,
  DEFAULT_PANEL_BACKGROUND,
  PLUGIN_THEME_TOKENS,
  type PanelBackground,
  type PluginTheme,
  type PluginThemePanel,
  type PluginThemesResponse,
  type PluginThemeTokens,
  type ThemeSetting,
  type UnavailablePluginTheme,
} from '@atd/agent-contracts';
import { FOREGROUND_FOLLOWERS } from './builtin';
import { checkContrast, type ContrastCheck } from './contrast';

function pick<T>(chosen: T, recipe: T, theme: T | undefined): T {
  return chosen !== recipe || theme === undefined ? chosen : theme;
}

/**
 * The panel background with a theme's suggestions: each of the dark tone, the light tone and the
 * tint takes the theme's value while the user's is still the measured recipe's, so a choice the
 * user made in Panel background always wins.
 */
export function themedPanelBackground(
  user: PanelBackground,
  suggested: PluginThemePanel | undefined,
): PanelBackground {
  if (!suggested) return user;
  return {
    ...user,
    tone: {
      dark: pick(user.tone.dark, DEFAULT_PANEL_BACKGROUND.tone.dark, suggested.tone?.dark),
      light: pick(user.tone.light, DEFAULT_PANEL_BACKGROUND.tone.light, suggested.tone?.light),
    },
    tint: pick(user.tint, DEFAULT_PANEL_BACKGROUND.tint, suggested.tint),
  };
}

/** A theme's contrast over the panel background it would show. */
export function themeContrast(
  theme: PluginTheme,
  background: PanelBackground,
  accentColor: string,
): ContrastCheck {
  const shown = themedPanelBackground(background, theme.definition.panelBackground);
  return checkContrast(theme.definition, shown, accentColor);
}

/**
 * Where the chosen theme stands: `builtin` when the built-in one is chosen, `loading` until the
 * installed themes first load, `applied` with the theme, or why it cannot apply: switched off or
 * invalid on the service (`unavailable`, with what the service still says about it), unreadable
 * text (`contrast`), or no longer installed (`missing`).
 */
export type ThemeChoice =
  | { kind: 'builtin' }
  | { kind: 'loading' }
  | { kind: 'applied'; theme: PluginTheme }
  | { kind: 'unavailable'; theme: UnavailablePluginTheme }
  | { kind: 'contrast'; theme: PluginTheme; check: Extract<ContrastCheck, { readable: false }> }
  | { kind: 'missing'; name: string };

export function themeChoice(
  setting: ThemeSetting,
  installed: PluginThemesResponse | null,
  background: PanelBackground,
  accentColor: string,
): ThemeChoice {
  const name = setting.source;
  if (name === BUILTIN_THEME) return { kind: 'builtin' };
  if (!installed) return { kind: 'loading' };
  const theme = installed.themes.find((entry) => entry.name === name);
  if (theme) {
    const check = themeContrast(theme, background, accentColor);
    return check.readable ? { kind: 'applied', theme } : { kind: 'contrast', theme, check };
  }
  const unavailable = installed.unavailable.find((entry) => entry.name === name);
  return unavailable ? { kind: 'unavailable', theme: unavailable } : { kind: 'missing', name };
}

/** The panel background a window shows for the choice: the theme's suggestions while it applies. */
export function shownPanelBackground(choice: ThemeChoice, user: PanelBackground): PanelBackground {
  return choice.kind === 'applied'
    ? themedPanelBackground(user, choice.theme.definition.panelBackground)
    : user;
}

/**
 * One appearance's colors as the root element's custom properties: each token the theme sets, the
 * card, popover, secondary and accent text with its `foreground`, and the secondary text that
 * Atd's own surfaces use (`--ata-text-secondary`) with its `muted-foreground`.
 */
export function themeProperties(tokens: PluginThemeTokens | undefined): Record<string, string> {
  const properties: Record<string, string> = {};
  if (!tokens) return properties;
  for (const token of PLUGIN_THEME_TOKENS) {
    const value = tokens[token];
    if (value !== undefined) properties[`--${token}`] = value;
  }
  const { foreground } = tokens;
  if (foreground !== undefined)
    for (const token of FOREGROUND_FOLLOWERS) properties[`--${token}`] = foreground;
  const secondary = tokens['muted-foreground'];
  if (secondary !== undefined) properties['--ata-text-secondary'] = secondary;
  return properties;
}
