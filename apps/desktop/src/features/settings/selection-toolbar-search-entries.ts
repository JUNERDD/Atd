import { rendererPlatform, supportsModifierDoubleTap } from '../../window-state';
import type { SettingsSearchEntry } from './settings-search-index';

const hasAdvancedToolbar = () => rendererPlatform() !== 'win32';

/**
 * General › Selection toolbar, in page order (`selection-toolbar-settings.tsx` and its row
 * components mark the anchors). The HUD entry requires support for the toolbar double-tap mode.
 */
export const selectionToolbarSearchEntries: readonly SettingsSearchEntry[] = [
  {
    id: 'selection-toolbar',
    section: 'general',
    anchor: 'settings-selection-toolbar',
    label: 'selectionToolbar.enabled',
    description: 'selectionToolbar.enabledDescription',
    keywords: 'search.keywords.selectionToolbar',
  },
  {
    id: 'selection-toolbar-activation',
    section: 'general',
    anchor: 'settings-selection-toolbar-activation',
    label: 'selectionToolbar.activation.title',
    description: 'selectionToolbar.activation.description',
    keywords: 'search.keywords.selectionToolbarActivation',
  },
  {
    id: 'selection-toolbar-hud',
    section: 'general',
    anchor: 'settings-selection-toolbar-hud',
    label: 'selectionToolbar.hud.title',
    description: 'selectionToolbar.hud.description',
    keywords: 'search.keywords.selectionToolbarHud',
    available: () => hasAdvancedToolbar() && supportsModifierDoubleTap(),
  },
  {
    id: 'selection-toolbar-small-icon',
    section: 'general',
    anchor: 'settings-selection-toolbar-small-icon',
    label: 'selectionToolbar.smallIcon.title',
    keywords: 'search.keywords.selectionToolbarSmallIcon',
    available: hasAdvancedToolbar,
  },
  {
    id: 'selection-toolbar-position',
    section: 'general',
    anchor: 'settings-selection-toolbar-position',
    label: 'selectionToolbar.position.title',
    keywords: 'search.keywords.selectionToolbarPosition',
    available: hasAdvancedToolbar,
  },
  {
    id: 'selection-toolbar-apps',
    section: 'general',
    anchor: 'settings-selection-toolbar-apps',
    label: 'selectionToolbar.excluded.title',
    description: 'selectionToolbar.excluded.description',
    keywords: 'search.keywords.selectionToolbarApps',
    available: hasAdvancedToolbar,
  },
];
