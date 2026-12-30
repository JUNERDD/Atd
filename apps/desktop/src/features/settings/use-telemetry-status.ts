import { useCallback, useEffect, useState } from 'react';
import type { TelemetryDisabledReason, TelemetryStatusResponse } from '@atd/agent-contracts';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { getTelemetryStatus, TELEMETRY_PREFERENCES } from '../../client/telemetry';

export interface TelemetryStatusState {
  status: TelemetryStatusResponse | null;
  loading: boolean;
  error: boolean;
  refresh: () => void;
}

/** Whether telemetry is hard-vetoed by an operator environment variable (`DNT`, disable flag, offline). */
export function isEnvDisabledReason(reason: TelemetryDisabledReason | null): boolean {
  switch (reason) {
    case 'env_do_not_track':
    case 'env_telemetry_disabled':
    case 'env_offline':
      return true;
    case 'development_mode':
    case 'unconfigured_endpoint':
    case null:
      return false;
  }
}

/** Literal i18n keys for every `TelemetryDisabledReason` value in the `settings` namespace. */
export const TELEMETRY_DISABLED_KEYS = {
  env_do_not_track: {
    title: 'telemetry.status.disabled.env_do_not_track.title',
    description: 'telemetry.status.disabled.env_do_not_track.description',
  },
  env_telemetry_disabled: {
    title: 'telemetry.status.disabled.env_telemetry_disabled.title',
    description: 'telemetry.status.disabled.env_telemetry_disabled.description',
  },
  env_offline: {
    title: 'telemetry.status.disabled.env_offline.title',
    description: 'telemetry.status.disabled.env_offline.description',
  },
  development_mode: {
    title: 'telemetry.status.disabled.development_mode.title',
    description: 'telemetry.status.disabled.development_mode.description',
  },
  unconfigured_endpoint: {
    title: 'telemetry.status.disabled.unconfigured_endpoint.title',
    description: 'telemetry.status.disabled.unconfigured_endpoint.description',
  },
} as const satisfies Record<
  TelemetryDisabledReason,
  {
    title: `telemetry.status.disabled.${TelemetryDisabledReason}.title`;
    description: `telemetry.status.disabled.${TelemetryDisabledReason}.description`;
  }
>;

/**
 * Recheck on page entry (including Forward), preference changes and manual refresh.
 * Only a refresh within the same preferences can keep the last samples on screen.
 */
export function useTelemetryStatus(
  snapshot: SettingsSnapshot | null,
  page: 'overview' | 'telemetryPreview' = 'overview',
): TelemetryStatusState {
  const preferences = Object.values(TELEMETRY_PREFERENCES)
    .map((key) => snapshot?.[key])
    .join(',');
  const [request, setRequest] = useState({ preferences, page });
  const [settled, setSettled] = useState<{
    request: typeof request;
    status: TelemetryStatusResponse | null;
    error: boolean;
  } | null>(null);

  const changed = preferences !== request.preferences;
  if (changed || page !== request.page) {
    setRequest({ preferences, page });
    // Turning a channel off purges its samples, even if the next read is cancelled or fails.
    if (changed) setSettled(null);
  }

  const refresh = useCallback(() => setRequest((current) => ({ ...current })), []);

  useEffect(() => {
    if (!window.desktop?.telemetry) return;
    const controller = new AbortController();
    void getTelemetryStatus(controller.signal)
      .then((status) => {
        if (!controller.signal.aborted) setSettled({ request, status, error: false });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSettled((previous) => ({
          request,
          status: previous?.request.preferences === request.preferences ? previous.status : null,
          error: true,
        }));
      });
    return () => controller.abort();
  }, [request]);

  const loading = Boolean(window.desktop?.telemetry) && settled?.request !== request;
  return {
    status: settled?.request.preferences === preferences ? settled.status : null,
    loading,
    error: !loading && Boolean(settled?.error),
    refresh,
  };
}
