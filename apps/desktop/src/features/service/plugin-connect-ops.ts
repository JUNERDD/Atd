import {
  settingFields,
  type MarketplaceCatalogEntry,
  type McpApprovalRequestResult,
  type PluginDetail,
  type PluginInstallPreview,
  type PluginSettings,
  type SettingField,
} from '@atd/agent-contracts';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import type { ExtensionMcpRow } from './extension-rows';
import { serviceApi } from './extension-writes';
import type { PluginConnectRequest } from './plugin-connect-bus';
import { asInstallPreview, asPluginDetail } from './plugin-rows';
import type { SettingDraft, SettingIssue } from './plugin-settings-draft';
import { MARKETPLACE_CATALOG_KEY, pickMarketplaceText } from './use-marketplace-catalog';
import { asMcpState } from './use-service';

export type ConnectStep =
  | 'loading'
  | 'loadError'
  | 'instant'
  | 'account'
  | 'browser'
  | 'retry'
  | 'form'
  | 'tenantLogin'
  | 'tenantBrowser'
  | 'localCheck'
  | 'localMissing'
  | 'localReady'
  | 'localDenied'
  | 'success'
  | 'tenantSuccess';

export interface PrerequisiteCheckItem {
  command: string;
  ready: boolean;
  via?: 'path' | 'bundled';
  label?: string;
  installUrl?: string;
  installCommand?: string;
  authHint?: string;
}

export type ApprovalDenialReason = Extract<McpApprovalRequestResult, { approved: false }>['reason'];
type LocalesMap = Readonly<Record<string, Readonly<Record<string, string>>>> | undefined;

export interface ConnectState {
  step: ConnectStep;
  busy: boolean;
  inlineError: string;
  detail: PluginDetail | null;
  preview: PluginInstallPreview | null;
  installed: boolean;
  addedInSession: boolean;
  serverId: string | null;
  authUrl: string | null;
  authMode: string;
  authOrigin: 'oauth' | 'tenant';
  fields: SettingField[];
  draft: SettingDraft;
  issues: Record<string, SettingIssue>;
  cleared: ReadonlySet<string>;
  storedSettings: PluginSettings | null;
  prereqs: PrerequisiteCheckItem[];
  deniedReason: ApprovalDenialReason | null;
}

export function initialConnectState(
  request: PluginConnectRequest,
  entry: MarketplaceCatalogEntry | null,
): ConnectState {
  return {
    step: 'loading',
    busy: false,
    inlineError: '',
    detail: null,
    preview: null,
    installed: Boolean(entry?.installed) || request.mode === 'auth' || request.mode === 'config',
    addedInSession: false,
    serverId: request.serverId ?? entry?.mcpServerIds[0] ?? null,
    authUrl: null,
    authMode: 'oauth',
    authOrigin: 'oauth',
    fields: [],
    draft: {},
    issues: {},
    cleared: new Set(),
    storedSettings: null,
    prereqs: [],
    deniedReason: null,
  };
}

const LOCALE_REF = /^%([A-Za-z0-9._-]+)%$/;
const BARE_COMMAND = /^[A-Za-z0-9._-]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function resolveLocaleText(locales: LocalesMap, text: string, language: string): string {
  const key = LOCALE_REF.exec(text)?.[1];
  if (!key || !locales) return text;
  const base = language.split('-')[0] ?? language;
  for (const tag of [language, base, 'en']) {
    const table = Object.hasOwn(locales, tag) ? locales[tag] : undefined;
    if (table && Object.hasOwn(table, key)) return table[key] ?? text;
  }
  return text;
}

/** Resolves `%key%` titles and descriptions in a preview settings schema for `language`. */
export function localizePreviewSchema(
  schema: Record<string, unknown>,
  locales: LocalesMap,
  language: string,
): Record<string, unknown> {
  if (!locales) return schema;
  const mapNode = (node: Record<string, unknown>) => ({
    ...node,
    ...(typeof node.title === 'string'
      ? { title: resolveLocaleText(locales, node.title, language) }
      : {}),
    ...(typeof node.description === 'string'
      ? { description: resolveLocaleText(locales, node.description, language) }
      : {}),
  });
  const root = mapNode(schema);
  if (!isRecord(schema.properties)) return root;
  const properties: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (!isRecord(prop)) {
      properties[key] = prop;
      continue;
    }
    const next: Record<string, unknown> = mapNode(prop);
    if (Array.isArray(prop.oneOf)) {
      next.oneOf = prop.oneOf.map((branch) => (isRecord(branch) ? mapNode(branch) : branch));
    }
    properties[key] = next;
  }
  return { ...root, properties };
}

function safeHttpsUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? value : undefined;
  } catch {
    return undefined;
  }
}

function prerequisitesOf(
  entry: MarketplaceCatalogEntry | null,
  preview: PluginInstallPreview | null,
  language: string,
): Array<Omit<PrerequisiteCheckItem, 'ready' | 'via'>> {
  const build = <T>(
    list: readonly {
      command: string;
      label?: T;
      installUrl?: string;
      installCommand?: string;
      authHint?: T;
    }[],
    textOf: (value: T) => string,
  ) =>
    list.map((item) => ({
      command: item.command,
      ...(item.label ? { label: textOf(item.label) } : {}),
      ...(safeHttpsUrl(item.installUrl) ? { installUrl: item.installUrl } : {}),
      ...(item.installCommand ? { installCommand: item.installCommand } : {}),
      ...(item.authHint ? { authHint: textOf(item.authHint) } : {}),
    }));
  if (entry?.prerequisites?.length) {
    return build(entry.prerequisites, (text) => pickMarketplaceText(text, language));
  }
  const locales = preview?.plugin.atd?.locales;
  if (preview?.plugin.atd?.prerequisites?.length) {
    return build(preview.plugin.atd.prerequisites, (text) =>
      resolveLocaleText(locales, text, language),
    );
  }
  const seen = new Set<string>();
  return (preview?.plugin.components ?? []).flatMap((item) => {
    if (item.kind !== 'mcp' || item.transport.type !== 'stdio') return [];
    const command = item.transport.command.trim();
    if (!BARE_COMMAND.test(command) || seen.has(command)) return [];
    seen.add(command);
    return [{ command }];
  });
}

export function invalidatePluginQueries() {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: MARKETPLACE_CATALOG_KEY }),
    queryClient.invalidateQueries({ queryKey: bridgeKeys.serviceLists }),
  ]);
}

export async function readMcpRow(serverId: string): Promise<ExtensionMcpRow | undefined> {
  return asMcpState(await serviceApi().mcpStatus()).servers.find((r) => r.serverId === serverId);
}

/** Resolves the primary server id for a plugin across explicit hint, detail, catalog, preview, and status. */
export async function resolveServerId(
  preferred: string | null,
  pluginId: string,
  detail: PluginDetail | null,
  preview: PluginInstallPreview | null,
  entry: MarketplaceCatalogEntry | null,
): Promise<string | null> {
  if (preferred) return preferred;
  const fromDetail = detail?.items.find((item) => item.kind === 'mcp')?.name;
  if (fromDetail) return fromDetail;
  if (entry?.mcpServerIds[0]) return entry.mcpServerIds[0];
  const httpComp = preview?.plugin.components.find(
    (c) => c.kind === 'mcp' && c.transport.type === 'http',
  );
  const anyComp = httpComp ?? preview?.plugin.components.find((c) => c.kind === 'mcp');
  if (anyComp) return `${pluginId}:${anyComp.name}`;
  const status = asMcpState(await serviceApi().mcpStatus());
  return status.servers.find((row) => row.pluginId === pluginId)?.serverId ?? null;
}

export async function checkLocalPrerequisites(
  entry: MarketplaceCatalogEntry | null,
  preview: PluginInstallPreview | null,
  language: string,
): Promise<{ items: PrerequisiteCheckItem[]; allReady: boolean }> {
  const meta = prerequisitesOf(entry, preview, language);
  if (meta.length === 0) return { items: [], allReady: true };
  const response = await serviceApi().checkPluginPrerequisites(meta.map((item) => item.command));
  const byCmd = new Map(response.results.map((item) => [item.command, item]));
  const items: PrerequisiteCheckItem[] = meta.map((item) => {
    const hit = byCmd.get(item.command);
    return { ...item, ready: hit?.ready ?? false, ...(hit?.via ? { via: hit.via } : {}) };
  });
  return { items, allReady: items.every((item) => item.ready) };
}

export interface LoadedConnectSession {
  step: ConnectStep;
  detail: PluginDetail | null;
  preview: PluginInstallPreview | null;
  installed: boolean;
  serverId: string | null;
  fields: SettingField[];
  storedSettings: PluginSettings | null;
  prereqs: PrerequisiteCheckItem[];
}

function pickConnectFlow(
  mode: 'add' | 'auth' | 'config',
  installed: boolean,
  entry: MarketplaceCatalogEntry | null,
  row: ExtensionMcpRow | undefined,
): 'instant' | 'oauth' | 'form' | 'local' {
  if (mode === 'config') return 'form';
  const needsApproval =
    entry?.connectionState === 'needs_approval' ||
    row?.approval === 'required' ||
    row?.approval === 'changed';
  if (mode === 'auth') return entry?.setupKind === 'local' || needsApproval ? 'local' : 'oauth';
  if (installed) {
    if (entry?.connectionState === 'needs_config') return 'form';
    return entry?.setupKind === 'local' || needsApproval ? 'local' : 'oauth';
  }
  return entry?.setupKind ?? 'oauth';
}

/** Loads plugin detail, preview, settings schema, or local prerequisites for the initial step. */
export async function loadConnectSession(
  request: PluginConnectRequest,
  entry: MarketplaceCatalogEntry | null,
  language: string,
): Promise<LoadedConnectSession> {
  const mode = request.mode ?? 'add';
  const detail =
    entry?.installed || mode === 'auth' || mode === 'config' || !entry
      ? await serviceApi()
          .plugin(request.pluginId)
          .then(asPluginDetail)
          .catch(() => null)
      : null;
  const installed = detail !== null || Boolean(entry?.installed);
  const serverId = await resolveServerId(
    request.serverId ?? null,
    request.pluginId,
    detail,
    null,
    entry,
  ).catch(() => null);
  const row =
    mode === 'auth' && serverId ? await readMcpRow(serverId).catch(() => undefined) : undefined;
  const flow = pickConnectFlow(mode, installed, entry, row);
  const base = {
    detail,
    preview: null,
    installed,
    serverId,
    fields: [],
    storedSettings: null,
    prereqs: [],
  };
  if (flow === 'instant' || flow === 'oauth') {
    return { ...base, step: flow === 'instant' ? 'instant' : 'account' };
  }
  if (flow === 'form') {
    const storedSettings = detail?.settings ?? null;
    let schema = storedSettings?.schema;
    let preview: PluginInstallPreview | null = null;
    if (!schema) {
      preview = asInstallPreview(
        await serviceApi().previewPlugin({ kind: 'catalog', id: request.pluginId }),
      );
      schema = localizePreviewSchema(
        preview.plugin.atd?.settings?.schema ?? {},
        preview.plugin.atd?.locales,
        language,
      );
    }
    return {
      ...base,
      preview,
      storedSettings,
      fields: settingFields(schema).fields,
      step: 'form',
    };
  }
  const preview =
    !installed || !entry?.prerequisites?.length
      ? asInstallPreview(
          await serviceApi().previewPlugin({ kind: 'catalog', id: request.pluginId }),
        )
      : null;
  const checked = await checkLocalPrerequisites(entry, preview, language);
  return {
    ...base,
    preview,
    prereqs: checked.items,
    step: checked.allReady ? 'localReady' : 'localMissing',
  };
}
