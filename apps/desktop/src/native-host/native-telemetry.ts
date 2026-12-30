import { getTelemetryStatus, postTelemetryEvent, type AgentClientOptions } from '@atd/agent-client';
import type { RendererTelemetryEventRequest } from '@atd/agent-contracts';
import type { TelemetryBridge } from '../client/telemetry';
import type { NativeBridge } from '../native-bridge/client';
import type { NativeConnection } from './native-connection';

/**
 * Best-effort submission of one closed-schema renderer telemetry event. Always resolves and never
 * throws so telemetry failures cannot disrupt UI interactions.
 */
export async function submitTelemetryEvent(
  options: AgentClientOptions,
  event: RendererTelemetryEventRequest,
): Promise<void> {
  try {
    await postTelemetryEvent(options, event);
  } catch {
    // Telemetry is strictly best-effort and must never surface errors.
  }
}

/** Opt-in telemetry bridge over the shell relay (`/v1/telemetry/status` and `/v1/telemetry/events`). */
export function nativeTelemetry(connection: NativeConnection): TelemetryBridge {
  const options = () => connection.options();
  return {
    getStatus: (signal) => getTelemetryStatus(options(), undefined, signal),
    reportEvent: (event) => {
      void submitTelemetryEvent(options(), event);
    },
  };
}

/**
 * Tracks panel hidden → visible transitions on the panel window and emits a single `panel.opened`
 * event per open transition using the shell-attributed `entry` on `window.visibility`. Subscribe
 * before the host's first await so early shell replay events are observed cleanly.
 */
export function trackPanelOpenedTelemetry(
  native: NativeBridge,
  telemetry: TelemetryBridge,
): () => void {
  let wasVisible = false;
  return native.on('window.visibility', ({ visible, entry }) => {
    if (!visible) {
      wasVisible = false;
      return;
    }
    if (wasVisible) return;
    wasVisible = true;
    telemetry.reportEvent({ kind: 'usage', event: 'panel.opened', entry: entry ?? 'other' });
  });
}
