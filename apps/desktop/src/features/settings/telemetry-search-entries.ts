import type { SettingsSearchEntry } from './settings-search-index';

/** General › Privacy & telemetry, in page order (`telemetry-settings.tsx` marks the anchors). */
export const telemetrySearchEntries: readonly SettingsSearchEntry[] = [
  {
    id: 'telemetry-usage',
    section: 'general',
    anchor: 'settings-telemetry-usage',
    label: 'telemetry.usage.title',
    description: 'telemetry.usage.description',
    keywords: 'search.keywords.telemetryUsage',
  },
  {
    id: 'telemetry-crash',
    section: 'general',
    anchor: 'settings-telemetry-crash',
    label: 'telemetry.crash.title',
    description: 'telemetry.crash.description',
    keywords: 'search.keywords.telemetryCrash',
  },
  {
    id: 'telemetry-preview',
    section: 'general',
    anchor: 'settings-telemetry-preview',
    label: 'telemetry.preview.rowTitle',
    description: 'telemetry.preview.rowDescription',
    keywords: 'search.keywords.telemetryPreview',
  },
];
