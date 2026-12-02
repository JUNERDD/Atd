import type { PluginDetail, PluginSurfaceSummary } from '@atd/agent-contracts';

/** The plugin's `settings` surface while its item is on; a plugin declares at most one. */
export function settingsSurfaceOf(detail: PluginDetail): PluginSurfaceSummary | null {
  return detail.surfaces?.find((entry) => entry.type === 'settings' && entry.enabled) ?? null;
}

/**
 * Whether a plugin page has a Settings tab: the plugin declares settings, asks for config values,
 * or draws a settings page of its own.
 */
export function hasPluginSettings(detail: PluginDetail): boolean {
  return Boolean(detail.settings) || detail.userConfig.length > 0 || !!settingsSurfaceOf(detail);
}
