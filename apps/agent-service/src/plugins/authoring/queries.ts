import {
  APP_CAPABILITY_OPS,
  builtinEntryId,
  CAPABILITY_MODULES,
  CAPABILITY_PLUGIN_CONSUMER_KINDS,
  CONTRIBUTION_SLOTS,
  FIXED_SLOT_IDS,
  PLUGIN_NATIVE_PLACES,
  slotDescriptor,
  type CapabilityConsumerKind,
  type CapabilityModuleDescriptor,
  type CapabilityOpDescriptor,
  type SlotId,
} from '@atd/agent-contracts';
import { isAgentReservedName, NET_FETCH_OP } from '@atd/plugin-kit';
import { AppOverlayStore } from '../../apps/plugin/overlay-store.js';
import type { ModuleRegistry } from '../../capabilities/registry.js';
import type { PluginHost } from '../host.js';

/**
 * The read-only answers of the `plugin` tool (C40 §10), as compact JSON the model reads: the
 * installed plugins, the host's slots and command places, and the capabilities a plugin's
 * runtime and surfaces may call with their live availability, marking those an app reaches.
 */

/** Characters of a plugin description `list` shows. */
const DESCRIPTION_CHARS = 160;

/** `list`: every installed plugin; agent-built ones say whether this task built them. */
export async function listPlugins(host: PluginHost, taskId: string): Promise<unknown[]> {
  const view = await host.view();
  const apps = await AppOverlayStore.for(host.dataDir, host.log);
  return view.catalog.plugins.flatMap((plugin) => {
    const { source } = plugin;
    if (plugin.origin !== 'installed' || !source) return [];
    const app = source.kind === 'agent' && isAgentReservedName(plugin.id);
    return [
      {
        id: plugin.id,
        name: (app ? apps.find(plugin.id)?.name : plugin.displayName) ?? plugin.name,
        description: plugin.description.slice(0, DESCRIPTION_CHARS),
        source: source.kind,
        enabled: plugin.enabled,
        ...(plugin.review ? { review: plugin.review.state } : {}),
        ...(app ? { app: true } : {}),
        ...(source.kind === 'agent' && !app ? { thisTask: source.taskId === taskId } : {}),
      },
    ];
  });
}

const TOOL_RESULT = 'toolResult:<tool>';

function slotAnswer(slot: string, id: SlotId) {
  const descriptor = slotDescriptor(id);
  return {
    slot,
    accepts: descriptor.accepts,
    builtins: descriptor.builtins.map(({ name, hideable }) => ({
      id: builtinEntryId(name),
      hideable,
    })),
    pluginIndex: descriptor.pluginIndex,
    replaceable: descriptor.replaceable,
    source: descriptor.source,
    layoutPage: descriptor.layoutPage,
  };
}

function isFixedSlot(slot: string): slot is (typeof FIXED_SLOT_IDS)[number] {
  return (FIXED_SLOT_IDS as readonly string[]).includes(slot);
}

/** `slots`: one slot, or every slot with the places a command can ask for. */
export function slotsAnswer(slot: string | undefined): unknown {
  if (slot !== undefined) {
    if (isFixedSlot(slot)) return slotAnswer(slot, slot);
    if (slot.startsWith('toolResult:') && slot.length > 'toolResult:'.length)
      return slotAnswer(slot, `toolResult:${slot.slice('toolResult:'.length)}`);
    throw new Error(
      `"${slot}" is not a slot. Slots: ${[...FIXED_SLOT_IDS, TOOL_RESULT].join(', ')}.`,
    );
  }
  return {
    slots: [
      ...FIXED_SLOT_IDS.map((id) => slotAnswer(id, id)),
      slotAnswer(TOOL_RESULT, 'toolResult:tool'),
    ],
    commandPlacements: [...PLUGIN_NATIVE_PLACES, ...CONTRIBUTION_SLOTS, 'statusItems'],
    layoutIds:
      'best.atd.layout hide/order take a slot id or "<slot>:<entry>", where an entry is builtin.<name> or <pluginId>:<item>.',
  };
}

const PLUGIN_KINDS = new Set<CapabilityConsumerKind>(CAPABILITY_PLUGIN_CONSUMER_KINDS);

function pluginConsumers(consumers: readonly CapabilityConsumerKind[]): CapabilityConsumerKind[] {
  return consumers.filter((kind) => PLUGIN_KINDS.has(kind));
}

/**
 * Whether an app backend calls the op through `ctx`: its grant covers the ops of
 * `APP_CAPABILITY_OPS`, plus `net.fetch` for the hosts under `network.hosts`.
 */
function appReaches(op: string): boolean {
  return Object.hasOwn(APP_CAPABILITY_OPS, op) || op === NET_FETCH_OP;
}

function opAnswer(
  id: string,
  op: CapabilityOpDescriptor,
  consumers: CapabilityConsumerKind[],
  served: boolean | undefined,
  schemas: boolean,
) {
  const { limits } = op;
  return {
    op: id,
    tier: op.tier,
    effect: op.effect,
    ...(op.ui ? { ui: op.ui } : {}),
    consumers,
    ...(appReaches(id) ? { apps: true } : {}),
    timeoutMs: limits.timeoutMs,
    maxInputBytes: limits.maxInputBytes,
    maxOutputBytes: limits.maxOutputBytes,
    ...(limits.maxChunkBytes !== undefined
      ? { streaming: { maxChunkBytes: limits.maxChunkBytes } }
      : {}),
    ...(op.unavailable ? { unavailable: op.unavailable.reason } : {}),
    ...(served === false && !op.unavailable ? { served: false } : {}),
    ...(schemas
      ? { input: op.input, output: op.output, ...(op.chunk ? { chunk: op.chunk } : {}) }
      : {}),
  };
}

/** One module as plugins see it, or null when no plugin may call it. */
function moduleAnswer(
  module: CapabilityModuleDescriptor,
  registry: ModuleRegistry,
  schemas: boolean,
) {
  const serving = registry.serving(module.id);
  const ops = Object.entries(module.ops).flatMap(([id, op]) => {
    const consumers = pluginConsumers(op.consumers ?? module.consumers);
    return consumers.length ? [opAnswer(id, op, consumers, serving?.ops.has(id), schemas)] : [];
  });
  const events = Object.entries(module.events).flatMap(([id, event]) => {
    const consumers = pluginConsumers(event.consumers ?? module.consumers);
    if (!consumers.length) return [];
    return [
      {
        event: id,
        tier: event.tier,
        consumers,
        maxEventBytes: event.maxEventBytes,
        ...(event.unavailable ? { unavailable: event.unavailable.reason } : {}),
        ...(schemas ? { data: event.data } : {}),
      },
    ];
  });
  if (!ops.length && !events.length) return null;
  return { module: module.id, host: module.host, available: serving !== undefined, ops, events };
}

/**
 * `capabilities`: what a plugin's runtime and surfaces may call (`CAPABILITY_MODULES`), which of
 * those an app backend reaches, and whether a host serves each module now; naming a module adds
 * its input and output schemas.
 */
export function capabilitiesAnswer(registry: ModuleRegistry, module: string | undefined): unknown {
  const modules: readonly CapabilityModuleDescriptor[] = Object.values(CAPABILITY_MODULES);
  const declare =
    "Plugins declare each op in plugin.json best.atd.permissions.capabilities as {op, purpose}; net.fetch also lists its hosts. Apps call only the ops marked apps, through ctx: they declare the modules they use in atd-app.json (capabilities with purposes, hosts under network.hosts) and build with the app tool. Tiers: open is never asked; grant asks the user once per plugin and module; gesture runs on the user's own action in the host's panel or prompt; sensitive needs explicit consent with a visible indicator.";
  if (module === undefined)
    return {
      declare,
      modules: modules.flatMap((entry) => moduleAnswer(entry, registry, false) ?? []),
    };
  const named = modules.find((entry) => entry.id === module);
  if (!named)
    throw new Error(
      `"${module}" is not a capability module. Modules: ${modules.map((entry) => entry.id).join(', ')}.`,
    );
  const answer = moduleAnswer(named, registry, true);
  if (!answer) throw new Error(`Plugins cannot call the ${module} module.`);
  return { declare, ...answer };
}
