import type { InstalledKindFilter } from './extension-filter-model';

/**
 * Alias for the Installed view's kind filter (`InstalledKindFilter` in `./extension-filter-model`),
 * kept so existing callers importing `PluginListFilter` continue to resolve cleanly.
 */
export type PluginListFilter = InstalledKindFilter;
