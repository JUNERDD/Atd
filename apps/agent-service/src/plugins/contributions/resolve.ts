import {
  builtinEntryId,
  CONTRIBUTION_SLOTS,
  DEFAULT_LAYOUT_SETTING,
  layoutKey,
  pluginEntryId,
  SLOTS,
  type AppLanguage,
  type ContributionCommandEntry,
  type ContributionEntry,
  type ContributionSlotId,
  type LayoutSetting,
  type SlotContributions,
  type UiContributionsResponse,
} from '@atd/agent-contracts';
import { localize } from '@atd/plugin-kit';
import type { Logger } from '../../logging.js';
import { readStoredSettings } from '../../settings/store.js';
import { mapPluginComponents } from '../components.js';
import { PluginHost, type PluginView } from '../host.js';
import { pluginTextLanguage } from '../item-text.js';
import { componentsOfKind } from '../kind-components.js';
import {
  arrangeSlot,
  builtinDefaults,
  pluginLayoutClaims,
  type PluginLayoutClaim,
  type SlotDefault,
} from './layout.js';
import { homeEmptyCandidates } from './home-candidates.js';
import { commandPlaces } from './placements.js';

/**
 * `GET /v1/ui/contributions` (T5.3): the built-ins of every contribution slot merged with the
 * enabled plugin commands placed there, arranged by the plugins' layouts and the user's `layout`
 * setting (`layout.ts`), with plugin text resolved for one language (`%key%` from the plugin's
 * locale tables, falling back to English and then to the text as written) and icons normalized.
 * Only listed, enabled commands appear: one that failed to map is reported on its plugin's page
 * instead. The `homeEmpty` slot's candidates come from `home-candidates.ts`. Computed on every
 * request from the catalog, like the command list.
 */

/** A command entry before its slot decides its key and visibility. */
type CommandData = Omit<ContributionCommandEntry, 'kind' | 'id' | 'key' | 'hidden'>;

interface PlacedCommand {
  id: string;
  data: CommandData;
  slots: readonly ContributionSlotId[];
}

/** The enabled plugin commands placed in at least one slot, in catalog order. */
async function placedCommands(
  host: PluginHost,
  view: PluginView,
  language: string,
): Promise<PlacedCommand[]> {
  const { commands } = await mapPluginComponents(host, view, new Set(['command']));
  const components = new Map(
    componentsOfKind(view, 'command').map((entry) => [
      `${entry.plugin.id}\0${entry.component.name}`,
      entry,
    ]),
  );
  const placed: PlacedCommand[] = [];
  for (const { item, value } of commands) {
    if (item.kind !== 'command' || !value.enabled) continue;
    const found = components.get(`${item.pluginId}\0${item.localName}`);
    if (!found) continue;
    const { plugin, component } = found;
    const { handler } = component;
    const { slots } = commandPlaces(component);
    if (!slots.length) continue;
    const text = (source: string) => localize(plugin.plugin.atd?.locales, source, language);
    const title = component.title === undefined ? '' : text(component.title);
    placed.push({
      id: pluginEntryId(plugin.id, component.name),
      slots,
      data: {
        pluginId: plugin.id,
        pluginName: (plugin.plugin.manifest.displayName || plugin.id).slice(0, 256),
        commandId: value.id,
        title: (title || component.name).slice(0, 256),
        description: text(component.description).slice(0, 4000),
        ...(value.icon === undefined ? {} : { icon: value.icon }),
        ...(value.symbol === undefined ? {} : { symbol: value.symbol }),
        handler: handler.kind,
        ...(handler.kind === 'view' ? { view: handler.view } : {}),
        ...(handler.kind === 'surface' ? { surface: handler.surface } : {}),
      },
    });
  }
  return placed;
}

function slotContributions(
  slot: ContributionSlotId,
  commands: readonly PlacedCommand[],
  claims: readonly PluginLayoutClaim[],
  user: LayoutSetting,
): SlotContributions {
  const placed = commands.filter((command) => command.slots.includes(slot));
  const builtins = builtinDefaults(slot);
  const at = SLOTS[slot].pluginIndex;
  const defaults: SlotDefault[] = [
    ...builtins.slice(0, at),
    ...placed.map((command) => ({ id: command.id, fixed: false })),
    ...builtins.slice(at),
  ];
  const build = new Map<string, (hidden: boolean) => ContributionEntry>();
  for (const { name, hideable } of SLOTS[slot].builtins) {
    const id = builtinEntryId(name);
    const key = layoutKey(slot, id);
    build.set(id, (hidden) => ({ kind: 'builtin', id, key, hidden, name, hideable }));
  }
  for (const { id, data } of placed) {
    const key = layoutKey(slot, id);
    build.set(id, (hidden) => ({ kind: 'command', id, key, hidden, ...data }));
  }
  const arranged = arrangeSlot(slot, defaults, claims, user);
  return {
    slot,
    entries: arranged.entries.flatMap(({ id, hidden }) => build.get(id)?.(hidden) ?? []),
    ...(arranged.arrangedBy === undefined ? {} : { arrangedBy: arranged.arrangedBy }),
    customized: arranged.customized,
  };
}

/** The stored `layout` setting; unreadable settings show every slot's defaults. */
async function readLayout(dataDir: string, log: Logger): Promise<LayoutSetting> {
  try {
    return (await readStoredSettings(dataDir))?.settings.layout ?? DEFAULT_LAYOUT_SETTING;
  } catch (error) {
    log.warn('The layout setting could not be read; slots show their defaults.', {
      error: error instanceof Error ? error.message : String(error),
    });
    return DEFAULT_LAYOUT_SETTING;
  }
}

/** Every contribution slot's entries, with plugin text in `lang` or the plugin text language. */
export async function uiContributions(
  dataDir: string,
  log: Logger,
  lang?: AppLanguage,
): Promise<UiContributionsResponse> {
  const host = await PluginHost.for(dataDir, log);
  const [view, language, user] = await Promise.all([
    host.view(),
    lang ?? pluginTextLanguage(dataDir, log),
    readLayout(dataDir, log),
  ]);
  const [commands, homeEmpty] = await Promise.all([
    placedCommands(host, view, language),
    homeEmptyCandidates(host, view, language),
  ]);
  const claims = pluginLayoutClaims(view);
  return {
    language,
    slots: CONTRIBUTION_SLOTS.map((slot) => slotContributions(slot, commands, claims, user)),
    homeEmpty,
  };
}
