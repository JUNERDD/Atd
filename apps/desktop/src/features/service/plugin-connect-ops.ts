import type { TFunction } from 'i18next';
import type {
  MarketplaceCatalogEntry,
  McpApprovalRequestResult,
  PluginDetail,
  PluginInstallPreview,
  PluginSettings,
  PluginSettingsRequest,
  SettingField,
} from '@atd/agent-contracts';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import type { ExtensionMcpRow } from './extension-rows';
import { serviceApi } from './extension-writes';
import type { PluginConnectRequest } from './plugin-connect-bus';
import { checkDraft, type SettingDraft, type SettingIssue } from './plugin-settings-draft';
import { MARKETPLACE_CATALOG_KEY, pickMarketplaceText } from './use-marketplace-catalog';
import { asMcpState } from './use-service';

export type ConnectStep =
  | 'loading'
  | 'loadError'
  | 'review'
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

/**
 * Resolves the initial step synchronously when the catalog entry already has everything the first
 * screen needs (uninstalled L1 `instant` or `oauth` plugins in `add` mode), avoiding a 1-frame
 * `loading` state that resizes and shifts the centered dialog on open.
 */
export function resolveInitialConnectStep(
  request: PluginConnectRequest,
  entry: MarketplaceCatalogEntry | null,
): ConnectStep {
  if (
    (request.mode ?? 'add') === 'add' &&
    entry !== null &&
    !entry.installed &&
    entry.layer <= 1 &&
    (entry.setupKind === 'instant' || entry.setupKind === 'oauth')
  ) {
    return entry.setupKind === 'instant' ? 'instant' : 'account';
  }
  return 'loading';
}

export function initialConnectState(
  request: PluginConnectRequest,
  entry: MarketplaceCatalogEntry | null,
): ConnectState {
  return {
    step: resolveInitialConnectStep(request, entry),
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

/** True when a catalog install preview declares zero runtime code, capabilities, and hooks. */
export function hasZeroReviewPermissions(preview: PluginInstallPreview | null): boolean {
  return (
    preview !== null &&
    preview.plugin.atd?.runtime === undefined &&
    preview.review.capabilities.length === 0 &&
    preview.review.hooks.length === 0
  );
}

/** Localizes `%key%` tokens in a preview settings schema using the bundle's `locales` map. */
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

export function resolveConnectCopy(
  entry: MarketplaceCatalogEntry | null,
  detail: PluginDetail | null,
  pluginId: string,
  language: string,
) {
  const title = entry
    ? pickMarketplaceText(entry.title, language)
    : detail?.plugin.displayName || detail?.plugin.name || pluginId;
  const tagline = entry
    ? pickMarketplaceText(entry.tagline, language)
    : detail?.plugin.description || '';
  const summary = entry ? pickMarketplaceText(entry.summary, language) : tagline;
  return { title, tagline, summary };
}

export function applyConnectField(
  prev: ConnectState,
  key: string,
  value: string | boolean,
): ConnectState {
  const { [key]: _dropped, ...issues } = prev.issues;
  return { ...prev, inlineError: '', draft: { ...prev.draft, [key]: value }, issues };
}

export function toggleConnectSecretClear(prev: ConnectState, key: string): ConnectState {
  const cleared = new Set(prev.cleared);
  if (!cleared.delete(key)) cleared.add(key);
  return { ...prev, inlineError: '', cleared, draft: { ...prev.draft, [key]: '' } };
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

/** Translates technical connect failures into plain, jargon-free guidance for the form step. */
export function humanizeFormError(
  error: unknown,
  fields: readonly SettingField[],
  t: TFunction<'plugins'>,
): string {
  const raw = error instanceof Error ? error.message : '';
  const hasSecret = fields.some((field) => field.control === 'text' && field.secret);
  if (/401|unauthorized|invalid.?token|invalid.?key|bad credentials|authentication/i.test(raw)) {
    return hasSecret ? t('connect.form.errors.rejected') : t('connect.form.errors.denied');
  }
  if (/403|forbidden|access denied/i.test(raw)) return t('connect.form.errors.denied');
  if (/timeout|timed out|etimedout/i.test(raw)) return t('connect.form.errors.timeout');
  if (/enotfound|econnrefused|ehostunreach|unreachable|fetch failed|invalid url|host/i.test(raw)) {
    return t('connect.form.errors.unreachable');
  }
  return t('connect.form.errors.generic');
}

export function validateConnectForm(
  fields: readonly SettingField[],
  draft: SettingDraft,
  cleared: ReadonlySet<string>,
  storedSettings: PluginSettings | null,
): {
  values: PluginSettingsRequest['values'];
  issues: Record<string, SettingIssue>;
  firstIssueKey: string | null;
} {
  const isSet = (key: string) => storedSettings?.values[key]?.set === true;
  const checked = checkDraft(fields, draft, (key) => isSet(key) && !cleared.has(key));
  const firstIssueKey = fields.find((field) => checked.issues[field.key])?.key ?? null;
  const values: PluginSettingsRequest['values'] = {};
  for (const field of fields) {
    if (Object.hasOwn(checked.values, field.key)) {
      values[field.key] = checked.values[field.key] ?? null;
    }
  }
  return { values, issues: checked.issues, firstIssueKey };
}
