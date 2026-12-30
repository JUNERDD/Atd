import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { release } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DEFAULT_TELEMETRY_ENDPOINT,
  type TelemetryArch,
  type TelemetryDisabledReason,
} from '@atd/agent-contracts';
import { atdAppVersion } from '../providers/client-identity.js';

const execFileAsync = promisify(execFile);
const SERVICE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION_TOKEN_RE = /^[0-9A-Za-z._+-]{1,32}$/;

/** Closed catalog of fields telemetry payloads may ever carry, shown in Settings inspection. */
export const TELEMETRY_ALLOWED_FIELDS: readonly string[] = Object.freeze([
  'schemaVersion',
  'id',
  'timestamp',
  'kind',
  'event',
  'appVersion',
  'buildVersion',
  'osVersion',
  'arch',
  'language',
  'dailyToken (usage only, rotates every 24h)',
  'properties.entry',
  'properties.triggerKind',
  'properties.status',
  'properties.errorCategory',
  'properties.durationBucket',
  'properties.source',
  'properties.surface',
  'properties.reportId',
  'properties.processName',
  'properties.exceptionType',
  'properties.signal',
  'properties.terminationNamespace',
  'properties.terminationCode',
  'properties.frames',
]);

/** Effective gate and resolved endpoint derived from environment flags and build mode. */
export interface TelemetryEnvironment {
  effectiveDisabledReason: TelemetryDisabledReason | null;
  debugLocalOnly: boolean;
  /** Non-null only when network export is permitted (never set in debug-local or vetoed modes). */
  endpointUrl: string | null;
  /** Destination host shown in Settings, or null when the configured endpoint is invalid/empty. */
  endpointHost: string | null;
}

/** Static host fields stamped on service-originated and renderer-originated telemetry records. */
export interface TelemetryHostMetadata {
  appVersion: string;
  buildVersion: string;
  osVersion: string;
  arch: TelemetryArch;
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

function sanitizeVersionToken(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw
    .trim()
    .replace(/[^0-9A-Za-z._+-]/g, '_')
    .slice(0, 32);
  return VERSION_TOKEN_RE.test(cleaned) ? cleaned : fallback;
}

function readBundleBuildVersion(serviceRoot = SERVICE_ROOT): string | undefined {
  try {
    const plist = readFileSync(path.resolve(serviceRoot, '../../Info.plist'), 'utf8');
    const match = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    return match?.[1]?.trim();
  } catch {
    return undefined;
  }
}

async function resolveOsVersion(): Promise<string> {
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('/usr/bin/sw_vers', ['-productVersion'], {
        timeout: 2000,
      });
      const productVersion = sanitizeVersionToken(stdout, '');
      if (productVersion) {
        return sanitizeVersionToken(`macOS-${productVersion}`, 'macOS-unknown');
      }
    } catch {
      // Fall back to Darwin kernel release if sw_vers is unavailable.
    }
    const kernelRelease = sanitizeVersionToken(release(), '');
    return kernelRelease
      ? sanitizeVersionToken(`darwin-${kernelRelease}`, 'darwin-unknown')
      : 'darwin-unknown';
  }
  return sanitizeVersionToken(release(), 'unknown');
}

/** Resolves closed-format app, build, OS, and architecture metadata for telemetry records. */
export async function resolveTelemetryHostMetadata(
  buildId: string | undefined,
): Promise<TelemetryHostMetadata> {
  const appVersion = sanitizeVersionToken(atdAppVersion(), '0.0.0');
  const rawBuild =
    readBundleBuildVersion() ??
    (buildId ? buildId.replaceAll('-', '').slice(0, 32) : undefined) ??
    appVersion;
  return {
    appVersion,
    buildVersion: sanitizeVersionToken(rawBuild, appVersion),
    osVersion: await resolveOsVersion(),
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
  };
}
