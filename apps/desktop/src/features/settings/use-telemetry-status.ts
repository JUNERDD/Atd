import { useCallback, useEffect, useRef, useState } from 'react';
import type { TelemetryDisabledReason, TelemetryStatusResponse } from '@atd/agent-contracts';
import { getTelemetryStatus } from '../../client/telemetry';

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
 * Fetches `GET /v1/telemetry/status` when mounted, whenever either telemetry toggle changes in the
 * settings snapshot, or when explicitly refreshed (such as opening the sample preview modal).
 */
export function useTelemetryStatus(
  usageEnabled: boolean | undefined,
  crashEnabled: boolean | undefined,
): TelemetryStatusState {
  const [nonce, setNonce] = useState(0);
  const requestKey = `${String(usageEnabled)}:${String(crashEnabled)}:${nonce}`;
  const [settled, setSettled] = useState<{
    key: string;
    status: TelemetryStatusResponse | null;
    error: boolean;
  }>({ key: '', status: null, error: false });
  const seqRef = useRef(0);

  const refresh = useCallback(() => {
    setNonce((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!window.desktop?.telemetry) return;
    const controller = new AbortController();
    const seq = ++seqRef.current;

    void getTelemetryStatus(controller.signal)
      .then((next) => {
        if (controller.signal.aborted || seqRef.current !== seq) return;
        setSettled({ key: requestKey, status: next, error: false });
      })
      .catch(() => {
        if (controller.signal.aborted || seqRef.current !== seq) return;
        setSettled((previous) => ({ key: requestKey, status: previous.status, error: true }));
      });

    return () => {
      controller.abort();
      seqRef.current += 1;
    };
  }, [requestKey]);

  const available = Boolean(window.desktop?.telemetry);
  const loading = available && settled.key !== requestKey;

  return {
    status: settled.status,
    loading,
    error: settled.error && !loading,
    refresh,
  };
}
