import type { TFunction } from 'i18next';
import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
  PluginSettings,
  PluginSettingsRequest,
  SettingField,
} from '@atd/agent-contracts';
import { asMcpConfig, type ExtensionMcpConfig } from './extension-detail-rows';
import { serviceApi } from './extension-writes';
import {
  hasZeroReviewPermissions,
  invalidatePluginQueries,
  readMcpRow,
  resolveServerId,
  type ApprovalDenialReason,
} from './plugin-connect-ops';
import { asInstallPreview, asPluginDetail } from './plugin-rows';
import { checkDraft, type SettingDraft, type SettingIssue } from './plugin-settings-draft';

function hasErrorCode(error: unknown, expected: string, pattern: RegExp): boolean {
  if (typeof error === 'object' && error !== null && Reflect.get(error, 'code') === expected)
    return true;
  return error instanceof Error && pattern.test(error.message);
}

function isOAuthCapable(
  config: ExtensionMcpConfig | null,
  preview: PluginInstallPreview | null,
  fields: readonly SettingField[],
): boolean {
  if (
    preview?.plugin.components.some(
      (c) => c.kind === 'mcp' && c.transport.type === 'http' && c.transport.oauth !== undefined,
    )
  ) {
    return true;
  }
  const hasSecret = fields.some((field) => field.control === 'text' && field.secret);
  if (!config) return !hasSecret;
  if (config.transport === 'stdio') return false;
  if (config.auth === 'oauth') return true;
  if (config.auth !== 'none') return false;
  if (config.headerNames.some((h) => /authorization|api[-_]?key|token|secret/i.test(h))) {
    return false;
  }
  return !hasSecret;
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

export interface ConnectFlowInput {
  pluginId: string;
  installed: boolean;
  detail: PluginDetail | null;
  preview: PluginInstallPreview | null;
  serverId: string | null;
  entry: MarketplaceCatalogEntry | null;
  onInstalled?: (detail: PluginDetail) => void;
}

export { hasZeroReviewPermissions };

/** Thrown when installing a fetched preview requires explicit permission review first. */
export class ReviewRequiredError extends Error {
  constructor(readonly preview: PluginInstallPreview) {
    super('Permission review required before installing this plugin.');
  }
}

/** Installs an explicitly reviewed plugin disabled and opens its Settings page to enable it. */
export async function installReviewedPlugin(
  pluginId: string,
  preview: PluginInstallPreview,
): Promise<PluginDetail> {
  const detail = asPluginDetail(await serviceApi().installPlugin(preview.previewId));
  void invalidatePluginQueries();
  await window.desktop?.settings
    .openItem({ section: 'extensions', plugin: pluginId })
    .catch(() => undefined);
  return detail;
}

/** Installs from the official catalog if needed, refusing unreviewed runtime/permission bundles. */
export async function ensurePluginInstalled(input: {
  pluginId: string;
  installed: boolean;
  detail: PluginDetail | null;
  preview: PluginInstallPreview | null;
  enable: boolean;
  onInstalled?: (detail: PluginDetail) => void;
}): Promise<{ detail: PluginDetail | null; preview: PluginInstallPreview | null; added: boolean }> {
  if (input.installed) return { detail: input.detail, preview: input.preview, added: false };
  const preview =
    input.preview && Date.parse(input.preview.expiresAt) > Date.now() + 5_000
      ? input.preview
      : asInstallPreview(await serviceApi().previewPlugin({ kind: 'catalog', id: input.pluginId }));
  if (!hasZeroReviewPermissions(preview)) {
    throw new ReviewRequiredError(preview);
  }
  const fastEnable =
    input.enable &&
    preview.source.kind === 'catalog' &&
    preview.engine?.compatible !== false &&
    preview.review.stdio.length === 0;
  const detail = asPluginDetail(
    await serviceApi().installPlugin(preview.previewId, fastEnable ? true : undefined),
  );
  input.onInstalled?.(detail);
  void invalidatePluginQueries();
  return { detail, preview, added: true };
}

export type FormSaveOutcome =
  | { kind: 'ready'; detail: PluginDetail; serverId: string | null }
  | { kind: 'tenantLogin'; detail: PluginDetail; serverId: string }
  | { kind: 'localReady'; detail: PluginDetail; serverId: string }
  | { kind: 'error'; detail: PluginDetail | null; serverId: string | null; message: string };

/** Installs if needed, saves form settings, and probes live connection or multi-tenant/BYOA OAuth. */
export async function saveAndProbeForm(
  input: ConnectFlowInput & {
    values: PluginSettingsRequest['values'];
    fields: readonly SettingField[];
    t: TFunction<'plugins'>;
  },
): Promise<{
  outcome: FormSaveOutcome;
  preview: PluginInstallPreview | null;
  added: boolean;
}> {
  const { preview, added } = await ensurePluginInstalled({ ...input, enable: true });
  let saved = asPluginDetail(await serviceApi().setPluginSettings(input.pluginId, input.values));
  if (
    !saved.plugin.enabled &&
    saved.plugin.enableable &&
    (input.installed || hasZeroReviewPermissions(preview))
  ) {
    saved = asPluginDetail(await serviceApi().setPluginEnabled(saved.plugin.id, true));
  }
  void invalidatePluginQueries();
  const target = await resolveServerId(input.serverId, input.pluginId, saved, preview, input.entry);
  if (!target) return { outcome: { kind: 'ready', detail: saved, serverId: null }, preview, added };

  const preRow = await readMcpRow(target).catch(() => undefined);
  if (preRow?.approval === 'required' || preRow?.approval === 'changed') {
    return { outcome: { kind: 'localReady', detail: saved, serverId: target }, preview, added };
  }
  try {
    await serviceApi().mcpConnect(target);
    return { outcome: { kind: 'ready', detail: saved, serverId: target }, preview, added };
  } catch (probeError) {
    const postRow = await readMcpRow(target).catch(() => undefined);
    if (
      postRow?.state === 'approval_required' ||
      hasErrorCode(probeError, 'approval_required', /approval/i)
    ) {
      return { outcome: { kind: 'localReady', detail: saved, serverId: target }, preview, added };
    }
    if (
      postRow?.state === 'auth_required' ||
      hasErrorCode(probeError, 'auth_required', /needs authentication|auth_required/i)
    ) {
      const list = await serviceApi()
        .mcpServers()
        .catch(() => ({ servers: [] }));
      const config =
        list.servers.flatMap((row) => asMcpConfig(row) ?? []).find((c) => c.serverId === target) ??
        null;
      if (isOAuthCapable(config, preview, input.fields)) {
        return {
          outcome: { kind: 'tenantLogin', detail: saved, serverId: target },
          preview,
          added,
        };
      }
    }
    return {
      outcome: {
        kind: 'error',
        detail: saved,
        serverId: target,
        message: humanizeFormError(probeError, input.fields, input.t),
      },
      preview,
      added,
    };
  }
}

export type LocalAllowOutcome =
  | { kind: 'ready' | 'failed'; detail: PluginDetail; serverId: string | null }
  | { kind: 'denied'; detail: PluginDetail; serverId: string; reason: ApprovalDenialReason };

/** Installs (off), enables, requests native macOS launch approval when needed, and connects. */
export async function approveAndConnectLocal(input: ConnectFlowInput): Promise<{
  outcome: LocalAllowOutcome;
  preview: PluginInstallPreview | null;
  added: boolean;
}> {
  const { preview, added } = await ensurePluginInstalled({ ...input, enable: false });
  const enabled = asPluginDetail(await serviceApi().setPluginEnabled(input.pluginId, true));
  void invalidatePluginQueries();
  const target = await resolveServerId(
    input.serverId,
    input.pluginId,
    enabled,
    preview,
    input.entry,
  );
  if (!target) {
    return { outcome: { kind: 'ready', detail: enabled, serverId: null }, preview, added };
  }
  const row = await readMcpRow(target);
  if (!row || row.approval === 'required' || row.approval === 'changed') {
    const approval = await serviceApi().mcpRequestApproval(target);
    if (!approval.approved) {
      const reason = approval.reason ?? 'cancelled';
      return {
        outcome: { kind: 'denied', detail: enabled, serverId: target, reason },
        preview,
        added,
      };
    }
  }
  let kind: 'ready' | 'failed' = 'ready';
  try {
    await serviceApi().mcpConnect(target);
  } catch {
    kind = 'failed';
  }
  return { outcome: { kind, detail: enabled, serverId: target }, preview, added };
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

export async function completeManualOAuth(serverId: string, input: string): Promise<boolean> {
  const result = await serviceApi().mcpAuthComplete(serverId, input.trim());
  if (!result.ok) return false;
  await serviceApi().mcpConnect(serverId);
  return true;
}

/** Installs if needed and resolves the primary server id for OAuth sign-in. */
export async function prepareOAuthServer(input: ConnectFlowInput) {
  const res = await ensurePluginInstalled({ ...input, enable: true });
  const target = await resolveServerId(
    input.serverId,
    input.pluginId,
    res.detail,
    res.preview,
    input.entry,
  );
  return { ...res, serverId: target };
}
