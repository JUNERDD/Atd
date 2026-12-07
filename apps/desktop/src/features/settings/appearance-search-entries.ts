import { rendererPlatform } from '../../window-state';
import type { SettingsSearchEntry } from './settings-search-index';

const isDarwin = () => rendererPlatform() === 'darwin';
const CROSS_PLATFORM_PANEL_BACKGROUND_ROWS = new Set(['transparency', 'tone', 'tint']);

/**
 * The rows of General › Panel background (`panel-background-rows.tsx` and
 * `panel-background-glass.tsx`), in page order; each opens the sub-page at its row. The Liquid
 * Glass rows show only on macOS 26; elsewhere their entries open the page at its top.
 */
const panelBackgroundEntries = (
  [
    ['transparency', 'panelTransparency'],
    ['tone', 'panelTone'],
    ['tint', 'panelTint'],
    ['variant', 'liquidGlass'],
    ['blur', 'panelBlur'],
    ['refractionWidth', 'panelRefraction'],
    ['refractionStrength', 'panelRefraction'],
  ] as const
).map(([row, keywords]): SettingsSearchEntry => ({
  id: `panel-background-${row}`,
  section: 'general',
  page: 'panelBackground',
  anchor: `panel-background-${row}`,
  label: `panelBackground.${row}.title`,
  description: `panelBackground.${row}.description`,
  keywords: `search.keywords.${keywords}`,
  ...(CROSS_PLATFORM_PANEL_BACKGROUND_ROWS.has(row) ? {} : { available: isDarwin }),
}));

/**
 * General › Appearance, in page order (`appearance-row.tsx`, `color-theme-row.tsx`, the Interface
 * layout row (`interface-layout-page.tsx`), `panel-background-summary-row.tsx`,
 * `glow-effects-row.tsx` and `result-markdown-row.tsx`), with
 * the panel background's sub-page after its row.
 */
export const appearanceSearchEntries: readonly SettingsSearchEntry[] = [
  {
    id: 'appearance-theme',
    section: 'general',
    anchor: 'settings-appearance',
    label: 'shortcuts.appearance.title',
    description: 'shortcuts.appearance.description',
    keywords: 'search.keywords.appearance',
  },
  {
    id: 'appearance-color-theme',
    section: 'general',
    anchor: 'settings-color-theme',
    label: 'colorTheme.title',
    description: 'colorTheme.description',
    keywords: 'search.keywords.colorTheme',
  },
  {
    id: 'appearance-interface-layout',
    section: 'general',
    anchor: 'settings-interface-layout',
    label: 'interfaceLayout.title',
    description: 'interfaceLayout.description',
    keywords: 'search.keywords.interfaceLayout',
  },
  {
    id: 'appearance-panel-background',
    section: 'general',
    anchor: 'settings-panel-background',
    label: 'panelBackground.title',
    description: 'panelBackground.description',
    keywords: 'search.keywords.panelBackground',
  },
  ...panelBackgroundEntries,
  {
    id: 'appearance-glow-effects',
    section: 'general',
    anchor: 'settings-glow-effects',
    label: 'shortcuts.glowEffects.title',
    description: 'shortcuts.glowEffects.description',
    keywords: 'search.keywords.glowEffects',
  },
  {
    id: 'appearance-result-markdown',
    section: 'general',
    anchor: 'settings-result-markdown',
    label: 'shortcuts.resultMarkdown.title',
    description: 'shortcuts.resultMarkdown.description',
    keywords: 'search.keywords.resultMarkdown',
  },
];
