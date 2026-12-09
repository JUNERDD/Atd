import {
  settingFields,
  type MarketplaceCatalogEntry,
  type PluginDetail,
  type PluginInstallPreview,
  type PluginSettings,
  type PluginSummary,
  type SettingField,
} from '@atd/agent-contracts';
import type { ExtensionMcpConfig } from './extension-detail-rows';
import type { ExtensionMcpRow } from './extension-rows';
import { serviceApi } from './extension-writes';
import {
  hasZeroReviewPermissions,
  localizePreviewSchema,
  prerequisitesOf,
  readMcpRow,
  resolveServerId,
  type ConnectStep,
  type PluginConnectTarget,
  type PrerequisiteCheckItem,
} from './plugin-connect-ops';
import { fetchCatalogPreview } from './plugin-preview-cache';
import { asPluginDetail, pluginIncompatible, pluginNeedsReview } from './plugin-rows';
import { mcpNeedsApproval } from './use-mcp-state-label';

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

const CREDENTIAL_HEADER = /authorization|api[-_]?key|token|secret/i;

function httpOAuthAllowed(
  explicitOAuth: boolean,
  headerNames: readonly string[],
  hasSecret: boolean,
): boolean {
  return explicitOAuth || (!headerNames.some((h) => CREDENTIAL_HEADER.test(h)) && !hasSecret);
}

/**
 * Whether an MCP server authenticates via browser OAuth rather than static/secret headers or stdio.
 * Checks preview components, installed `PluginItem.mcp`, live `ExtensionMcpConfig`, then schema shape.
 */
export function isPluginMcpOAuthCapable(
  detail: PluginDetail | null,
  serverId?: string | null,
  preview?: PluginInstallPreview | null,
  config?: ExtensionMcpConfig | null,
  fieldsOverride?: readonly SettingField[],
): boolean {
  const fields =
    fieldsOverride ?? (detail?.settings ? settingFields(detail.settings.schema).fields : []);
  const secretKeys = fields
    .filter((field) => field.control === 'text' && field.secret)
    .map((field) => field.key);
  const hasSecret = secretKeys.length > 0;

  const previewMcp = preview?.plugin.components.filter((c) => c.kind === 'mcp') ?? [];
  const manifestName = preview?.plugin.manifest.name ?? '';
  const matchedPreview =
    previewMcp.find(
      (c) =>
        c.name === serverId ||
        `${manifestName}:${c.name}` === serverId ||
        (detail !== null && `${detail.plugin.id}:${c.name}` === serverId),
    ) ?? previewMcp[0];
  if (matchedPreview) {
    const { transport } = matchedPreview;
    return (
      transport.type === 'http' &&
      httpOAuthAllowed(transport.oauth !== undefined, Object.keys(transport.headers), hasSecret)
    );
  }

  const detailMcp = detail?.items.filter((item) => item.kind === 'mcp') ?? [];
  const detailItem =
    detailMcp.find((item) => item.name === serverId || item.localName === serverId) ?? detailMcp[0];
  if (detailItem?.mcp) {
    return (
      detailItem.mcp.transport === 'http' &&
      httpOAuthAllowed(detailItem.mcp.oauth, detailItem.mcp.headerNames, hasSecret)
    );
  }

  if (config) {
    return (
      config.transport !== 'stdio' &&
      (config.auth === 'oauth' || config.auth === 'none') &&
      httpOAuthAllowed(config.auth === 'oauth', config.headerNames, hasSecret)
    );
  }

  if (!hasSecret) return true;
  return (
    secretKeys.length === 1 &&
    secretKeys[0] === 'clientSecret' &&
    fields.some((field) => field.control === 'text' && !field.secret && field.key === 'clientId')
  );
}

/**
 * Whether an enabled MCP row is a known non-optional OAuth server with no Keychain token
 * (`oauthSignedIn === false`): requires explicit OAuth certainty (`setupKind === 'oauth'`, bundle
 * `mcp.oauth === true`, or explicit logout in this visit) so public HTTP `form` plugins like
 * ReadMe are never misclassified before a live 401.
 */
export function isSignedOutRequiredOAuthRow(
  detail: PluginDetail | null,
  catalogEntry: MarketplaceCatalogEntry | null,
  row: ExtensionMcpRow,
  loggedOutIds?: ReadonlySet<string>,
): boolean {
  if (row.oauthSignedIn !== false || catalogEntry?.authOptional === true) return false;
  if (catalogEntry?.setupKind === 'oauth') return true;
  if (loggedOutIds?.has(row.serverId)) return true;
  return (
    detail?.items.some((i) => i.kind === 'mcp' && i.name === row.serverId && i.mcp?.oauth) ?? false
  );
}

export type ConnectLoadingVariant = 'form' | 'review' | 'local' | 'action';

/**
 * Predicts the incoming connect card layout synchronously from `(target, entry)` so the delayed
 * loading placeholder reserves the target step's geometry instead of jumping from a 1-line spinner.
 */
export function resolveConnectLoadingVariant(
  target: PluginConnectTarget,
  entry: MarketplaceCatalogEntry | null,
): ConnectLoadingVariant {
  const mode = target.mode ?? 'add';
  if (mode === 'config') return 'form';
  if (mode === 'add' && !entry?.installed) {
    if (entry === null || entry.layer > 1) return 'review';
    if (entry.setupKind === 'form') return 'form';
    if (entry.setupKind === 'local') return 'local';
    return 'action';
  }
  if (entry?.setupKind === 'local' || entry?.connectionState === 'needs_approval') return 'local';
  if (
    !target.forceReauth &&
    entry?.connectionState === 'needs_config' &&
    entry.setupKind === 'form'
  ) {
    return 'form';
  }
  return 'action';
}

function pickConnectFlow(
  mode: 'add' | 'auth' | 'config',
  installed: boolean,
  entry: MarketplaceCatalogEntry | null,
  detail: PluginDetail | null,
  serverId: string | null,
  row: ExtensionMcpRow | undefined,
  forceReauth = false,
): 'instant' | 'oauth' | 'form' | 'local' {
  if (forceReauth) return 'oauth';
  if (mode === 'config') return 'form';
  const needsApproval =
    entry?.connectionState === 'needs_approval' ||
    (row !== undefined && mcpNeedsApproval(row.approval));
  if (mode === 'auth' || installed) {
    if (entry?.setupKind === 'local' || needsApproval) return 'local';
    const hasForm = Boolean(detail?.settings) || entry?.setupKind === 'form';
    const needsForm =
      detail?.plugin.needsConfig ||
      entry?.connectionState === 'needs_config' ||
      !isPluginMcpOAuthCapable(detail, serverId);
    return hasForm && needsForm ? 'form' : 'oauth';
  }
  return entry?.setupKind ?? 'oauth';
}

/**
 * Loads plugin detail, preview, settings schema, or local prerequisites for the initial step.
 * Any uninstalled plugin whose fetched preview declares runtime code, capabilities, or hooks
 * lands on `step: 'review'` regardless of `mode` or flow so permission review is never skipped.
 */
export async function loadConnectSession(
  request: PluginConnectTarget,
  entry: MarketplaceCatalogEntry | null,
  language: string,
): Promise<LoadedConnectSession> {
  const mode = request.mode ?? 'add';
  const detail =
    entry?.installed || mode !== 'add' || !entry
      ? await serviceApi()
          .plugin(request.pluginId)
          .then(asPluginDetail)
          .catch(() => null)
      : null;
  const installed = detail !== null || Boolean(entry?.installed);
  const serverId = installed
    ? await resolveServerId(request.serverId ?? null, request.pluginId, detail, null, entry).catch(
        () => null,
      )
    : (request.serverId ?? entry?.mcpServerIds[0] ?? null);
  const row =
    mode === 'auth' && serverId ? await readMcpRow(serverId).catch(() => undefined) : undefined;
  const flow = pickConnectFlow(mode, installed, entry, detail, serverId, row, request.forceReauth);
  const base = {
    detail,
    preview: null,
    installed,
    serverId,
    fields: [],
    storedSettings: null,
    prereqs: [],
  };

  let preview: PluginInstallPreview | null = null;
  const fetchPreview = async () => (preview ??= await fetchCatalogPreview(request.pluginId, entry));

  const reviewFor = (loaded: PluginInstallPreview | null): LoadedConnectSession | null =>
    !installed && loaded && !hasZeroReviewPermissions(loaded)
      ? { ...base, preview: loaded, step: 'review' }
      : null;

  if (!installed && (entry === null || entry.layer > 1)) {
    const review = reviewFor(await fetchPreview());
    if (review) return review;
  }

  if (flow === 'instant' || flow === 'oauth') {
    return { ...base, preview, step: flow === 'instant' ? 'instant' : 'account' };
  }
  if (flow === 'form') {
    const storedSettings = detail?.settings ?? null;
    let schema = storedSettings?.schema;
    if (!schema) {
      const loadedPreview = await fetchPreview();
      const review = reviewFor(loadedPreview);
      if (review) return review;
      const { atd } = loadedPreview.plugin;
      schema = localizePreviewSchema(atd?.settings?.schema ?? {}, atd?.locales, language);
    }
    return { ...base, preview, storedSettings, fields: settingFields(schema).fields, step: 'form' };
  }
  const localPreview = !installed ? await fetchPreview() : null;
  const review = reviewFor(localPreview);
  if (review) return review;
  const checked = await checkLocalPrerequisites(entry, localPreview, language);
  return {
    ...base,
    preview: localPreview,
    prereqs: checked.items,
    step: checked.allReady ? 'localReady' : 'localMissing',
  };
}

/**
 * Resolves whether an installed plugin currently needs the top-of-page connection/setup card on
 * `ExtensionPluginPage`, and which connect mode (`auth` | `config`) should drive it.
 */
export function resolveInstalledConnectTarget(
  plugin: PluginSummary,
  detail: PluginDetail,
  catalogEntry: MarketplaceCatalogEntry | null,
  mcpRows: readonly ExtensionMcpRow[],
  loggedOutIds?: ReadonlySet<string>,
): PluginConnectTarget | null {
  if (
    !plugin.enabled ||
    pluginIncompatible(plugin) ||
    pluginNeedsReview(plugin) ||
    plugin.origin !== 'installed' ||
    Boolean(plugin.app)
  )
    return null;
  const target = (mode: 'auth' | 'config', serverId?: string): PluginConnectTarget => ({
    pluginId: plugin.id,
    mode,
    ...(serverId ? { serverId } : {}),
  });
  const canConfigure = Boolean(detail.settings) || catalogEntry?.setupKind === 'form';
  if ((plugin.needsConfig || catalogEntry?.connectionState === 'needs_config') && canConfigure) {
    return target('config');
  }
  const pluginRows = mcpRows.filter((row) => row.pluginId === plugin.id);
  const enabledRows = pluginRows.filter((row) => !row.disabled);
  const unloaded = pluginRows.length === 0;
  const fallbackId = catalogEntry?.mcpServerIds[0];
  const approvalRow = enabledRows.find(
    (r) => mcpNeedsApproval(r.approval) || r.state === 'approval_required',
  );
  if (approvalRow || (unloaded && catalogEntry?.connectionState === 'needs_approval')) {
    return target('auth', approvalRow?.serverId ?? fallbackId);
  }
  const authRow = enabledRows.find((r) => r.state === 'auth_required');
  if (authRow || (unloaded && catalogEntry?.connectionState === 'auth_required')) {
    const serverId = authRow?.serverId ?? fallbackId;
    if (isPluginMcpOAuthCapable(detail, serverId)) return target('auth', serverId);
    return canConfigure ? target('config', serverId) : null;
  }
  const catalogOAuthRequired = catalogEntry?.setupKind === 'oauth' && !catalogEntry.authOptional;
  const pendingOAuth = enabledRows.find(
    (r) =>
      (r.state === 'disconnected' || r.state === 'error') &&
      (catalogOAuthRequired || isSignedOutRequiredOAuthRow(detail, catalogEntry, r, loggedOutIds)),
  );
  if (
    pendingOAuth ||
    (unloaded &&
      catalogOAuthRequired &&
      catalogEntry.mcpServerIds.length > 0 &&
      catalogEntry.connectionState !== 'ready')
  ) {
    return target('auth', pendingOAuth?.serverId ?? fallbackId);
  }
  const formError =
    catalogEntry?.setupKind === 'form' ? enabledRows.find((r) => r.state === 'error') : undefined;
  return formError ? target('config', formError.serverId) : null;
}
