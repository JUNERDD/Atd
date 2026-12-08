import type { AppLanguage } from '@atd/agent-contracts';
import { OAUTH_PAGE_STYLE, renderOAuthResultPage } from '../oauth-page-shell.js';

export { OAUTH_PAGE_STYLE };

export type OAuthOutcome =
  | { status: 'complete'; planEnabled: boolean; backgroundAllowed: boolean }
  | { status: 'error' | 'cancelled' };

const copy = {
  en: {
    connected: 'ChatGPT is connected',
    identity: 'Signed in to ChatGPT',
    failed: 'Couldn’t finish connecting',
    cancelled: 'Sign-in cancelled',
    limited: 'Your account is signed in. ChatGPT plan usage hasn’t been enabled for Atd.',
    error: 'No new connection was completed. Return to Atd to see the details and try again.',
    cancel: 'Return to Atd whenever you’re ready to connect your account.',
    detailsLabel: 'Connection details',
    account: 'Account',
    signedIn: 'Signed in',
    plan: 'ChatGPT plan',
    enabled: 'Enabled',
    disabled: 'Not enabled',
    background: 'Background use',
    allowed: 'Allowed',
    off: 'Off',
    local: 'Credentials stay in your macOS keychain.',
    usage: 'Manage ChatGPT usage',
  },
  'zh-CN': {
    connected: 'ChatGPT 已连接',
    identity: '已登录 ChatGPT',
    failed: '未能完成连接',
    cancelled: '已取消登录',
    limited: '账号登录成功，但尚未向 Atd 开放 ChatGPT 订阅额度。',
    error: '本次连接未完成。请返回 Atd 查看详细信息，然后重试。',
    cancel: '准备好连接账号时，随时可以返回 Atd 重新登录。',
    detailsLabel: '连接信息',
    account: '账号',
    signedIn: '已登录',
    plan: '订阅额度',
    enabled: '已启用',
    disabled: '未启用',
    background: '后台调用',
    allowed: '已允许',
    off: '已关闭',
    local: '凭据保存在本机 macOS 钥匙串中。',
    usage: '管理 ChatGPT 用量',
  },
} as const;

export function oauthPage(outcome: OAuthOutcome, language: AppLanguage = 'en'): string {
  const t = copy[language];
  const complete = outcome.status === 'complete';
  const plan = complete && outcome.planEnabled;
  const title = complete
    ? plan
      ? t.connected
      : t.identity
    : outcome.status === 'cancelled'
      ? t.cancelled
      : t.failed;
  const description = complete
    ? plan
      ? undefined
      : t.limited
    : outcome.status === 'cancelled'
      ? t.cancel
      : t.error;
  // Only fixed application copy is rendered. Never echo tokens, account data or callback errors.
  return renderOAuthResultPage({
    language,
    target: 'ChatGPT',
    status: outcome.status,
    title,
    ...(description ? { description } : {}),
    ...(complete
      ? {
          detailsLabel: t.detailsLabel,
          rows: [
            { icon: 'account', label: t.account, value: t.signedIn },
            { icon: 'plan', label: t.plan, value: plan ? t.enabled : t.disabled },
            {
              icon: 'background',
              label: t.background,
              value: plan && outcome.backgroundAllowed ? t.allowed : t.off,
            },
          ],
        }
      : {}),
    footer: {
      ...(complete ? { note: t.local } : {}),
      link: { href: 'https://chatgpt.com/settings/usage', label: t.usage },
    },
  });
}
