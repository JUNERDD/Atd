import type { RendererTelemetryEventRequest, TelemetryStatusResponse } from '@atd/agent-contracts';

/** Renderer bridge for inspecting opt-in telemetry state and reporting closed-schema events. */
export interface TelemetryBridge {
  getStatus: (signal?: AbortSignal) => Promise<TelemetryStatusResponse>;
  reportEvent: (event: RendererTelemetryEventRequest) => void;
}

/** Reads current opt-in telemetry switches, effective disabled reason, and recent local samples. */
export function getTelemetryStatus(signal?: AbortSignal): Promise<TelemetryStatusResponse> {
  const bridge = window.desktop?.telemetry;
  if (!bridge) {
    return Promise.reject(new Error('Telemetry status requires the desktop app.'));
  }
  return bridge.getStatus(signal);
}

/**
 * Fire-and-forget renderer telemetry submission (`POST /v1/telemetry/events`). Never throws and
 * silently swallows network or service errors so telemetry cannot disrupt UI interactions.
 */
export function reportTelemetryEvent(event: RendererTelemetryEventRequest): void {
  try {
    window.desktop?.telemetry?.reportEvent(event);
  } catch {
    // Telemetry must never break or slow down UI interactions.
  }
}

/** Official Privacy Policy URL in the user's current UI language. */
export function privacyPolicyUrl(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? 'https://atd.best/zh/privacy'
    : 'https://atd.best/privacy';
}
