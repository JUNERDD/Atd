import { useTranslation } from 'react-i18next';
import type { AppSummary, PluginSummary } from '@atd/agent-contracts';
import { COMPONENT_KINDS, usePluginLabels } from './use-plugin-labels';

/** An app as its card in the plugin list shows it (`PluginCard` with `app`). */
export interface PluginListApp {
  id: string;
  name: string;
  description: string;
  /** The current app version. */
  version: number;
  /** The icon's build revision; null shows the generic app icon until `/v1/apps` answers. */
  revision: number | null;
  migrated: boolean;
  /** Permissions an unmigrated app asked for wait for an answer (a migrated app's go through
   * the plugin's capability prompts). */
  waiting: boolean;
}

/** The app as `/v1/apps` lists it. */
export function listedApp(app: AppSummary): PluginListApp {
  return {
    id: app.id,
    name: app.name,
    description: app.description.trim(),
    version: app.currentVersion,
    revision: app.revision,
    migrated: app.migrated,
    waiting: app.consents.length > 0,
  };
}

/**
 * How an app's card reads in the plugin list (C38 §10): the agent source with the app's version
 * ("Agent · v4"), and its contents, its one window first, then what its plugin (once it is one)
 * holds besides that window.
 */
export function usePluginAppLabels() {
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const labels = usePluginLabels();
  return {
    source: (version: number) =>
      [labels.source('agent'), t('extensions.plugins.page.versionLabel', { version })].join(' · '),
    /** Every app has one window, its plugin's one `window` surface (C38 §2). */
    contents: (plugin: Pick<PluginSummary, 'counts'> | null) =>
      [
        tApps('extensions.windows', { count: 1 }),
        ...COMPONENT_KINDS.flatMap((kind) =>
          kind !== 'surface' && plugin?.counts[kind]
            ? [labels.count(kind, plugin.counts[kind])]
            : [],
        ),
      ].join(' · '),
    /**
     * An app's plugin while `/v1/apps` has not answered: the plugin carries the app's name
     * (`displayName`) and version, and exists only once the app migrated (C38 §5); the icon waits
     * for the app list.
     */
    pluginApp: (plugin: PluginSummary, app: { version: number }): PluginListApp => ({
      id: plugin.id,
      name: labels.name(plugin),
      description: labels.description(plugin),
      version: app.version,
      revision: null,
      migrated: true,
      waiting: false,
    }),
  };
}
