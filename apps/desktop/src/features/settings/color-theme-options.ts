import {
  BUILTIN_THEME,
  type PanelBackground,
  type PluginThemeDefinition,
  type PluginThemesResponse,
  type ThemeSetting,
} from '@atd/agent-contracts';
import type { Theme } from '../../theme/panel-background/derive';
import { themeContrast } from '../../theme/plugin-theme/derive';

/** Why a theme cannot be chosen, or applied while chosen. */
export type ColorThemeProblem =
  | { kind: 'contrast'; ratio: number; appearance: Theme }
  | { kind: 'off' }
  | { kind: 'invalid' }
  | { kind: 'missing' };

/** One radio of General › Color theme. */
export interface ColorThemeOption {
  /** What the setting stores: `builtin` or the theme's qualified name. */
  value: string;
  /** Null for the built-in theme, whose title and description the page writes itself. */
  plugin: {
    title: string;
    pluginName: string;
    /** Null when the service no longer offers the theme, which then has no preview. */
    definition: PluginThemeDefinition | null;
  } | null;
  /** Null when the theme can be chosen. */
  problem: ColorThemeProblem | null;
}

/**
 * The picker's radios: the built-in theme, then each theme the service offers in catalog order,
 * those whose text fails the contrast check disabled with the reason. A chosen theme the service
 * no longer offers (switched off, invalid or uninstalled) is added last, so the choice still
 * shows as unavailable instead of disappearing. Null until the installed themes load.
 */
export function colorThemeOptions(
  setting: ThemeSetting,
  installed: PluginThemesResponse | null,
  background: PanelBackground,
  accentColor: string,
): ColorThemeOption[] | null {
  if (!installed) return null;
  const options: ColorThemeOption[] = [{ value: BUILTIN_THEME, plugin: null, problem: null }];
  for (const theme of installed.themes) {
    const check = themeContrast(theme, background, accentColor);
    options.push({
      value: theme.name,
      plugin: { title: theme.title, pluginName: theme.pluginName, definition: theme.definition },
      problem: check.readable
        ? null
        : { kind: 'contrast', ratio: check.ratio, appearance: check.appearance },
    });
  }
  const chosen = setting.source;
  if (options.some((option) => option.value === chosen)) return options;
  const unavailable = installed.unavailable.find((theme) => theme.name === chosen);
  // An uninstalled theme is named by its setting alone: `<plugin>:<theme>`.
  const separator = chosen.indexOf(':');
  options.push(
    unavailable
      ? {
          value: chosen,
          plugin: {
            title: unavailable.title,
            pluginName: unavailable.pluginName,
            definition: null,
          },
          problem: { kind: unavailable.reason },
        }
      : {
          value: chosen,
          plugin: {
            title: chosen.slice(separator + 1),
            pluginName: chosen.slice(0, separator),
            definition: null,
          },
          problem: { kind: 'missing' },
        },
  );
  return options;
}
