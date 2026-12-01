import type {
  ProviderUsageReport,
  ProviderUsageResponse,
  ServiceConnection,
} from '@atd/agent-contracts';
import {
  deepseekBalance,
  isLoopbackHost,
  isSecureUsageUrl,
  kimiUsage,
  moonshotBalance,
  openRouterCredits,
  type UsageAdapter,
  type UsageRequest,
} from './usage-adapters.js';
import { minimaxUsage, openCodeGoUsage, zhipuUsage } from './usage-plan-adapters.js';

/** The connection fields that decide what it reports as usage; never its credential or state. */
export type UsageIdentity = Pick<
  ServiceConnection,
  'provider' | 'presetId' | 'baseUrl' | 'allowInsecureUsage'
>;

/** What a connection reports and the read that returns it, already bound to a vetted endpoint. */
export interface UsagePlan {
  report: ProviderUsageReport;
  read: UsageAdapter;
}

/**
 * A usage endpoint only the vendor serves. It authenticates with the saved key, so only `hosts`
 * may receive it: a connection pointed at a custom gateway publishes no usage. `origin` serves a
 * connection on the provider's default endpoint.
 */
interface VendorUsage {
  hosts: readonly string[];
  origin: string;
}

type UsageSource = {
  report: ProviderUsageReport;
  /**
   * Presets that hold a pay-as-you-go key the provider's plan endpoint cannot read (the renderer's
   * plan ids in `features/providers/provider-presets*.ts`); legacy records without a preset keep
   * the plan report.
   */
  planlessPresets?: readonly string[];
} & (
  | { vendor?: undefined; read: UsageAdapter }
  | {
      vendor: VendorUsage;
      read: (request: UsageRequest, origin: string) => Promise<ProviderUsageResponse>;
    }
);

const SESSION_WEEKLY: ProviderUsageReport = { kind: 'windows', windows: ['session', 'weekly'] };
const BALANCE: ProviderUsageReport = { kind: 'balance' };
const ZHIPU_HOSTS = ['api.z.ai', 'open.bigmodel.cn'];
const MINIMAX_HOSTS = ['api.minimax.io', 'api.minimax.cn', 'api.minimaxi.com'];

// ChatGPT's SIWC token is scoped to api.openai.com, not the Codex chatgpt.com usage endpoint;
// until a SIWC-supported usage API is verified, every OpenAI connection publishes no usage.
const sources = new Map<string, UsageSource>([
  // Current Kimi Code responses carry the five-hour and weekly limits; older ones add monthly.
  ['kimi-coding', { report: SESSION_WEEKLY, read: kimiUsage }],
  [
    'moonshotai',
    {
      report: BALANCE,
      read: (request) => moonshotBalance(request, 'https://api.moonshot.ai/v1', 'USD'),
    },
  ],
  [
    'moonshotai-cn',
    {
      report: BALANCE,
      read: (request) => moonshotBalance(request, 'https://api.moonshot.cn/v1', 'CNY'),
    },
  ],
  ['deepseek', { report: BALANCE, read: deepseekBalance }],
  ['openrouter', { report: BALANCE, read: openRouterCredits }],
  // Coding Plan connections; a key without a plan reads as a balance in the reserved space.
  [
    'zai',
    {
      report: SESSION_WEEKLY,
      vendor: { hosts: ZHIPU_HOSTS, origin: 'https://api.z.ai' },
      read: zhipuUsage,
    },
  ],
  [
    'zai-coding-cn',
    {
      report: SESSION_WEEKLY,
      vendor: { hosts: ZHIPU_HOSTS, origin: 'https://open.bigmodel.cn' },
      read: zhipuUsage,
    },
  ],
  // The plan endpoint reports a five-hour window and, on plans that have one, a weekly window.
  [
    'minimax',
    {
      report: SESSION_WEEKLY,
      vendor: { hosts: MINIMAX_HOSTS, origin: 'https://api.minimax.io' },
      read: minimaxUsage,
      planlessPresets: ['minimax-api'],
    },
  ],
  [
    'minimax-cn',
    {
      report: SESSION_WEEKLY,
      vendor: { hosts: MINIMAX_HOSTS, origin: 'https://api.minimaxi.com' },
      read: minimaxUsage,
      planlessPresets: ['minimax-cn-api'],
    },
  ],
  [
    'opencode-go',
    {
      report: { kind: 'windows', windows: ['session', 'weekly', 'monthly'] },
      vendor: { hosts: ['opencode.ai'], origin: 'https://opencode.ai' },
      read: openCodeGoUsage,
    },
  ],
]);

/**
 * What a connection reports as usage and how to read it, or `null` when it publishes none. Decided
 * from the provider, preset and endpoint alone, synchronously and before any credential read, so
 * the providers list can declare it and a usage read never sends a key where it must not go.
 */
export function usagePlan(connection: UsageIdentity): UsagePlan | null {
  const source = sources.get(connection.provider);
  if (!source) return null;
  if (connection.presetId && source.planlessPresets?.includes(connection.presetId)) return null;
  const allowInsecure = connection.allowInsecureUsage === true;
  if (connection.baseUrl && !allowInsecure && !isSecureUsageUrl(connection.baseUrl)) return null;
  if (!source.vendor) return { report: source.report, read: source.read };
  const origin = vendorOrigin(connection.baseUrl, source.vendor, allowInsecure);
  if (!origin) return null;
  return { report: source.report, read: (request) => source.read(request, origin) };
}

/** What a connection reports as usage; `null` exactly when a usage read answers `unsupported`. */
export function providerUsageReport(connection: UsageIdentity): ProviderUsageReport | null {
  return usagePlan(connection)?.report ?? null;
}

/** The providers list's `usageReports`: keyed by connection id, omitting those that publish none. */
export function providerUsageReports(
  connections: readonly (UsageIdentity & Pick<ServiceConnection, 'connectionId'>)[],
): Record<string, ProviderUsageReport> {
  return Object.fromEntries(
    connections.flatMap((connection) => {
      const report = providerUsageReport(connection);
      return report ? [[connection.connectionId, report]] : [];
    }),
  );
}

/** The vendor origin that serves usage, or `null` for any other host or an unsafe transport. */
function vendorOrigin(baseUrl: string, vendor: VendorUsage, allowInsecure: boolean): string | null {
  if (!baseUrl) return vendor.origin;
  try {
    const url = new URL(baseUrl);
    const loopback = url.protocol === 'http:' && isLoopbackHost(url.hostname);
    if (
      !allowInsecure &&
      !loopback &&
      (url.protocol !== 'https:' || (url.port && url.port !== '443'))
    )
      return null;
    return vendor.hosts.includes(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}
