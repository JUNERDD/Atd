import type { AppLanguage, McpServerConfig } from '@atd/agent-contracts';
import { renderOAuthResultPage, type OAuthResultStatus } from '../oauth-page-shell.js';
import { readCachedPluginTitle } from '../plugins/catalog-cache.js';
import { displayNameOf } from '../plugins/permissions.js';
import type { McpServerRecords } from './server-records.js';

export interface McpOAuthPageOutcome {
  status: OAuthResultStatus;
}

export interface McpOAuthPageTarget {
  /** Human-facing plugin or server name shown in the header, heading, lede, and summary card. */
  name: string;
  /** Distinguishes plugin-owned integrations from user-configured personal MCP servers. */
  kind: 'plugin' | 'server';
  /** Component name inside a multi-server plugin; omitted for single-server plugins. */
  serviceName?: string;
}

const MAX_LABEL_LENGTH = 80;

const copy = {
  en: {
    connected: (name: string) => `${name} is connected`,
    failed: 'Couldn’t finish connecting',
    cancelled: 'Sign-in cancelled',
    cancel: (name: string) => `Return to Atd whenever you’re ready to connect ${name}.`,
    error: 'No new connection was completed. Return to Atd to see the details and try again.',
    detailsLabel: 'Connection details',
    pluginLabel: 'Plugin',
    serverLabel: 'Server',
    account: 'Account',
    signedIn: 'Signed in',
    manage: 'Manage',
    manageValue: 'Settings › Extensions',
    local: 'Credentials stay in your macOS keychain.',
    closeTab: 'You can close this tab.',
    fallbackPlugin: 'Plugin',
    fallbackServer: 'Service',
  },
  'zh-CN': {
    connected: (name: string) => `${name} 已连接`,
    failed: '未能完成连接',
    cancelled: '已取消登录',
    cancel: (name: string) => `准备好连接 ${name} 时，随时可以返回 Atd 重新登录。`,
    error: '本次连接未完成。请返回 Atd 查看详细信息，然后重试。',
    detailsLabel: '连接信息',
    pluginLabel: '插件',
    serverLabel: '服务',
    account: '账号',
    signedIn: '已登录',
    manage: '管理',
    manageValue: '设置 › 扩展',
    local: '凭据保存在本机 macOS 钥匙串中。',
    closeTab: '你可以关闭此标签页。',
    fallbackPlugin: '插件',
    fallbackServer: '服务',
  },
} as const;

function cleanLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_LENGTH);
}

/**
 * Renders the browser callback result page for plugin and personal MCP OAuth sign-ins.
 * Only Atd-owned copy and the local target name are rendered; callback query parameters and
 * errors are never echoed into HTML.
 */
export function mcpOAuthPage(
  target: McpOAuthPageTarget,
  outcome: McpOAuthPageOutcome,
  language: AppLanguage = 'en',
): string {
  const t = copy[language];
  const name =
    cleanLabel(target.name) || (target.kind === 'plugin' ? t.fallbackPlugin : t.fallbackServer);
  const serviceName = target.serviceName ? cleanLabel(target.serviceName) : '';
  const rowTarget = serviceName ? `${name} · ${serviceName}` : name;
  const complete = outcome.status === 'complete';
  const title = complete
    ? t.connected(name)
    : outcome.status === 'cancelled'
      ? t.cancelled
      : t.failed;
  const description = complete
    ? undefined
    : outcome.status === 'cancelled'
      ? t.cancel(name)
      : t.error;
  return renderOAuthResultPage({
    language,
    target: name,
    status: outcome.status,
    title,
    ...(description ? { description } : {}),
    ...(complete
      ? {
          detailsLabel: t.detailsLabel,
          rows: [
            {
              icon: target.kind === 'plugin' ? 'plugin' : 'server',
              label: target.kind === 'plugin' ? t.pluginLabel : t.serverLabel,
              value: rowTarget,
            },
            { icon: 'account', label: t.account, value: t.signedIn },
            { icon: 'manage', label: t.manage, value: t.manageValue },
          ],
        }
      : {}),
    footer: complete ? { note: t.local, hint: t.closeTab } : { hint: t.closeTab },
  });
}

export interface McpOAuthPageContext {
  target: McpOAuthPageTarget;
  language: AppLanguage;
}

/** Resolves the localized display target and app language for one MCP/plugin sign-in page. */
export async function resolveMcpOAuthPageContext(
  records: McpServerRecords,
  dataDir: string,
  resolveLanguage: (() => Promise<AppLanguage>) | undefined,
  record: McpServerConfig,
): Promise<McpOAuthPageContext> {
  const language: AppLanguage = resolveLanguage ? await resolveLanguage().catch(() => 'en') : 'en';
  const source = records.pluginSource(record.serverId);
  if (!source) return { target: { kind: 'server', name: record.serverId }, language };
  const explicitName = source.name !== source.id ? source.name : undefined;
  const name =
    explicitName ??
    displayNameOf(dataDir, source.id) ??
    (await readCachedPluginTitle(dataDir, source.id, language)) ??
    source.name;
  const multiServer =
    records.all().filter((item) => records.pluginSource(item.serverId)?.id === source.id).length >
    1;
  return {
    target: { kind: 'plugin', name, ...(multiServer ? { serviceName: source.localName } : {}) },
    language,
  };
}
