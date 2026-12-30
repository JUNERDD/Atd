import { getTelemetryStatus, postTelemetryEvent, type AgentClientOptions } from '@atd/agent-client';
import type { RendererTelemetryEventRequest, TelemetryPanelEntry } from '@atd/agent-contracts';
import type { TelemetryBridge } from '../client/telemetry';
import type { NativeBridge } from '../native-bridge/client';
import type { NativeConnection } from './native-connection';
import type { WindowMessages } from './window-messages';

/** How long a pre-show entry hint stays valid before a `window.visibility` open falls back to `other`. */
const ENTRY_HINT_TTL_MS = 2_000;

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
 * event per open transition. Subscribe before the host's first await so early shell replay events
 * are observed cleanly.
 */
export function trackPanelOpenedTelemetry(
  native: NativeBridge,
  messages: WindowMessages,
  telemetry: TelemetryBridge,
): () => void {
  let wasVisible = false;
  let hint: { entry: TelemetryPanelEntry; at: number } | null = null;
  const noteEntry = (entry: TelemetryPanelEntry) => {
    hint = { entry, at: Date.now() };
  };

  const offNewTask = native.on('task.new', () => noteEntry('mini_panel'));
  const offCommand = native.on('shortcut.command', () => noteEntry('command'));
  const offMessages = messages.listen((message) => {
    if (message.type === 'telemetryPanelEntry') noteEntry(message.entry);
  });
  const offVisibility = native.on('window.visibility', ({ visible }) => {
    if (!visible) {
      wasVisible = false;
      return;
    }
    if (wasVisible) return;
    wasVisible = true;
    const entry = hint && Date.now() - hint.at <= ENTRY_HINT_TTL_MS ? hint.entry : 'other';
    hint = null;
    telemetry.reportEvent({ kind: 'usage', event: 'panel.opened', entry });
  });

  return () => {
    offNewTask();
    offCommand();
    offMessages();
    offVisibility();
  };
}
