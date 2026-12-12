import type {
  PluginDetail,
  PluginItem,
  PluginSummary,
  PluginSurfaceSummary,
} from '@atd/agent-contracts';
import {
  localize,
  type InstalledPlugin,
  type PluginDiagnostic,
  type ResolvedItem,
  type ResolvedPlugin,
} from '@atd/plugin-kit';
import { isAppPlugin } from '../apps/app-plugin.js';
import { AppOverlayStore } from '../apps/plugin/overlay-store.js';
import { LedgerNotFound } from '../ledger.js';
import { redactMcpEndpoint } from '../mcp/endpoint-redaction.js';
import { automationDiagnostics } from './automations.js';
import { mapPluginComponents } from './components.js';
import { developmentOf } from './development-state.js';
import { hookModeDiagnostics } from './hooks/mode-diagnostics.js';
import type { PluginHost, PluginView } from './host.js';
import { CORE_PLUGIN, hostItemKey, SHARED_PLUGIN } from './host-plugins.js';
import { instructionBudgetDiagnostics } from './instructions-section.js';
import { componentText, pluginTextLanguage, type ItemText } from './item-text.js';
import { pluginPresets } from './presets.js';
import { ruleTimeoutDiagnostics } from './rules-timeouts.js';
import { PluginSettingsStore, pluginSettingsView } from './settings/index.js';
import { themeDiagnostics } from './themes.js';
import { layoutDiagnostics } from './contributions/layout.js';
import { triggerDiagnostics } from './triggers/index.js';

/** The app overlays a summary reads (apps/plugin/overlay-store.ts). */
export type AppOverlayLookup = Pick<AppOverlayStore, 'find'>;

/**
 * The wire summary of one resolved plugin, with mapping diagnostics when there are any. The
 * runtime's content hash binds only the trusted tier (C3 v2), which no client shows yet. A user
 * app that became a plugin shows its app's name and current version (C38 §4), which only its
 * overlay knows: its `plugin.json` names it by app id.
 */
export function toSummary(
  plugin: ResolvedPlugin,
  apps: AppOverlayLookup,
  extra: readonly PluginDiagnostic[] = [],
): PluginSummary {
  const { runtimeContentHash: _trustedOnly, ...summary } = plugin;
  const app = plugin.origin === 'installed' ? apps.find(plugin.id) : undefined;
  const diagnostics = [...plugin.diagnostics, ...extra];
  return {
    ...summary,
    needsConfig: summary.needsConfig || diagnostics.some((d) => d.code === 'needs-config'),
    ...(app ? { displayName: app.name, app: { version: app.currentVersion } } : {}),
    diagnostics,
  };
}

export function findPlugin(view: PluginView, id: string): ResolvedPlugin {
  const plugin = view.catalog.plugins.find((entry) => entry.id === id);
  if (!plugin) throw new LedgerNotFound('Plugin', id);
  return plugin;
}

export function findInstalled(view: PluginView, id: string): InstalledPlugin {
  const installed = view.installed.find((entry) => entry.id === id);
  if (!installed) throw new TypeError(`Invalid request: "${id}" is a built-in plugin.`);
  return installed;
}

/**
 * Items of installed and shared plugins are toggled or duplicated, never edited (D8); System's
 * items are restored rather than edited. Only Personal items are editable.
 */
function isReadOnly(plugin: ResolvedPlugin): boolean {
  return plugin.origin === 'installed' || plugin.id === SHARED_PLUGIN || plugin.id === CORE_PLUGIN;
}

/**
 * What an item shows: an installed component's own text (plugins/item-text.ts), else what its
 * host store reported.
 */
function itemText(
  view: PluginView,
  installed: InstalledPlugin | undefined,
  item: ResolvedItem,
  language: string,
): ItemText {
  const component = installed?.plugin.components.find(
    (entry) => entry.kind === item.kind && entry.name === item.localName,
  );
  if (installed && component) return componentText(installed, component, language);
  const key = hostItemKey(item.pluginId, item.kind, item.localName);
  const title = view.host.titles.get(key);
  const description = view.host.descriptions.get(key) ?? '';
  return title === undefined ? { description } : { title, description };
}

function toItem(
  view: PluginView,
  plugin: ResolvedPlugin,
  installed: InstalledPlugin | undefined,
  item: ResolvedItem,
  language: string,
): PluginItem {
  const { title, description } = itemText(view, installed, item, language);
  const component = installed?.plugin.components.find(
    (entry) => entry.kind === item.kind && entry.name === item.localName,
  );
  const mcp =
    component?.kind === 'mcp'
      ? (() => {
          const endpoint = redactMcpEndpoint(component.transport);
          return {
            transport: component.transport.type,
            ...(endpoint ? { endpoint } : {}),
            oauth: component.transport.type === 'http' && component.transport.oauth !== undefined,
            headerNames:
              component.transport.type === 'http'
                ? Object.keys(component.transport.headers).map((header) => header.slice(0, 256))
                : [],
          };
        })()
      : undefined;
  return {
    pluginId: item.pluginId,
    kind: item.kind,
    localName: item.localName,
    name: item.name,
    ...(title === undefined ? {} : { title: title.slice(0, 256) }),
    description: (mcp ? (mcp.endpoint ?? '') : description).slice(0, 4000),
    itemEnabled: item.itemEnabled,
    enabled: item.enabled,
    ...(item.blockedBy ? { blockedBy: item.blockedBy } : {}),
    readOnly: isReadOnly(plugin),
    ...(mcp === undefined ? {} : { mcp }),
  };
}

/**
 * The plugin's surfaces in manifest order, each with its item's own switch (C36). A user app has
 * none to switch: its one window opens through the app (C38 §2), so its `surface:main` item stays
 * a read-only item of the page.
 */
function surfaceSummaries(
  view: PluginView,
  installed: InstalledPlugin,
  language: string,
): PluginSurfaceSummary[] {
  if (isAppPlugin(installed)) return [];
  const items = new Map(
    view.catalog.items
      .filter((item) => item.pluginId === installed.id && item.kind === 'surface')
      .map((item) => [item.localName, item]),
  );
  return installed.plugin.components.flatMap((component) => {
    const item = component.kind === 'surface' ? items.get(component.name) : undefined;
    if (component.kind !== 'surface' || !item) return [];
    const { title } = component;
    const text =
      title === undefined ? '' : localize(installed.plugin.atd?.locales, title, language);
    return [
      {
        name: component.name,
        type: component.type,
        ...(text ? { title: text.slice(0, 4000) } : {}),
        enabled: item.itemEnabled,
      },
    ];
  });
}

/**
 * One plugin with its items, user config and config state. Sensitive values are reported only as
 * set or not; non-sensitive ones with their stored value. Mapping diagnostics (skipped
 * components, substitution problems), instructions over their cap, themes whose definition
 * fails its schema, automations the automation engine cannot list, triggers that cannot run as
 * declared, presets in effect that cannot apply and settings problems (settings/index.ts) join
 * the plugin's own. A plugin installed from a local folder carries its development mode, and one
 * that declares a settings schema its settings, and one with surfaces lists them.
 */
export async function pluginDetail(
  host: PluginHost,
  view: PluginView,
  id: string,
): Promise<PluginDetail> {
  const plugin = findPlugin(view, id);
  const installed = view.installed.find((entry) => entry.id === id);
  const language = installed ? await pluginTextLanguage(host.dataDir, host.log) : 'en';
  const items = view.catalog.items
    .filter((item) => item.pluginId === id)
    .map((item) => toItem(view, plugin, installed, item, language));
  const apps = await AppOverlayStore.for(host.dataDir, host.log);
  if (!installed) return { plugin: toSummary(plugin, apps), items, userConfig: [], config: {} };
  const scoped: PluginView = { ...view, installed: [installed] };
  const mapped = await mapPluginComponents(
    host,
    scoped,
    new Set(['skill', 'agent', 'command', 'mcp']),
  );
  const { presets, diagnostics: presetDiagnostics } = await pluginPresets(host.dataDir, view, id);
  const stored = view.state.config[id] ?? {};
  const secrets = (await host.secretsSet([installed]))[id] ?? [];
  const config: PluginDetail['config'] = {};
  for (const option of installed.plugin.userConfig) {
    const value = Object.hasOwn(stored, option.key) ? stored[option.key] : undefined;
    config[option.key] = option.sensitive
      ? { set: secrets.includes(option.key) }
      : value === undefined
        ? { set: false }
        : { set: true, value };
  }
  const development = await developmentOf(host.dataDir, installed);
  const presentation = installed.plugin.atd?.detail;
  const surfaces = surfaceSummaries(view, installed, language);
  const { settings, diagnostics: settingDiagnostics } = await pluginSettingsView(
    await PluginSettingsStore.for(host.dataDir, host.log),
    installed,
    language,
  );
  return {
    plugin: toSummary(plugin, apps, [
      ...(mapped.diagnostics.get(id) ?? []),
      ...instructionBudgetDiagnostics(view, id),
      ...ruleTimeoutDiagnostics(id, installed.revision),
      ...themeDiagnostics(view, id),
      ...layoutDiagnostics(view, id),
      ...automationDiagnostics(view, id),
      ...triggerDiagnostics(view, id),
      ...hookModeDiagnostics(view, id),
      ...presetDiagnostics,
      ...settingDiagnostics,
    ]),
    manifest: installed.plugin.manifest,
    ...(presentation ? { presentation } : {}),
    resolved: installed.resolved,
    items,
    userConfig: installed.plugin.userConfig,
    config,
    ...(presets.length ? { presets } : {}),
    ...(development ? { development } : {}),
    ...(settings ? { settings } : {}),
    ...(surfaces.length ? { surfaces } : {}),
  };
}
