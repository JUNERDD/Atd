import type { SettingsSearchEntry } from './settings-search-index';

/** Privacy, in page order. The preview result opens the samples page directly. */
export const telemetrySearchEntries: readonly SettingsSearchEntry[] = [
  {
    id: 'telemetry-usage',
    section: 'privacy',
    anchor: 'settings-telemetry-usage',
    label: 'telemetry.usage.title',
    description: 'telemetry.usage.description',
    keywords: 'search.keywords.telemetryUsage',
  },
  {
    id: 'telemetry-performance',
    section: 'privacy',
    anchor: 'settings-telemetry-performance',
    label: 'telemetry.performance.title',
    description: 'telemetry.performance.description',
    keywords: 'search.keywords.telemetryPerformance',
  },
  {
    id: 'telemetry-advanced',
    section: 'privacy',
    anchor: 'settings-telemetry-advanced',
    label: 'telemetry.advanced.title',
    description: 'telemetry.advanced.description',
    keywords: 'search.keywords.telemetryAdvanced',
  },
  {
    id: 'telemetry-crash',
    section: 'privacy',
    anchor: 'settings-telemetry-crash',
    label: 'telemetry.crash.title',
    description: 'telemetry.crash.description',
    keywords: 'search.keywords.telemetryCrash',
  },
  {
    id: 'telemetry-preview',
    section: 'privacy',
    page: 'telemetryPreview',
    label: 'telemetry.preview.action',
    description: 'telemetry.preview.rowDescription',
    keywords: 'search.keywords.telemetryPreview',
  },
  {
    id: 'privacy-policy',
    section: 'privacy',
    anchor: 'settings-privacy-policy',
    label: 'telemetry.privacyPolicy',
    keywords: 'search.keywords.privacyPolicy',
  },
];
