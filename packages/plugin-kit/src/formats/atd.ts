import validRange from 'semver/ranges/valid.js';
import {
  NET_FETCH_OP,
  type AtdLayout,
  type AtdPlugin,
  type AtdRuntime,
  type AtdSettings,
  type CapabilityDeclaration,
  type RuntimeActivation,
} from '../model/atd.js';
import { isRecord, report, type AdapterContext } from './context.js';
import { readClosed, readClosedList } from './closed.js';
import {
  loadAgents,
  loadHooks,
  loadInstructions,
  loadPresets,
  loadRules,
  loadThemes,
} from './atd-content.js';
import { checkLocaleReferences, loadLocales } from './atd-locales.js';
import { detailTexts, detailWithLocales, loadDetailSections } from './atd-detail.js';
import { loadMcpAuth, loadMcpPolicies, loadPrerequisites } from './atd-mcp.js';
import {
  RawAtdSchema,
  RawCapabilitySchema,
  RawEnginesSchema,
  RawLayoutSchema,
  RawRuntimeSchema,
  RawSettingsSchema,
} from './atd-raw.js';
import { bundleFile, bundleObject, MANIFEST, type AtdState } from './atd-state.js';
import {
  loadAutomations,
  loadCommands,
  loadStatusItems,
  loadSurfaces,
  loadTools,
  loadTriggers,
  loadViews,
} from './atd-ui.js';

/** The Atd extension's namespace in `plugin.json` `extensions`, and its directory (D2). */
export const ATD_NAMESPACE = 'best.atd';

const ACTIVATION_ORDER: readonly RuntimeActivation[] = [
  'onRun',
  'onCommand',
  'onView',
  'onSurface',
  'onTrigger',
];

function loadEngines(ctx: AdapterContext, value: unknown): AtdPlugin['engines'] {
  if (value === undefined) return undefined;
  const engines = readClosed(ctx, RawEnginesSchema, value, 'best.atd.engines', MANIFEST);
  if (engines === null) return undefined;
  if (validRange(engines.atd) === null) {
    report(
      ctx,
      'warning',
      'invalid-component',
      `best.atd.engines.atd "${engines.atd}" is not a semver range; the plugin cannot be enabled.`,
      { path: MANIFEST },
    );
  }
  return { atd: engines.atd };
}

async function loadRuntime(state: AtdState, value: unknown): Promise<AtdRuntime | undefined> {
  if (value === undefined) return undefined;
  const runtime = readClosed(state.ctx, RawRuntimeSchema, value, 'best.atd.runtime', MANIFEST);
  if (runtime === null) return undefined;
  const entry = await bundleFile(state, runtime.entry, 'best.atd.runtime.entry');
  if (entry === null) return undefined;
  const activation = new Set(runtime.activation ?? []);
  return {
    entry,
    activation: ACTIVATION_ORDER.filter((kind) => activation.has(kind)),
    resident: runtime.resident ?? false,
  };
}

/**
 * Capability declarations, sorted by op with sorted, unique hosts. `hosts` belongs to `net.fetch`
 * alone, which cannot do without it; a repeated op is skipped.
 */
function loadCapabilities(state: AtdState, value: unknown, at: string): CapabilityDeclaration[] {
  const declarations: CapabilityDeclaration[] = [];
  for (const raw of readClosedList(state.ctx, RawCapabilitySchema, value, at, MANIFEST)) {
    const component = { kind: 'capability', name: raw.op };
    const fetch = raw.op === NET_FETCH_OP;
    const problem = declarations.some((existing) => existing.op === raw.op)
      ? `Capability "${raw.op}" is declared twice; the later one is skipped.`
      : fetch && raw.hosts === undefined
        ? `Capability "${raw.op}" needs "hosts"; skipped.`
        : !fetch && raw.hosts !== undefined
          ? `Only "${NET_FETCH_OP}" takes "hosts"; capability "${raw.op}" is skipped.`
          : null;
    if (problem !== null) {
      report(state.ctx, 'warning', 'invalid-component', problem, { path: MANIFEST, component });
      continue;
    }
    declarations.push({
      op: raw.op,
      ...(raw.hosts === undefined ? {} : { hosts: [...new Set(raw.hosts)].sort() }),
      purpose: raw.purpose,
    });
  }
  return declarations.sort((a, b) => (a.op < b.op ? -1 : a.op > b.op ? 1 : 0));
}

async function loadSettings(state: AtdState, value: unknown): Promise<AtdSettings | undefined> {
  if (value === undefined) return undefined;
  const at = 'best.atd.contributes.settings';
  const settings = readClosed(state.ctx, RawSettingsSchema, value, at, MANIFEST);
  if (settings === null) return undefined;
  const file = await bundleObject(state, settings.schema, `${at}.schema`);
  return file === null ? undefined : { schema: file.value, source: file.path };
}

function loadLayout(state: AtdState, value: unknown): AtdLayout | undefined {
  if (value === undefined) return undefined;
  const layout = readClosed(
    state.ctx,
    RawLayoutSchema,
    value,
    'best.atd.contributes.layout',
    MANIFEST,
  );
  if (layout === null) return undefined;
  return {
    hide: [...new Set(layout.hide ?? [])],
    order: Object.fromEntries(
      Object.entries(layout.order ?? {}).map(([slot, ids]) => [slot, [...new Set(ids)]]),
    ),
  };
}

/**
 * Reads `extensions["best.atd"]` into `ctx`: its items become components, and the plugin-level
 * fields are returned. Undefined fields are reported and ignored, every path is checked against
 * the plugin root, and each bad entry is skipped on its own. Returns undefined when the value is
 * not an object at all.
 */
export async function loadAtdExtension(
  ctx: AdapterContext,
  value: unknown,
): Promise<AtdPlugin | undefined> {
  if (!isRecord(value)) {
    report(ctx, 'warning', 'invalid-component', 'best.atd must be an object; ignored.', {
      path: MANIFEST,
    });
    return undefined;
  }
  const raw = readClosed(ctx, RawAtdSchema, value, ATD_NAMESPACE, MANIFEST);
  if (raw === null) return undefined;
  const first = ctx.components.length;
  const engines = loadEngines(ctx, raw.engines);
  const state: AtdState = { ctx, hasRuntime: false };
  const runtime = await loadRuntime(state, raw.runtime);
  state.hasRuntime = runtime !== undefined;

  const at = 'best.atd.permissions';
  const permissions = {
    capabilities: loadCapabilities(state, raw.permissions?.capabilities, `${at}.capabilities`),
    hooks: loadHooks(state, raw.permissions?.hooks, `${at}.hooks`),
  };
  const contributes = raw.contributes ?? {};
  const section = (name: string) => `best.atd.contributes.${name}`;
  await loadInstructions(state, contributes.instructions, section('instructions'));
  await loadAgents(state, contributes.agents, section('agents'));
  loadRules(state, contributes.rules, section('rules'));
  await loadThemes(state, contributes.themes, section('themes'));
  loadPresets(state, contributes.presets, section('presets'));
  await loadSurfaces(state, contributes.surfaces, section('surfaces'));
  await loadViews(state, contributes.views, section('views'));
  await loadTools(state, contributes.tools, section('tools'));
  await loadCommands(state, contributes.commands, section('commands'));
  loadStatusItems(state, contributes.statusItems, section('statusItems'));
  loadAutomations(state, contributes.automations, section('automations'));
  loadTriggers(state, contributes.triggers, section('triggers'));
  const settings = await loadSettings(state, contributes.settings);
  const layout = loadLayout(state, contributes.layout);
  const mcpAuth = loadMcpAuth(state, raw.mcpAuth, settings);
  const mcpPolicies = loadMcpPolicies(state, raw.mcpPolicies);
  const prerequisites = loadPrerequisites(state, raw.prerequisites);
  const locales = await loadLocales(state, raw.locales);
  const detailSections = await loadDetailSections(state, contributes.detail);
  const texts = detailTexts(detailSections);
  const detail = detailWithLocales(detailSections, locales, texts);
  checkLocaleReferences(
    state,
    locales,
    ctx.components.slice(first),
    permissions,
    prerequisites,
    texts,
  );
  return {
    ...(engines === undefined ? {} : { engines }),
    ...(runtime === undefined ? {} : { runtime }),
    permissions,
    ...(settings === undefined ? {} : { settings }),
    ...(detail === undefined ? {} : { detail }),
    ...(layout === undefined ? {} : { layout }),
    ...(mcpAuth === undefined ? {} : { mcpAuth }),
    ...(mcpPolicies === undefined ? {} : { mcpPolicies }),
    ...(prerequisites === undefined ? {} : { prerequisites }),
    locales,
  };
}
