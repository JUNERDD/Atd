import type { TFunction } from 'i18next';
import {
  TELEMETRY_KINDS,
  type TelemetryKind,
  type TelemetryStatusResponse,
} from '@atd/agent-contracts';
import { TELEMETRY_DISABLED_KEYS, isEnvDisabledReason } from './use-telemetry-status';

const ACTIVE_FIELDS = {
  usage: 'effectiveUsageActive',
  performance: 'effectivePerformanceActive',
  advanced: 'effectiveAdvancedActive',
  crash: 'effectiveCrashActive',
} as const satisfies { [K in TelemetryKind]: `effective${Capitalize<K>}Active` };

export function activeChannels(status: TelemetryStatusResponse) {
  return TELEMETRY_KINDS.filter((kind) => status[ACTIVE_FIELDS[kind]]);
}

/** Whether any telemetry data can actually leave this Mac over the network. */
export function isSendingToNetwork(status: TelemetryStatusResponse): boolean {
  return (
    !status.debugLocalOnly &&
    status.effectiveDisabledReason === null &&
    activeChannels(status).length > 0
  );
}

export function isLocalDebugMode(status: TelemetryStatusResponse): boolean {
  return status.debugLocalOnly && !isEnvDisabledReason(status.effectiveDisabledReason);
}

export function statusOverviewCopy(status: TelemetryStatusResponse, t: TFunction<'settings'>) {
  if (isLocalDebugMode(status)) {
    return {
      title: t('telemetry.status.debugLocalOnly.title'),
      description: t('telemetry.status.debugLocalOnly.description'),
    };
  }
  if (status.effectiveDisabledReason !== null) {
    const keys = TELEMETRY_DISABLED_KEYS[status.effectiveDisabledReason];
    return { title: t(keys.title), description: t(keys.description) };
  }
  const count = activeChannels(status).length;
  return count
    ? {
        title: t('telemetry.status.sharing', { count }),
        description: t('telemetry.preview.statusNotes.active'),
      }
    : {
        title: t('telemetry.status.off'),
        description: t('telemetry.preview.statusNotes.off'),
      };
}

export function channelBadge(status: TelemetryStatusResponse, kind: TelemetryKind) {
  if (!status[`${kind}Enabled`])
    return { tone: 'gray', key: 'telemetry.preview.badges.off' } as const;
  if (isLocalDebugMode(status))
    return { tone: 'blue', key: 'telemetry.preview.badges.localOnly' } as const;
  if (status[ACTIVE_FIELDS[kind]] && status.effectiveDisabledReason === null)
    return { tone: 'green', key: 'telemetry.preview.badges.active' } as const;
  return { tone: 'amber', key: 'telemetry.preview.badges.notSent' } as const;
}
