import {
  ThinkingLevelSchema,
  type CommandModel,
  type CommandThinkingLevel,
  type ModelAlias,
  type PluginPreset,
  type PluginPresetProblem,
  type ServiceConnection,
} from '@atd/agent-contracts';
import type { PluginDiagnostic } from '@atd/plugin-kit';
import { Value } from 'typebox/value';
import { ConnectionStore } from '../credentials/connections.js';
import { aliasNamed } from '../providers/alias-routes.js';
import { presentConnection } from '../providers/connection-view.js';
import type { PluginView } from './host.js';
import { componentsOfKind, type ComponentOf } from './kind-components.js';

/**
 * Plugin model presets mapped onto this host's run settings (contracts plugin-presets.ts). A role
 * is a model alias by name; an id is a model a connected connection offers, the default connection
 * first. Nothing runs with a preset yet: the plugin page shows the mapping read-only, and each
 * part that cannot apply is reported with the preset and, while the preset is in effect, as the
 * plugin's `preset-unavailable` warning.
 */

/** The saved aliases and connections presets map onto. */
interface ModelChoices {
  aliases: readonly ModelAlias[];
  /** Connected connections, the default first. */
  connections: readonly ServiceConnection[];
}

async function readModelChoices(dataDir: string): Promise<ModelChoices> {
  const { data } = await ConnectionStore.load(dataDir);
  const isDefault = (connection: ServiceConnection) =>
    connection.connectionId === data.defaultConnectionId;
  return {
    aliases: data.aliases ?? [],
    connections: data.connections
      .filter((connection) => connection.connected)
      .sort((a, b) => Number(isDefault(b)) - Number(isDefault(a))),
  };
}

/** The first connection whose models (its catalog, else the provider's, plus its own) list `id`. */
async function connectionOffering(choices: ModelChoices, id: string): Promise<string | null> {
  for (const connection of choices.connections) {
    const { catalog = [] } = await presentConnection(connection);
    if (catalog.some((model) => model.id === id)) return connection.connectionId;
  }
  return null;
}

/**
 * The run model `model` names: its role's alias, else the connection offering its id, else the
 * app default when it names neither. A role without an alias falls back to the id when there is
 * one, and is reported only when nothing applies.
 */
async function presetModel(
  model: ComponentOf<'preset'>['model'],
  choices: ModelChoices,
): Promise<{ model: CommandModel | null; problem: PluginPresetProblem | null }> {
  const role = model?.role;
  const id = model?.id;
  const alias = role === undefined ? undefined : aliasNamed(choices.aliases, role);
  if (alias) return { model: { mode: 'alias', aliasId: alias.id }, problem: null };
  if (id !== undefined) {
    const connectionId = await connectionOffering(choices, id);
    return connectionId
      ? { model: { mode: 'fixed', connectionId, modelId: id }, problem: null }
      : { model: null, problem: { field: 'model', value: id } };
  }
  if (role !== undefined) return { model: null, problem: { field: 'role', value: role } };
  return { model: { mode: 'inherit' }, problem: null };
}

function presetThinking(thinking: string | undefined): CommandThinkingLevel | null {
  if (thinking === undefined) return 'inherit';
  return Value.Check(ThinkingLevelSchema, thinking) ? thinking : null;
}

/** Why a preset part cannot apply, in the plugin diagnostic's words (English, like the kit's). */
function problemText({ field, value }: PluginPresetProblem): string {
  switch (field) {
    case 'role':
      return `no model alias is named "${value}"`;
    case 'model':
      return `no connected provider offers the model "${value}"`;
    case 'thinking':
      return `"${value}" is not a reasoning level this app supports`;
  }
}

/** The `preset-unavailable` warning of a preset in effect whose model or reasoning cannot apply. */
function unavailable(
  preset: ComponentOf<'preset'>,
  problems: readonly PluginPresetProblem[],
): PluginDiagnostic {
  const reasons = problems.map(problemText).join('; ');
  return {
    level: 'warning',
    code: 'preset-unavailable',
    message: `The preset "${preset.name}" cannot be picked as written: ${reasons}.`.slice(0, 2000),
    path: preset.source,
    component: { kind: 'preset', name: preset.name },
  };
}

/** A plugin's presets as mapped here, and warnings for those in effect that cannot apply. */
export interface PluginPresets {
  /** In the plugin's order; empty when it has none. */
  presets: PluginPreset[];
  diagnostics: PluginDiagnostic[];
}

/**
 * `pluginId`'s presets and their diagnostics. A plugin without presets reads no connection
 * settings; a preset that is off reports its problems only on its row.
 */
export async function pluginPresets(
  dataDir: string,
  view: PluginView,
  pluginId: string,
): Promise<PluginPresets> {
  const presets = componentsOfKind(view, 'preset').filter(({ plugin }) => plugin.id === pluginId);
  if (!presets.length) return { presets: [], diagnostics: [] };
  const choices = await readModelChoices(dataDir);
  const mapped = await Promise.all(
    presets.map(async ({ component, item }) => {
      const { model, problem } = await presetModel(component.model, choices);
      const { thinking } = component;
      const thinkingLevel = presetThinking(thinking);
      const problems: PluginPresetProblem[] = [
        ...(problem ? [problem] : []),
        ...(thinking !== undefined && thinkingLevel === null
          ? [{ field: 'thinking' as const, value: thinking }]
          : []),
      ];
      const preset: PluginPreset = {
        name: item.name,
        effective: item.enabled,
        model,
        thinkingLevel,
        problems,
      };
      const diagnostic = item.enabled && problems.length ? unavailable(component, problems) : null;
      return { preset, diagnostic };
    }),
  );
  return {
    presets: mapped.map(({ preset }) => preset),
    diagnostics: mapped.flatMap(({ diagnostic }) => (diagnostic ? [diagnostic] : [])),
  };
}
