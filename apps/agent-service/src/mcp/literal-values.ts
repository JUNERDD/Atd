import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { McpHttp, McpServerConfig } from '@atd/agent-contracts';
import { McpError } from './errors.js';
import type {
  McpHttpCredential,
  McpHttpLaunch,
  McpLaunchSpec,
  McpStdioLaunch,
  ResolvedLaunch,
} from './types.js';

/**
 * Tracks `agent-plugins` MCP server records whose `${settings.KEY}`, `${PLUGIN_ROOT}`, and
 * `${PLUGIN_DATA}` values were already expanded in a single pass by `substituteTransport`.
 * Because Agent Plugins `mcp.json` never reads `process.env`, literal records skip secondary
 * `${VAR}` interpolation and leading-`!` command-value refusal so user secrets stored in Keychain
 * (such as API keys starting with `!` or containing `${...}`) arrive verbatim while preserving
 * HTTP header CRLF validation and `McpServerConfig` wire compatibility.
 *
 * Both the record and its `stdio`/`http` sub-objects are registered so shallow `{ ...record }`
 * copies from `McpServerRecords` retain the mark, while Personal duplicates (which construct new
 * transport sub-objects) become ordinary user records.
 */
const literalRecords = new WeakSet<object>();

export function markLiteralMcpRecord(record: McpServerConfig): McpServerConfig {
  literalRecords.add(record);
  if (record.stdio) literalRecords.add(record.stdio);
  if (record.http) literalRecords.add(record.http);
  return record;
}

export function isLiteralMcpRecord(record: McpServerConfig): boolean {
  return (
    literalRecords.has(record) ||
    (record.stdio !== null && literalRecords.has(record.stdio)) ||
    (record.http !== null && literalRecords.has(record.http))
  );
}

export function isValidHttpUrl(text: string): boolean {
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function urlCarriesCredentials(url: string): boolean {
  const { username, password } = new URL(url);
  return username !== '' || password !== '';
}

export function isValidHeader(name: string, value: string): boolean {
  try {
    new Headers().append(name, value);
    return true;
  } catch {
    return false;
  }
}

export function resolveLiteralHttpUrl(serverId: string, url: string): string {
  if (!isValidHttpUrl(url)) {
    throw new McpError('internal', serverId, `MCP server ${serverId} URL is invalid.`);
  }
  if (urlCarriesCredentials(url)) {
    throw new McpError(
      'internal',
      serverId,
      `MCP server ${serverId} URL must not carry a user name or password; send credentials in a header or as a bearer token.`,
    );
  }
  return url;
}

export async function resolveLiteralLaunch(
  record: McpServerConfig,
  spec: McpLaunchSpec,
  helpers: {
    defaultCwd: string;
    inherited: Record<string, string>;
    credentialOf: (serverId: string, http: McpHttp) => McpHttpCredential;
  },
): Promise<ResolvedLaunch> {
  const { serverId } = record;
  if (record.stdio) {
    if (spec.command === undefined) {
      throw new McpError(
        'internal',
        serverId,
        `MCP server ${serverId} has no executable to launch.`,
      );
    }
    const cwd =
      spec.cwd === undefined ? helpers.defaultCwd : path.resolve(helpers.defaultCwd, spec.cwd);
    const info = await stat(cwd).catch(() => null);
    if (!info) {
      throw new McpError(
        'internal',
        serverId,
        `MCP server "${serverId}" configured cwd does not exist: "${cwd}"`,
      );
    }
    if (!info.isDirectory()) {
      throw new McpError(
        'internal',
        serverId,
        `MCP server "${serverId}" configured cwd is not a directory: "${cwd}"`,
      );
    }
    return {
      kind: 'stdio',
      command: spec.command,
      args: [...(spec.args ?? [])],
      cwd,
      env: { ...helpers.inherited, ...spec.env },
    } satisfies McpStdioLaunch;
  }
  if (record.http) {
    if (spec.url === undefined) {
      throw new McpError('internal', serverId, `MCP server ${serverId} has no URL to launch.`);
    }
    const url = resolveLiteralHttpUrl(serverId, spec.url);
    const headers = { ...spec.headers };
    if (
      record.http.auth.type === 'oauth' &&
      Object.values(headers).some((value) => !value.trim())
    ) {
      throw new McpError('internal', serverId, 'Failed to resolve OAuth HTTP headers');
    }
    for (const [name, value] of Object.entries(headers)) {
      if (!isValidHeader(name, value)) {
        throw new McpError(
          'internal',
          serverId,
          `MCP server ${serverId} header "${name}" is not valid once its environment references are filled in.`,
        );
      }
    }
    return {
      kind: record.http.transport,
      url,
      headers,
      credential: helpers.credentialOf(serverId, record.http),
    } satisfies McpHttpLaunch;
  }
  throw new McpError('internal', serverId, `MCP server ${serverId} has nothing to launch.`);
}
