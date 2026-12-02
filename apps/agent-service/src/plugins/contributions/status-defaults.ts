import type { StatusSetInput } from '@atd/agent-contracts';
import { localize } from '@atd/plugin-kit';
import type { Logger } from '../../logging.js';
import { mapPluginComponents } from '../components.js';
import { PluginHost } from '../host.js';
import { pluginTextLanguage } from '../item-text.js';
import { componentsOfKind } from '../kind-components.js';
import { commandPlaces } from './placements.js';

/**
 * The menu bar item each enabled plugin shows before it sets one itself (C31): its first enabled
 * `statusItem` component, else its first enabled command placed in `statusItems`, titled by the
 * command and drawn with its SF Symbol. `status.set` overrides it field by field
 * (capabilities/modules/status.ts). Also resolves the command an item names to the service
 * command a click runs. Only commands the service lists count: one that failed to map is reported
 * on its plugin's page, offers no default item, and an item naming it carries no command, so a
 * click opens the plugin's page instead of running a command the run route cannot find.
 */

/** A default item: what `status.set` could have set. */
export type StatusDefault = StatusSetInput;

export interface StatusDefaults {
  /** Each enabled plugin's default item, by plugin id, in catalog order. */
  items: ReadonlyMap<string, StatusDefault>;
  /** The service id of an enabled plugin's enabled command, by its unqualified name. */
  commandId(pluginId: string, command: string): string | undefined;
}

const MAX_TEXT = 64;

export async function statusDefaults(dataDir: string, log: Logger): Promise<StatusDefaults> {
  const host = await PluginHost.for(dataDir, log);
  const [view, language] = await Promise.all([host.view(), pluginTextLanguage(dataDir, log)]);
  const items = new Map<string, StatusDefault>();
  const { commands } = await mapPluginComponents(host, view, new Set(['command']));
  const commandIds = new Map(
    commands.flatMap(({ item, value }): [string, string][] =>
      item.kind === 'command' && value.enabled
        ? [[`${item.pluginId}\0${item.localName}`, value.id]]
        : [],
    ),
  );
  for (const { plugin, component, item } of componentsOfKind(view, 'statusItem')) {
    if (!item.enabled || items.has(plugin.id)) continue;
    const title =
      component.title && localize(plugin.plugin.atd?.locales, component.title, language);
    items.set(plugin.id, {
      ...(title ? { text: title.slice(0, MAX_TEXT) } : {}),
      ...(component.symbol === undefined ? {} : { symbol: component.symbol }),
      ...(component.command === undefined ? {} : { command: component.command }),
    });
  }
  for (const { plugin, component } of componentsOfKind(view, 'command')) {
    if (items.has(plugin.id) || !commandIds.has(`${plugin.id}\0${component.name}`)) continue;
    if (!commandPlaces(component).statusItem) continue;
    const title =
      component.title && localize(plugin.plugin.atd?.locales, component.title, language);
    items.set(plugin.id, {
      text: (title || component.name).slice(0, MAX_TEXT),
      ...(component.symbol === undefined ? {} : { symbol: component.symbol }),
      command: component.name,
    });
  }
  return {
    items,
    commandId: (pluginId, command) => commandIds.get(`${pluginId}\0${command}`),
  };
}
