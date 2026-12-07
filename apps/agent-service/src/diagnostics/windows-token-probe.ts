import type { DoctorMetricValue } from '@atd/agent-contracts';
import { runWindowsHostHelper } from '../platform/windows-host-tool.js';
import { timedCheck } from './doctor-probes.js';

export const WINDOWS_TOKEN_CHECK = {
  id: 'perm.windows_restricted_token',
  layer: 'permissions_and_keychain',
} as const;

const TOKEN_PROBE_TIMEOUT_MS = 1000;

export function runWindowsTokenCheck(signal: AbortSignal) {
  return timedCheck(WINDOWS_TOKEN_CHECK.id, WINDOWS_TOKEN_CHECK.layer, async () => {
    let metrics: Record<string, DoctorMetricValue> = { available: false };
    try {
      const { stdout } = await runWindowsHostHelper(['token-diagnostic'], {
        timeoutMs: TOKEN_PROBE_TIMEOUT_MS,
        maxBuffer: 1024,
        signal: AbortSignal.any([signal, AbortSignal.timeout(TOKEN_PROBE_TIMEOUT_MS)]),
        failureMessage: 'Windows sandbox diagnostic failed or timed out.',
      });
      const report: unknown = JSON.parse(stdout.toString('utf8'));
      if (
        report &&
        typeof report === 'object' &&
        'lowIntegrity' in report &&
        typeof report.lowIntegrity === 'boolean' &&
        'restricted' in report &&
        typeof report.restricted === 'boolean'
      ) {
        const { lowIntegrity, restricted } = report;
        const appContainer =
          'appContainer' in report && typeof report.appContainer === 'boolean'
            ? report.appContainer
            : undefined;
        const available = lowIntegrity && restricted && (appContainer ?? true);
        metrics = {
          available,
          ...(appContainer !== undefined ? { appContainer } : {}),
          lowIntegrity,
          restricted,
        };
      }
    } catch {
      // Unavailable helpers and failed probes produce only the bounded diagnostic status.
    }
    return metrics.available
      ? { status: 'pass', reasonCode: 'ok', metrics }
      : { status: 'warn', reasonCode: 'windows_restricted_token_unavailable', metrics };
  });
}
