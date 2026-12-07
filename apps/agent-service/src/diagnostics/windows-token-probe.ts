import type { DoctorMetricValue } from '@atd/agent-contracts';
import { nativeFileTool, runWindowsFileHelper } from '../file-loader/windows-helper.js';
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
      const { stdout } = await nativeFileTool(['token-diagnostic'], runWindowsFileHelper, {
        timeoutMs: TOKEN_PROBE_TIMEOUT_MS,
        maxBuffer: 1024,
        signal: AbortSignal.any([signal, AbortSignal.timeout(TOKEN_PROBE_TIMEOUT_MS)]),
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
        metrics = { available: lowIntegrity && restricted, lowIntegrity, restricted };
      }
    } catch {
      // Unavailable helpers and failed probes produce only the bounded diagnostic status.
    }
    return metrics.available
      ? { status: 'pass', reasonCode: 'ok', metrics }
      : { status: 'warn', reasonCode: 'windows_restricted_token_unavailable', metrics };
  });
}
