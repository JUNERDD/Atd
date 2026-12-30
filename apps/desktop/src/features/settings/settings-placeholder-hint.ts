import type { SettingsPageTarget } from './settings-navigation';
import type { SettingsSectionId } from './settings-sections';
import type { SettingsAppsTarget, SettingsInstallReviewTarget } from './use-settings-section';

/**
 * Optional sub-view hint for `SettingsPagePlaceholder` when a deep link or search target will
 * open a non-default view on the section's first render (before its lazy chunk or snapshot lands).
 */
export type SettingsPlaceholderHint =
  | 'aliases'
  | 'telemetry-preview'
  | 'editor'
  | 'installed-apps'
  | 'app-detail'
  | 'plugin-detail'
  | 'extension-page';

export interface SettingsPlaceholderTargets {
  commandTarget?: unknown;
  memoryTarget?: unknown;
  automationTarget?: unknown;
  extensionTarget?: unknown;
  pluginTarget?: unknown;
  reviewTarget?: SettingsInstallReviewTarget | null;
  appsTarget?: SettingsAppsTarget | null;
  pageTarget?: SettingsPageTarget | null;
}

/** Resolves the initial sub-view shape a section will open into while loading or suspending. */
export function resolveSettingsPlaceholderHint(
  section: SettingsSectionId,
  targets: SettingsPlaceholderTargets,
): SettingsPlaceholderHint | undefined {
  switch (section) {
    case 'privacy':
      return targets.pageTarget?.section === 'privacy' &&
        targets.pageTarget.page === 'telemetryPreview'
        ? 'telemetry-preview'
        : undefined;
    case 'providers':
      return targets.pageTarget?.section === 'providers' &&
        targets.pageTarget.page === 'modelAliases'
        ? 'aliases'
        : undefined;
    case 'commands':
      return targets.commandTarget ? 'editor' : undefined;
    case 'automations':
      return targets.automationTarget ? 'editor' : undefined;
    case 'memory':
      return targets.memoryTarget ? 'editor' : undefined;
    case 'extensions':
      if (targets.appsTarget?.appId) return 'app-detail';
      if (targets.appsTarget) return 'installed-apps';
      if (targets.pluginTarget) return 'plugin-detail';
      if (targets.reviewTarget)
        return 'previewId' in targets.reviewTarget ? 'extension-page' : 'plugin-detail';
      if (targets.extensionTarget) return 'extension-page';
      return undefined;
    case 'general':
    case 'agent':
    case 'permissions':
    case 'computer':
    case 'diagnostics':
    case 'about':
      return undefined;
  }
}
