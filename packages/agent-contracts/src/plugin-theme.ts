import { ITEM_NAME_PATTERN, PLUGIN_NAME_PATTERN } from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import { PANEL_TONE_RANGE, PanelTintSchema } from './panel-background.js';
import { PluginIdSchema } from './plugins.js';

/**
 * Plugin themes (design §6, D11): a plugin's `themes` contribution recolors the renderer's theme
 * tokens, separately for light and dark, and may move the panel background's tone and tint within
 * the setting's own ranges, so the shell's native surfaces follow it. A theme changes colors only:
 * no glass, blur, opacity, radius or type. The service checks a definition against
 * `PluginThemeDefinitionSchema` and offers only the ones that pass (`GET /v1/plugin-themes`); the
 * renderer also checks text contrast (`apps/desktop/src/theme/plugin-theme/`) before applying one.
 * Generative view documents keep their own kit and never take a plugin theme.
 */

/** The tokens a theme may set, as `packages/ui/src/styles.css` names them without `--`. */
export const PLUGIN_THEME_TOKENS = [
  'background',
  'foreground',
  'card',
  'popover',
  'primary',
  'primary-foreground',
  'secondary',
  'muted',
  'muted-foreground',
  'accent',
  'destructive',
  'border',
  'input',
  'ring',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
] as const;
export type PluginThemeToken = (typeof PLUGIN_THEME_TOKENS)[number];

/** An opaque sRGB color, `#rrggbb`: surfaces and text, whose contrast is checked. */
const OpaqueColor = Type.String({ pattern: '^#[0-9a-fA-F]{6}$' });
/** `#rrggbb` or `#rrggbbaa`, for the hairlines, field wash and focus ring, which sit over others. */
const Color = Type.String({ pattern: '^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$' });

/** One appearance's colors; a token the theme leaves out keeps the built-in value. */
export const PluginThemeTokensSchema = Type.Object(
  {
    background: Type.Optional(OpaqueColor),
    foreground: Type.Optional(OpaqueColor),
    card: Type.Optional(OpaqueColor),
    popover: Type.Optional(OpaqueColor),
    primary: Type.Optional(OpaqueColor),
    'primary-foreground': Type.Optional(OpaqueColor),
    secondary: Type.Optional(OpaqueColor),
    muted: Type.Optional(OpaqueColor),
    'muted-foreground': Type.Optional(OpaqueColor),
    accent: Type.Optional(OpaqueColor),
    destructive: Type.Optional(OpaqueColor),
    border: Type.Optional(Color),
    input: Type.Optional(Color),
    ring: Type.Optional(Color),
    'chart-1': Type.Optional(OpaqueColor),
    'chart-2': Type.Optional(OpaqueColor),
    'chart-3': Type.Optional(OpaqueColor),
    'chart-4': Type.Optional(OpaqueColor),
    'chart-5': Type.Optional(OpaqueColor),
  },
  { additionalProperties: false },
);
export type PluginThemeTokens = Static<typeof PluginThemeTokensSchema>;

const tone = (theme: keyof typeof PANEL_TONE_RANGE) =>
  Type.Integer({ minimum: PANEL_TONE_RANGE[theme][0], maximum: PANEL_TONE_RANGE[theme][1] });

/**
 * The panel background a theme suggests: the fill's tone per appearance and its tint. A user's own
 * choice of either (anything but the measured recipe's value) takes precedence over it.
 */
export const PluginThemePanelSchema = Type.Object(
  {
    tone: Type.Optional(
      Type.Object(
        { dark: Type.Optional(tone('dark')), light: Type.Optional(tone('light')) },
        { additionalProperties: false },
      ),
    ),
    tint: Type.Optional(PanelTintSchema),
  },
  { additionalProperties: false },
);
export type PluginThemePanel = Static<typeof PluginThemePanelSchema>;

/** A theme component's `definition` (`ThemeComponent` in plugin-kit), validated by the service. */
export const PluginThemeDefinitionSchema = Type.Object(
  {
    light: Type.Optional(PluginThemeTokensSchema),
    dark: Type.Optional(PluginThemeTokensSchema),
    panelBackground: Type.Optional(PluginThemePanelSchema),
  },
  { additionalProperties: false },
);
export type PluginThemeDefinition = Static<typeof PluginThemeDefinitionSchema>;

/** Drops a name pattern's anchors so two can be joined. */
const unanchored = (pattern: string) => pattern.slice(1, -1);

/** An installed plugin's theme, `<plugin>:<theme>`: themes come only from installed plugins. */
export const PluginThemeNameSchema = Type.String({
  minLength: 3,
  maxLength: 193,
  pattern: `^${unanchored(PLUGIN_NAME_PATTERN)}:${unanchored(ITEM_NAME_PATTERN)}$`,
});

/** The built-in colors, which apply whenever the chosen plugin theme cannot. */
export const BUILTIN_THEME = 'builtin';

/**
 * The color theme setting. A plugin theme stays chosen while it is switched off, uninstalled or
 * invalid; the clients then show the built-in colors and mark the choice unavailable, so the
 * theme returns once it can apply again.
 */
export const ThemeSettingSchema = Type.Object(
  { source: Type.Union([Type.Literal(BUILTIN_THEME), PluginThemeNameSchema]) },
  { additionalProperties: false },
);
export type ThemeSetting = Static<typeof ThemeSettingSchema>;

export const DEFAULT_THEME_SETTING: ThemeSetting = { source: BUILTIN_THEME };

/** What names a theme in the picker. */
const ThemeIdentity = {
  /** `<plugin>:<theme>`, the value `ThemeSetting.source` stores. */
  name: PluginThemeNameSchema,
  pluginId: PluginIdSchema,
  /** The plugin's display name; plugin names are never translated. */
  pluginName: Type.String({ minLength: 1, maxLength: 256 }),
  /** The theme's title, resolved from the plugin's locale tables in the plugin text language. */
  title: Type.String({ minLength: 1, maxLength: 256 }),
};

/** An enabled theme whose definition passed the schema. */
export const PluginThemeSchema = Type.Object(
  { ...ThemeIdentity, definition: PluginThemeDefinitionSchema },
  { additionalProperties: false },
);
export type PluginTheme = Static<typeof PluginThemeSchema>;

/**
 * Why an installed theme is not offered: `off` when it or its plugin is switched off or blocked,
 * `invalid` when its definition failed the schema (also a diagnostic on the plugin).
 */
export const PluginThemeUnavailableReasonSchema = Type.Union([
  Type.Literal('off'),
  Type.Literal('invalid'),
]);
export type PluginThemeUnavailableReason = Static<typeof PluginThemeUnavailableReasonSchema>;

export const UnavailablePluginThemeSchema = Type.Object(
  { ...ThemeIdentity, reason: PluginThemeUnavailableReasonSchema },
  { additionalProperties: false },
);
export type UnavailablePluginTheme = Static<typeof UnavailablePluginThemeSchema>;

/**
 * `GET /v1/plugin-themes`: the installed themes in catalog order, the offered ones with their
 * definitions and the rest with the reason, so a chosen theme that cannot apply is still named.
 * Changes are announced with the `extensions` invalidation, like every plugin change.
 */
export const PluginThemesResponseSchema = Type.Object(
  {
    themes: Type.Array(PluginThemeSchema),
    unavailable: Type.Array(UnavailablePluginThemeSchema),
  },
  { additionalProperties: false },
);
export type PluginThemesResponse = Static<typeof PluginThemesResponseSchema>;
