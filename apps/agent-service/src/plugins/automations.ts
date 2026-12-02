import { Value } from 'typebox/value';
import {
  AutomationTriggerSchema,
  MAX_PLUGIN_AUTOMATIONS,
  type AutomationAction,
  type AutomationTrigger,
} from '@atd/agent-contracts';
import {
  installedItemName,
  localize,
  type InstalledPlugin,
  type PluginDiagnostic,
} from '@atd/plugin-kit';
import { pluginAutomationId, type PluginAutomationSource } from '../automations/plugin-layer.js';
import { processTimeZone, scheduleProblem, validTimeZone } from '../automations/schedule.js';
import type { Logger } from '../logging.js';
import { PluginHost, type PluginView } from './host.js';
import { componentText, pluginTextLanguage } from './item-text.js';
import { componentsOfKind, type ComponentOf } from './kind-components.js';
import { pluginCommandId } from './map-commands.js';

/**
 * Installed plugins' automations as the automation engine lists them (automations/plugin-layer.ts),
 * and the diagnostics of the ones it cannot list. A trigger is the host's own
 * (`AutomationTriggerSchema`), except that a schedule or idle trigger without a time zone takes
 * this Mac's. Folder and chain triggers name a registered folder or another automation by ids
 * only this Mac has, so a plugin cannot use them. A command action names a command of the same
 * plugin and runs it as that plugin command (plugins/map-commands.ts); only prompt commands run
 * today, as runtime, view and surface handlers need the plugin runtime and its surfaces.
 */

/** The longest prompt or command input a host automation action holds. */
const MAX_ACTION_TEXT = 20000;
const MAX_NAME = 120;
const MAX_PLUGIN_NAME = 200;

type AutomationComponent = ComponentOf<'automation'>;
type Checked<T> = { value: T } | { diagnostic: PluginDiagnostic };

export interface PluginAutomationRead {
  /** The automations of effective items, in catalog order. */
  sources: PluginAutomationSource[];
  /** By plugin id. */
  diagnostics: Map<string, PluginDiagnostic[]>;
}

function skipped(
  component: AutomationComponent,
  code: 'invalid-component' | 'unsupported-component',
  message: string,
): { diagnostic: PluginDiagnostic } {
  return {
    diagnostic: {
      level: 'warning',
      code,
      message: `Automation "${component.name}" is not listed: ${message}.`,
      component: { kind: 'automation', name: component.name },
    },
  };
}

function hostTrigger(component: AutomationComponent): Checked<AutomationTrigger> {
  const raw = component.trigger;
  if (raw.kind === 'folder')
    return skipped(
      component,
      'unsupported-component',
      'a folder trigger needs a folder of this Mac',
    );
  if (raw.kind === 'automation')
    return skipped(component, 'unsupported-component', 'it follows an automation of this Mac');
  const zoned =
    (raw.kind === 'schedule' || raw.kind === 'idle') && raw.timezone === undefined
      ? { ...raw, timezone: processTimeZone() }
      : raw;
  if (!Value.Check(AutomationTriggerSchema, zoned))
    return skipped(
      component,
      'invalid-component',
      'its trigger is not a valid schedule or idle trigger',
    );
  const problem =
    zoned.kind === 'schedule'
      ? scheduleProblem(zoned, Date.now(), false)
      : zoned.kind === 'idle' && !validTimeZone(zoned.timezone)
        ? 'invalidTimeZone'
        : undefined;
  if (problem === 'invalidTimeZone')
    return skipped(component, 'invalid-component', 'its time zone is not a known IANA time zone');
  if (problem) return skipped(component, 'invalid-component', 'its schedule cannot be read');
  return { value: zoned };
}

function hostAction(
  plugin: InstalledPlugin,
  component: AutomationComponent,
): Checked<AutomationAction> {
  const { action } = component;
  const tooLong = `longer than ${MAX_ACTION_TEXT} characters`;
  if (action.kind === 'prompt')
    return action.prompt.length > MAX_ACTION_TEXT
      ? skipped(component, 'invalid-component', `its prompt is ${tooLong}`)
      : { value: { kind: 'prompt', prompt: action.prompt } };
  const command = plugin.plugin.components.find(
    (entry) => entry.kind === 'command' && entry.name === action.command,
  );
  if (command?.kind !== 'command')
    return skipped(
      component,
      'invalid-component',
      `it runs command "${action.command}", which the plugin does not have`,
    );
  if (command.handler.kind !== 'prompt')
    return skipped(
      component,
      'unsupported-component',
      `its command "${action.command}" needs the plugin runtime, which automations cannot start yet`,
    );
  const input = action.input ?? '';
  if (input.length > MAX_ACTION_TEXT)
    return skipped(component, 'invalid-component', `its command input is ${tooLong}`);
  const commandId = pluginCommandId(installedItemName(plugin, action.command));
  return { value: { kind: 'command', commandId, arguments: {}, input } };
}

function pluginName(view: PluginView, plugin: InstalledPlugin, language: string): string {
  const resolved = view.catalog.plugins.find((entry) => entry.id === plugin.id);
  const name = resolved?.displayName || resolved?.name || plugin.id;
  return localize(plugin.plugin.atd?.locales, name, language).slice(0, MAX_PLUGIN_NAME);
}

/**
 * The automations of `view` with their titles in `language`. Every component is checked, so a
 * plugin's detail reports its broken automations whether or not they are on; only effective items
 * are listed, at most `MAX_PLUGIN_AUTOMATIONS` of them.
 */
export function pluginAutomationsOf(view: PluginView, language: string): PluginAutomationRead {
  const sources: PluginAutomationSource[] = [];
  const diagnostics = new Map<string, PluginDiagnostic[]>();
  const report = (pluginId: string, diagnostic: PluginDiagnostic) =>
    diagnostics.set(pluginId, [...(diagnostics.get(pluginId) ?? []), diagnostic]);
  for (const { plugin, component, item } of componentsOfKind(view, 'automation')) {
    const trigger = hostTrigger(component);
    const action = hostAction(plugin, component);
    if ('diagnostic' in trigger) report(plugin.id, trigger.diagnostic);
    if ('diagnostic' in action) report(plugin.id, action.diagnostic);
    if ('diagnostic' in trigger || 'diagnostic' in action || !item.enabled) continue;
    if (sources.length >= MAX_PLUGIN_AUTOMATIONS) {
      const full = `plugins already list ${MAX_PLUGIN_AUTOMATIONS} automations`;
      report(plugin.id, skipped(component, 'unsupported-component', full).diagnostic);
      continue;
    }
    const title = componentText(plugin, component, language).title || component.name;
    sources.push({
      id: pluginAutomationId(item.name),
      plugin: {
        pluginId: plugin.id,
        pluginName: pluginName(view, plugin, language),
        item: item.name,
      },
      name: title.slice(0, MAX_NAME),
      trigger: trigger.value,
      action: action.value,
      since: plugin.installedAt,
    });
  }
  return { sources, diagnostics };
}

/** The automations installed plugins contribute now, for the automation service. */
export async function readPluginAutomations(
  dataDir: string,
  log: Logger,
): Promise<PluginAutomationSource[]> {
  const host = await PluginHost.for(dataDir, log);
  const [view, language] = await Promise.all([host.view(), pluginTextLanguage(dataDir, log)]);
  return pluginAutomationsOf(view, language).sources;
}

/** Why automations of the plugin `pluginId` are not listed, for its detail. */
export function automationDiagnostics(view: PluginView, pluginId: string): PluginDiagnostic[] {
  const installed = view.installed.filter((plugin) => plugin.id === pluginId);
  return pluginAutomationsOf({ ...view, installed }, 'en').diagnostics.get(pluginId) ?? [];
}
