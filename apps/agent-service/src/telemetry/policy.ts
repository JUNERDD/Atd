import { DEFAULT_TELEMETRY_ENDPOINT, type TelemetryDisabledReason } from '@atd/agent-contracts';

export const TELEMETRY_ALLOWED_FIELDS = [
  'schemaVersion',
  'kind',
  'metric',
  'counts',
  'reportId',
] as const;

/** Effective gate and resolved endpoint derived from environment flags and build mode. */
export interface TelemetryEnvironment {
  effectiveDisabledReason: TelemetryDisabledReason | null;
  debugLocalOnly: boolean;
  /** Non-null only when network export is permitted (never set in debug-local or vetoed modes). */
  endpointUrl: string | null;
  /** Destination host shown in Settings, or null when the configured endpoint is invalid/empty. */
  endpointHost: string | null;
}

function isEnabledFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

/** Matches Pi's offline switch in `providers/runtime.ts`: `1`, `true`, or `yes`. */
function isOfflineFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function resolveEndpoint(raw: string | undefined): { url: string; host: string } | null {
  const candidate = raw === undefined ? DEFAULT_TELEMETRY_ENDPOINT : raw.trim();
  if (!candidate) return null;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const host = parsed.host;
  if (!host || host.length > 128) return null;
  if (parsed.protocol === 'https:') return { url: parsed.toString(), host };
  if (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)) {
    return { url: parsed.toString(), host };
  }
  return null;
}

/**
 * Evaluates telemetry environment vetoes in strict priority order:
 * 1. `DO_NOT_TRACK` (`1`/`true`) -> `env_do_not_track`
 * 2. `ATD_TELEMETRY_DISABLED` (`1`/`true`) -> `env_telemetry_disabled`
 * 3. `PI_OFFLINE` (`1`/`true`/`yes`) -> `env_offline`
 * 4. Development or unpackaged build -> `development_mode` (allows `ATD_TELEMETRY_DEBUG` local-only)
 * 5. Endpoint validation (`ATD_TELEMETRY_ENDPOINT` or default HTTPS endpoint) -> `unconfigured_endpoint`
 */
export function evaluateTelemetryEnvironment(options: {
  isDevelopment: boolean;
  buildId: string | undefined;
  env?: NodeJS.ProcessEnv;
}): TelemetryEnvironment {
  const env = options.env ?? process.env;
  const endpoint = resolveEndpoint(env.ATD_TELEMETRY_ENDPOINT);
  const endpointHost = endpoint?.host ?? null;

  if (isEnabledFlag(env.DO_NOT_TRACK)) {
    return {
      effectiveDisabledReason: 'env_do_not_track',
      debugLocalOnly: false,
      endpointUrl: null,
      endpointHost,
    };
  }
  if (isEnabledFlag(env.ATD_TELEMETRY_DISABLED)) {
    return {
      effectiveDisabledReason: 'env_telemetry_disabled',
      debugLocalOnly: false,
      endpointUrl: null,
      endpointHost,
    };
  }
  if (isOfflineFlag(env.PI_OFFLINE)) {
    return {
      effectiveDisabledReason: 'env_offline',
      debugLocalOnly: false,
      endpointUrl: null,
      endpointHost,
    };
  }
  if (options.isDevelopment || options.buildId === undefined) {
    return {
      effectiveDisabledReason: 'development_mode',
      debugLocalOnly: isEnabledFlag(env.ATD_TELEMETRY_DEBUG),
      endpointUrl: null,
      endpointHost,
    };
  }
  if (!endpoint) {
    return {
      effectiveDisabledReason: 'unconfigured_endpoint',
      debugLocalOnly: false,
      endpointUrl: null,
      endpointHost: null,
    };
  }
  return {
    effectiveDisabledReason: null,
    debugLocalOnly: false,
    endpointUrl: endpoint.url,
    endpointHost: endpoint.host,
  };
}
