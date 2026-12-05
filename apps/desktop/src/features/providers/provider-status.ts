import type { TFunction } from 'i18next';
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  Info,
  Pause,
  Unplug,
  type LucideIcon,
} from 'lucide-react';
import type { Connection } from '../../client/providers/schema';

function isChatGPT(connection: Connection): boolean {
  return connection.provider === 'openai' && connection.authType === 'oauth';
}

/**
 * The connection's full status line ("API key saved · Not yet verified"), which the status mark's
 * tooltip shows and the row's open button carries as its accessible description.
 */
export function providerStatusDescription(
  connection: Connection,
  verified: boolean,
  t: TFunction<'providers'>,
): string {
  const issue = connection.credentialIssue;
  if (!connection.connected) return t('connections.status.disconnected');
  if (issue)
    return t(
      connection.authType === 'oauth'
        ? issue === 'unreadable'
          ? 'connections.status.oauthUnreadable'
          : 'connections.status.oauthMissing'
        : issue === 'unreadable'
          ? 'connections.status.credentialUnreadable'
          : 'connections.status.credentialMissing',
    );
  if (isChatGPT(connection) && connection.chatgptUsagePaused) return t('chatgpt.paused');
  if (isChatGPT(connection) && !connection.chatgptPlanEnabled) return t('chatgpt.planDisabled');
  if (connection.authType === 'oauth') return t('connections.status.oauth');
  if (connection.authType === 'none')
    return t('connections.status.noKey', { baseUrl: connection.baseUrl });
  if (connection.authType === 'ambient') return t('connections.status.ambient');
  return t(verified ? 'connections.status.apiKeyVerified' : 'connections.status.apiKeyUnverified');
}

export type ProviderStatusTone = 'ok' | 'warning' | 'danger' | 'muted';

/**
 * How the status mark draws a connection's state. States that ask the user to act (disconnected,
 * a credential issue, a paused or disabled ChatGPT plan) carry a `label` shown beside the icon;
 * routine ones (verified, not yet verified, signed in, no key, cloud credentials) have none and
 * show their icon alone. Not yet verified is a neutral dashed circle, not a warning.
 */
export interface ProviderStatus {
  tone: ProviderStatusTone;
  icon: LucideIcon;
  label?: string;
}

export function providerStatus(
  connection: Connection,
  verified: boolean,
  t: TFunction<'providers'>,
): ProviderStatus {
  if (!connection.connected)
    return { tone: 'muted', icon: Unplug, label: t('connections.status.badge.disconnected') };
  if (connection.credentialIssue)
    return {
      tone: 'danger',
      icon: CircleX,
      label: t(
        connection.authType === 'oauth'
          ? 'connections.status.badge.oauthCredentialIssue'
          : 'connections.status.badge.credentialIssue',
      ),
    };
  if (isChatGPT(connection) && connection.chatgptUsagePaused)
    return { tone: 'warning', icon: Pause, label: t('connections.status.badge.paused') };
  if (isChatGPT(connection) && !connection.chatgptPlanEnabled)
    return { tone: 'warning', icon: Info, label: t('connections.status.badge.planDisabled') };
  if (connection.authType === 'oauth') return { tone: 'ok', icon: CircleCheck };
  if (connection.authType === 'none' || connection.authType === 'ambient')
    return { tone: 'muted', icon: Info };
  return verified ? { tone: 'ok', icon: CircleCheck } : { tone: 'muted', icon: CircleDashed };
}
