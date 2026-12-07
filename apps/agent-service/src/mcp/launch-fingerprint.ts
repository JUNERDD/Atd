import { createHmac } from 'node:crypto';
import path from 'node:path';
import type { McpLaunchKind, McpServerConfig } from '@atd/agent-contracts';
import { httpEnvReads } from './env-references.js';
import { oauthAuthOf } from './oauth-client.js';
import type { McpLaunchSpec } from './types.js';

/**
 * What a launch approval binds (G1): a keyed digest of everything that decides what a server runs
 * or where a service env value goes, computed from the launch spec the connect path would resolve
 * and run (`McpLaunchSpec`, the values pi-mcp-adapter's server entry carried, so approvals stored
 * before the migration still match). Env and header values enter only as their own keyed digests,
 * so neither the fingerprint nor anything derived from it can be used to test a guessed value
 * without the profile's key.
 */

/** A plugin server's plugin as its fingerprint binds it; any update is a new revision. */
export interface LaunchPlugin {
  id: string;
  revision: string;
}

/**
 * Which approval a server needs: every stdio server runs a local command; an HTTP server that can
 * send a service env value off the machine needs `mcp-http-env`: its bearer token comes from an
 * env var (`tokenEnv`), or its URL or a header value names one the service fills in
 * (mcp/env-references.ts), plugin servers included. Other HTTP servers need none (`null`).
 */
export function launchKind(record: McpServerConfig): McpLaunchKind | null {
  if (record.stdio) return 'mcp-stdio';
  if (!record.http) return null;
  const { url, headers } = record.http;
  if (tokenEnvOf(record)) return 'mcp-http-env';
  return httpEnvReads(url, headers).names.length ? 'mcp-http-env' : null;
}

/** The env var a bearer token comes from, as configured; empty when it comes from none. */
export function tokenEnvOf(record: McpServerConfig): string {
  const auth = record.http?.auth;
  return auth?.type === 'bearer' && auth.tokenEnv.trim() ? auth.tokenEnv : '';
}

/** The absolute directory a stdio launch starts in; the service's own when the record names none. */
export function launchCwd(entry: McpLaunchSpec, defaultCwd: string): string {
  return path.resolve(defaultCwd, entry.cwd ?? defaultCwd);
}

/** Env keys that change what a runtime loads or where it looks for code. */
const RISKY_ENV = new Set([
  'PATH',
  'NODE_OPTIONS',
  'NODE_PATH',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'PERL5LIB',
  'RUBYOPT',
  'RUBYLIB',
  'BASH_ENV',
  'ENV',
  'JAVA_TOOL_OPTIONS',
  'PATHEXT',
  'COMSPEC',
  'SYSTEMROOT',
  'WINDIR',
  'COR_PROFILER',
  'CORECLR_PROFILER',
  'DOTNET_STARTUP_HOOKS',
  'PSMODULEPATH',
]);

export function isRiskyEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return RISKY_ENV.has(upper) || upper.startsWith('DYLD_') || upper.startsWith('LD_');
}

/**
 * The fingerprint of one launch. `entry` must come from the connect path's own accessor
 * (`ConnectionManager.launchSpec`), so the resolved command, arguments, cwd and env values are
 * exactly what would run. Throws for a server that needs no approval.
 */
export function launchFingerprint(
  key: Buffer,
  input: {
    record: McpServerConfig;
    entry: McpLaunchSpec;
    plugin: LaunchPlugin | null;
    defaultCwd: string;
  },
): string {
  const { record, entry, plugin, defaultCwd } = input;
  const digest = (value: string) => createHmac('sha256', key).update(value).digest('hex');
  const kind = launchKind(record);
  const common = { v: 1, kind, serverId: record.serverId, plugin };
  if (kind === 'mcp-stdio' && record.stdio) {
    return digest(
      canonical({
        ...common,
        command: record.stdio.command,
        resolvedCommand: entry.command ?? null,
        args: entry.args ?? [],
        cwd: launchCwd(entry, defaultCwd),
        env: sortedEntries(entry.env ?? {}).map(([name, value]) => [name, digest(value)]),
        // Absent means the whole service environment, as it always did (`toLaunchSpec` says false).
        inheritEnv: entry.inheritEnv !== false,
      }),
    );
  }
  if (kind === 'mcp-http-env' && record.http) {
    // Templates as written, before the service fills in env values: the approval covers which
    // variables go where, and any edit to the URL (query included) or a header voids it.
    const url = entry.url ?? record.http.url;
    const headers = entry.headers ?? {};
    return digest(
      canonical({
        ...common,
        v: 2,
        url,
        auth: record.http.auth.type,
        tokenEnv: tokenEnvOf(record),
        headers: sortedEntries(headers).map(([name, template]) => [name, digest(template)]),
        envReferences: httpEnvReads(url, headers).names,
        // Where a sign-in sends codes, tokens and the client secret when the record names the
        // authorization server itself. Absent (undefined) leaves earlier approvals valid.
        authServerMetadataUrl: oauthAuthOf(record)?.authServerMetadataUrl,
      }),
    );
  }
  throw new Error(`MCP server ${record.serverId} needs no launch approval.`);
}

function byName([a]: [string, unknown], [b]: [string, unknown]): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedEntries(values: Record<string, string>): [string, string][] {
  return Object.entries(values).sort(byName);
}

/** JSON with object keys sorted at every level, so equal content always digests alike. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const fields = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(byName);
    return `{${fields.map(([name, field]) => `${JSON.stringify(name)}:${canonical(field)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
