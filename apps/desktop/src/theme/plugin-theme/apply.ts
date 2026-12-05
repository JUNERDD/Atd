import { useLayoutEffect, useMemo } from 'react';
import {
  DEFAULT_PANEL_BACKGROUND,
  DEFAULT_THEME_SETTING,
  type PanelBackground,
  type PluginThemesResponse,
  type ThemeSetting,
} from '@atd/agent-contracts';
import { useColorScheme } from '../color-scheme';
import { usePanelSurfaces } from '../panel-background/apply';
import { useSystemAppearance } from '../panel-background/system-appearance';
import { shownPanelBackground, themeChoice, themeProperties, type ThemeChoice } from './derive';

/** What a window's colors derive from; the service's defaults until its settings load. */
export interface ThemeInputs {
  theme: ThemeSetting;
  pluginThemes: PluginThemesResponse | null;
  panelBackground: PanelBackground;
}

/** The chosen theme's standing in this window, redrawn when the system accent color changes. */
export function useThemeChoice(inputs: ThemeInputs | null | undefined): ThemeChoice {
  const { accentColor } = useSystemAppearance();
  const setting = inputs?.theme ?? DEFAULT_THEME_SETTING;
  const installed = inputs?.pluginThemes ?? null;
  const background = inputs?.panelBackground ?? DEFAULT_PANEL_BACKGROUND;
  return useMemo(
    () => themeChoice(setting, installed, background, accentColor),
    [setting, installed, background, accentColor],
  );
}

/**
 * Applies the color theme setting to this window's page: the panel background (with a plugin
 * theme's suggestions while one applies, `usePanelSurfaces`) and, for the appearance the page
 * shows, the theme's tokens as the root element's own custom properties, which take precedence
 * over the stylesheet's `:root` and `.dark` values. Only one appearance fits there, so they are
 * set again before the paint whenever the `dark` class changes. One call per window, in its root
 * component, in place of `usePanelSurfaces`; the call takes the properties away when it unmounts.
 */
export function useAppTheme(inputs: ThemeInputs | null | undefined): void {
  const choice = useThemeChoice(inputs);
  const background = inputs?.panelBackground ?? DEFAULT_PANEL_BACKGROUND;
  const shown = useMemo(() => shownPanelBackground(choice, background), [choice, background]);
  usePanelSurfaces(shown);
  const scheme = useColorScheme();
  const tokens = choice.kind === 'applied' ? choice.theme.definition[scheme] : undefined;
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    const properties = Object.entries(themeProperties(tokens));
    for (const [name, value] of properties) style.setProperty(name, value);
    return () => {
      for (const [name] of properties) style.removeProperty(name);
    };
  }, [tokens]);
}
