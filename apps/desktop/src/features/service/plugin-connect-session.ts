import {
  settingFields,
  type MarketplaceCatalogEntry,
  type PluginDetail,
  type PluginInstallPreview,
  type PluginSettings,
  type SettingField,
} from '@atd/agent-contracts';
import type { ExtensionMcpRow } from './extension-rows';
import { serviceApi } from './extension-writes';
import type { PluginConnectRequest } from './plugin-connect-bus';
import {
  checkLocalPrerequisites,
  hasZeroReviewPermissions,
  localizePreviewSchema,
  readMcpRow,
  resolveServerId,
  type ConnectStep,
  type PrerequisiteCheckItem,
} from './plugin-connect-ops';
import { asInstallPreview, asPluginDetail } from './plugin-rows';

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

/**
 * Loads plugin detail, preview, settings schema, or local prerequisites for the initial step.
 * Any uninstalled plugin whose fetched preview declares runtime code, capabilities, or hooks
 * lands on `step: 'review'` regardless of `mode` or flow so permission review is never skipped.
 */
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
  const serverId = installed
    ? await resolveServerId(request.serverId ?? null, request.pluginId, detail, null, entry).catch(
        () => null,
      )
    : (request.serverId ?? entry?.mcpServerIds[0] ?? null);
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

  let preview: PluginInstallPreview | null = null;
  const fetchPreview = async () => {
    if (!preview) {
      preview = asInstallPreview(
        await serviceApi().previewPlugin({ kind: 'catalog', id: request.pluginId }),
      );
    }
    return preview;
  };

  if (!installed && (entry === null || entry.layer > 1)) {
    const loadedPreview = await fetchPreview();
    if (!hasZeroReviewPermissions(loadedPreview)) {
      return { ...base, preview: loadedPreview, step: 'review' };
    }
  }

  if (flow === 'instant' || flow === 'oauth') {
    return { ...base, preview, step: flow === 'instant' ? 'instant' : 'account' };
  }
  if (flow === 'form') {
    const storedSettings = detail?.settings ?? null;
    let schema = storedSettings?.schema;
    if (!schema) {
      const loadedPreview = await fetchPreview();
      if (!installed && !hasZeroReviewPermissions(loadedPreview)) {
        return { ...base, preview: loadedPreview, step: 'review' };
      }
      schema = localizePreviewSchema(
        loadedPreview.plugin.atd?.settings?.schema ?? {},
        loadedPreview.plugin.atd?.locales,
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
  const localPreview = !installed || !entry?.prerequisites?.length ? await fetchPreview() : null;
  if (!installed && localPreview !== null && !hasZeroReviewPermissions(localPreview)) {
    return { ...base, preview: localPreview, step: 'review' };
  }
  const checked = await checkLocalPrerequisites(entry, localPreview, language);
  return {
    ...base,
    preview: localPreview,
    prereqs: checked.items,
    step: checked.allReady ? 'localReady' : 'localMissing',
  };
}
