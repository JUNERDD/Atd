import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCategory, McpAuthRequiredDetails } from '@atd/agent-contracts';
import { emptyInput } from '../../../client/agent/task-schema';
import { messageOf } from '../../../lib/errors';
import { watchBrowserAuth } from '../../service/plugin-connect-auth-watch';
import { pickMarketplaceText, useMarketplaceCatalog } from '../../service/use-marketplace-catalog';
import { useServiceMcpState } from '../../service/use-service';
import { agentApi } from '../use-agent';
import type { ViewBlock } from './adapter';
import { useTaskTurns } from './turn-context';

export type McpAuthBannerState = 'signIn' | 'config' | 'connected' | 'resumed';

export interface McpAuthBannerModel {
  state: McpAuthBannerState;
  displayName: string;
  icon: string | null;
  category: MarketplaceCategory | undefined;
  pending: boolean;
  issue: string | null;
  showResume: boolean;
  resumeDisabled: boolean;
  connect: () => Promise<void>;
  resume: () => Promise<void>;
}

/**
 * Extracts `mcpAuthRequired` tool details from a turn's steps, deduplicated per `(pluginId,
 * serverId)` so the latest requirement for each server wins while preserving call order.
 */
export function mcpAuthRequiredIn(steps: readonly ViewBlock[]): McpAuthRequiredDetails[] {
  const byKey = new Map<string, McpAuthRequiredDetails>();
  for (const { source } of steps) {
    const data = source.kind === 'tool' ? source.details.data : undefined;
    if (data?.type !== 'mcpAuthRequired') continue;
    const key = `${data.pluginId ?? ''}\0${data.serverId}`;
    byKey.delete(key);
    byKey.set(key, data);
  }
  return [...byKey.values()];
}

/**
 * Drives the 4-state inline transcript banner (`signIn` | `config` | `connected` | `resumed`)
 * for an MCP server that stopped on `auth_required` or `needs_config`. Starts browser OAuth
 * directly for installed OAuth servers (watching until `ready`), or opens the plugin's Settings
 * sub-page for configuration, installation, local launch approval, or manual redirect flows.
 */
export function useMcpAuthBanner(details: McpAuthRequiredDetails, last = true): McpAuthBannerModel {
  const { t, i18n } = useTranslation('tasks');
  const { plugins } = useMarketplaceCatalog();
  const { mcp } = useServiceMcpState();
  const task = useTaskTurns();

  const [connectedLocally, setConnectedLocally] = useState(false);
  const [watchingAuth, setWatchingAuth] = useState(false);
  const [resumed, setResumed] = useState(false);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);

  const mcpRow = mcp?.servers.find((row) => row.serverId === details.serverId);
  const resolvedPluginId = details.pluginId ?? (mcpRow?.pluginId || undefined);
  const catalogEntry = plugins.find(
    (entry) =>
      (resolvedPluginId !== undefined && entry.id === resolvedPluginId) ||
      entry.mcpServerIds.includes(details.serverId),
  );
  const effectivePluginId = resolvedPluginId ?? catalogEntry?.id;
  const language = i18n.resolvedLanguage ?? i18n.language;
  const displayName = catalogEntry
    ? pickMarketplaceText(catalogEntry.title, language)
    : (effectivePluginId ?? details.serverId);

  const liveReady =
    connectedLocally ||
    mcpRow?.state === 'ready' ||
    (catalogEntry?.installed === true &&
      catalogEntry.connectionState === 'ready' &&
      !catalogEntry.needsConfig);

  let state: McpAuthBannerState;
  if (resumed) {
    state = 'resumed';
  } else if (liveReady) {
    state = 'connected';
  } else if (mcpRow?.state === 'auth_required') {
    state = 'signIn';
  } else {
    state = details.reason === 'needs_config' ? 'config' : 'signIn';
  }

  useEffect(() => {
    if (!watchingAuth || liveReady) return;
    return watchBrowserAuth(details.serverId, {
      onReady: () => {
        setWatchingAuth(false);
        setConnectedLocally(true);
      },
      onRetry: () => setWatchingAuth(false),
    });
  }, [details.serverId, liveReady, watchingAuth]);

  const openInSettings = useCallback(async () => {
    try {
      await window.desktop?.settings.openItem(
        effectivePluginId
          ? { section: 'extensions', plugin: effectivePluginId }
          : { section: 'extensions', kind: 'mcp', name: details.serverId },
      );
    } catch (error) {
      setIssue(messageOf(error));
    }
  }, [details.serverId, effectivePluginId]);

  const connect = useCallback(async () => {
    if (pending) return;
    setIssue(null);
    const needsSettingsPage =
      state === 'config' ||
      (catalogEntry !== undefined &&
        (!catalogEntry.installed || catalogEntry.setupKind === 'local')) ||
      mcpRow?.approval === 'required' ||
      mcpRow?.approval === 'changed';
    if (needsSettingsPage) {
      await openInSettings();
      return;
    }
    const service = window.desktop?.service;
    if (service) {
      setPending(true);
      try {
        const auth: unknown = await service.mcpAuthStart(details.serverId);
        const record =
          typeof auth === 'object' && auth !== null ? (auth as Record<string, unknown>) : null;
        if (record?.authenticated === true) {
          await service.mcpConnect?.(details.serverId);
          setConnectedLocally(true);
        } else if (record?.mode === 'manual-redirect' && effectivePluginId) {
          await openInSettings();
        } else {
          setWatchingAuth(true);
        }
      } catch (error) {
        setIssue(messageOf(error));
      } finally {
        setPending(false);
      }
      return;
    }
    await openInSettings();
  }, [
    catalogEntry,
    details.serverId,
    effectivePluginId,
    mcpRow?.approval,
    openInSettings,
    pending,
    state,
  ]);

  const showResume = Boolean(task && last);
  const resumeDisabled = pending || Boolean(task?.busy);

  const resume = useCallback(async () => {
    if (!task || !last || task.busy || pending || resumed) return;
    setPending(true);
    setIssue(null);
    try {
      await agentApi().submit({
        invocationId: crypto.randomUUID(),
        taskId: task.taskId,
        commandId: null,
        commandRevision: null,
        savedRun: null,
        input: {
          ...emptyInput(),
          text: t('mcpAuth.resumePrompt', { name: displayName }),
          chips: [],
        },
        policy: null,
      });
      setResumed(true);
    } catch (error) {
      setIssue(messageOf(error));
    } finally {
      setPending(false);
    }
  }, [displayName, last, pending, resumed, t, task]);

  return {
    state,
    displayName,
    icon: catalogEntry?.icon ?? null,
    category: catalogEntry?.category,
    pending,
    issue,
    showResume,
    resumeDisabled,
    connect,
    resume,
  };
}
