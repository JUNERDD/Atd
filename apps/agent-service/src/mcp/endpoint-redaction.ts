import type { McpServerConfig } from '@atd/agent-contracts';

/**
 * Redacted, display-safe MCP endpoint formatting shared by plugin detail items and `/v1/mcp/status`
 * rows. Never reads env values, headers, or credentials; strips URL userinfo, query parameters,
 * and fragments even when a host contains unresolved `${...}` placeholders.
 */

const MAX_ENDPOINT_LENGTH = 2048;

export type RedactableMcpTransport =
  | { type: 'http'; url: string }
  | { type: 'stdio'; command: string; args: readonly string[] };

/** Redacts an HTTP URL or stdio command+args into a display-safe endpoint string (clamped to 2048). */
export function redactMcpEndpoint(transport: RedactableMcpTransport): string | undefined {
  if (transport.type === 'http') return redactHttpEndpoint(transport.url);
  const joined = [transport.command, ...transport.args].filter(Boolean).join(' ').trim();
  return clampEndpoint(joined);
}

/** Redacted endpoint of a configured user or plugin `McpServerConfig`. */
export function redactMcpServerEndpoint(record: McpServerConfig): string | undefined {
  if (record.http) return redactMcpEndpoint({ type: 'http', url: record.http.url });
  if (record.stdio) {
    return redactMcpEndpoint({
      type: 'stdio',
      command: record.stdio.command,
      args: record.stdio.args,
    });
  }
  return undefined;
}

function redactHttpEndpoint(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!/^https?:\/\/[^/?#]/i.test(trimmed)) return undefined;
  if (trimmed.includes('${') || trimmed.includes('{')) {
    const redacted = redactTemplateUrl(trimmed);
    return redacted ? clampEndpoint(redacted) : undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return clampEndpoint(`${parsed.origin}${parsed.pathname}`);
  } catch {
    return undefined;
  }
}

/**
 * Redacts HTTP(S) URLs containing unresolved `${...}` placeholders (in host or path) without
 * lowercasing or percent-encoding template tokens. Rejects non-http(s) schemes and empty hosts.
 */
function redactTemplateUrl(raw: string): string | undefined {
  const withoutSuffix = raw.split(/[?#]/, 1)[0]?.trim() ?? '';
  const schemeMatch = /^(https?:\/\/)/i.exec(withoutSuffix);
  if (!schemeMatch?.[1]) return undefined;
  const scheme = schemeMatch[1].toLowerCase();
  const afterScheme = withoutSuffix.slice(scheme.length);
  const pathStart = afterScheme.indexOf('/');
  const authority = pathStart === -1 ? afterScheme : afterScheme.slice(0, pathStart);
  const pathname = pathStart === -1 ? '' : afterScheme.slice(pathStart);
  if (/[\s\\]/.test(authority)) return undefined;
  const atIndex = authority.lastIndexOf('@');
  const safeAuthority = atIndex === -1 ? authority : authority.slice(atIndex + 1);
  if (!hasValidHost(safeAuthority)) return undefined;
  return `${scheme}${safeAuthority}${pathname}`;
}

function hasValidHost(authority: string): boolean {
  if (!authority || authority.startsWith(':')) return false;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close <= 1) return false;
    const rest = authority.slice(close + 1);
    return rest === '' || (rest.startsWith(':') && rest.length > 1);
  }
  const colon = authority.lastIndexOf(':');
  const braceClose = authority.lastIndexOf('}');
  const host = colon > braceClose ? authority.slice(0, colon) : authority;
  const port = colon > braceClose ? authority.slice(colon + 1) : undefined;
  if (!host) return false;
  return port === undefined || port.length > 0;
}

function clampEndpoint(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_ENDPOINT_LENGTH) : undefined;
}
