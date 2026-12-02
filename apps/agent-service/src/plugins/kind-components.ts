import type { InstalledPlugin, PluginComponent, ResolvedItem } from '@atd/plugin-kit';
import type { PluginView } from './host.js';

/** The component variant of one kind. */
export type ComponentOf<K extends PluginComponent['kind']> = Extract<PluginComponent, { kind: K }>;

/** One installed component of a kind with the resolved item that says whether it is effective. */
export interface KindComponent<K extends PluginComponent['kind']> {
  plugin: InstalledPlugin;
  component: ComponentOf<K>;
  item: ResolvedItem;
}

/**
 * The installed components of `kind` in catalog order, each with its resolved item. The kinds only
 * the Atd extension contributes (instructions, rules, themes, automations, presets, ...) need no
 * mapping into another service model, so their owners read them here instead of through
 * `mapPluginComponents`. Every component is returned whether or not it is effective, so lists can
 * show it switched off; callers that act on one check `item.enabled`. A component without a
 * resolved item (the catalog skipped it with a diagnostic) is left out.
 */
export function componentsOfKind<K extends PluginComponent['kind']>(
  view: PluginView,
  kind: K,
): KindComponent<K>[] {
  const items = new Map(
    view.catalog.items
      .filter((item) => item.kind === kind)
      .map((item) => [`${item.pluginId}\0${item.localName}`, item]),
  );
  const found: KindComponent<K>[] = [];
  for (const plugin of view.installed) {
    for (const component of plugin.plugin.components) {
      if (!isKind(component, kind)) continue;
      const item = items.get(`${plugin.id}\0${component.name}`);
      if (item) found.push({ plugin, component, item });
    }
  }
  return found;
}

function isKind<K extends PluginComponent['kind']>(
  component: PluginComponent,
  kind: K,
): component is ComponentOf<K> {
  return component.kind === kind;
}
