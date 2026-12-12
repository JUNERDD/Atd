import {
  AtdMcpPolicySchema,
  AtdPrerequisiteSchema,
  type AtdMcpPolicy,
  type AtdPlugin,
  type AtdPrerequisite,
  type AtdSettings,
} from '../model/atd.js';
import {
  McpOAuthClientSchema,
  type McpComponent,
  type McpOAuthClient,
} from '../model/components.js';
import { isItemName } from '../model/names.js';
import { readClosed, readClosedList } from './closed.js';
import { isRecord, report, type AdapterContext } from './context.js';
import { MANIFEST, type AtdState } from './atd-state.js';
import { isLoopbackHost, parseAbsoluteUrl } from './url.js';

const MAX_ENTRIES = 64;

function hasSecretStringSetting(settings: AtdSettings | undefined, key: string): boolean {
  const properties = settings?.schema.properties;
  if (!isRecord(properties) || !Object.hasOwn(properties, key)) return false;
  const property = properties[key];
  return isRecord(property) && property.type === 'string' && property.writeOnly === true;
}

function isAllowedMetadataUrl(value: string): boolean {
  const url = parseAbsoluteUrl(value);
  return (
    url !== null &&
    !url.hasUserinfo &&
    !url.hasFragment &&
    (url.scheme === 'https' || (url.scheme === 'http' && isLoopbackHost(url.host)))
  );
}

function isCleanHttpsUrl(value: string): boolean {
  const url = parseAbsoluteUrl(value);
  return url !== null && url.scheme === 'https' && !url.hasUserinfo && !url.hasFragment;
}

/**
 * Reads `best.atd.mcpAuth`: pre-registered OAuth client metadata keyed by MCP server name.
 * Literal `clientSecret` is absent from the closed schema and reported as `unknown-field`.
 */
export function loadMcpAuth(
  state: AtdState,
  value: unknown,
  settings: AtdSettings | undefined,
): AtdPlugin['mcpAuth'] {
  if (value === undefined) return undefined;
  const at = 'best.atd.mcpAuth';
  if (!isRecord(value)) {
    report(state.ctx, 'warning', 'invalid-component', `${at} must be an object; ignored.`, {
      path: MANIFEST,
    });
    return undefined;
  }
  const result: Record<string, McpOAuthClient> = {};
  for (const [server, rawEntry] of Object.entries(value)) {
    if (Object.keys(result).length >= MAX_ENTRIES) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at} declares more than ${MAX_ENTRIES} servers; the rest are skipped.`,
        { path: MANIFEST },
      );
      break;
    }
    if (!isItemName(server)) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at}.${server}: "${server}" is not a valid MCP server name; skipped.`,
        { path: MANIFEST },
      );
      continue;
    }
    const component = { kind: 'mcp', name: server };
    const entry = readClosed(
      state.ctx,
      McpOAuthClientSchema,
      rawEntry,
      `${at}.${server}`,
      MANIFEST,
      component,
    );
    if (entry === null) continue;
    if (entry.clientId !== undefined && entry.clientId.trim() === '') {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at}.${server}.clientId must be a non-empty string; skipped.`,
        { path: MANIFEST, component },
      );
      continue;
    }
    if (
      entry.authServerMetadataUrl !== undefined &&
      !isAllowedMetadataUrl(entry.authServerMetadataUrl)
    ) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at}.${server}.authServerMetadataUrl must use https:// (or loopback http://) without credentials or a fragment; skipped.`,
        { path: MANIFEST, component },
      );
      continue;
    }
    if (
      entry.clientSecretSetting !== undefined &&
      !hasSecretStringSetting(settings, entry.clientSecretSetting)
    ) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at}.${server}.clientSecretSetting "${entry.clientSecretSetting}" must name a string setting with "writeOnly": true; skipped.`,
        { path: MANIFEST, component },
      );
      continue;
    }
    result[server] = entry;
  }
  return Object.keys(result).length === 0 ? undefined : result;
}

/** Reads `best.atd.mcpPolicies`: host allowlist rules keyed by HTTP MCP server name. */
export function loadMcpPolicies(state: AtdState, value: unknown): AtdPlugin['mcpPolicies'] {
  if (value === undefined) return undefined;
  const at = 'best.atd.mcpPolicies';
  if (!isRecord(value)) {
    report(state.ctx, 'warning', 'invalid-component', `${at} must be an object; ignored.`, {
      path: MANIFEST,
    });
    return undefined;
  }
  const result: Record<string, AtdMcpPolicy> = {};
  for (const [server, rawEntry] of Object.entries(value)) {
    if (Object.keys(result).length >= MAX_ENTRIES) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at} declares more than ${MAX_ENTRIES} servers; the rest are skipped.`,
        { path: MANIFEST },
      );
      break;
    }
    if (!isItemName(server)) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at}.${server}: "${server}" is not a valid MCP server name; skipped.`,
        { path: MANIFEST },
      );
      continue;
    }
    const component = { kind: 'mcp', name: server };
    const entry = readClosed(
      state.ctx,
      AtdMcpPolicySchema,
      rawEntry,
      `${at}.${server}`,
      MANIFEST,
      component,
    );
    if (entry === null) continue;
    result[server] = {
      ...(entry.allowedHostSuffixes === undefined
        ? {}
        : { allowedHostSuffixes: [...new Set(entry.allowedHostSuffixes)] }),
      ...(entry.allowCustomHttpsHost === undefined
        ? {}
        : { allowCustomHttpsHost: entry.allowCustomHttpsHost }),
      ...(entry.allowLoopback === undefined ? {} : { allowLoopback: entry.allowLoopback }),
    };
  }
  return Object.keys(result).length === 0 ? undefined : result;
}

/** Reads `best.atd.prerequisites`: local CLI binary prerequisites checked on `PATH`. */
export function loadPrerequisites(state: AtdState, value: unknown): AtdPlugin['prerequisites'] {
  if (value === undefined) return undefined;
  const at = 'best.atd.prerequisites';
  const items: AtdPrerequisite[] = [];
  for (const raw of readClosedList(state.ctx, AtdPrerequisiteSchema, value, at, MANIFEST)) {
    if (items.length >= MAX_ENTRIES) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at} declares more than ${MAX_ENTRIES} entries; the rest are skipped.`,
        { path: MANIFEST },
      );
      break;
    }
    if (raw.installUrl !== undefined && !isCleanHttpsUrl(raw.installUrl)) {
      report(
        state.ctx,
        'warning',
        'invalid-component',
        `${at}: "${raw.command}" installUrl must use https:// without credentials or a fragment; skipped.`,
        { path: MANIFEST },
      );
      continue;
    }
    items.push(raw);
  }
  return items.length === 0 ? undefined : items;
}

function hasUsablePolicy(policy: AtdMcpPolicy | undefined): boolean {
  return (
    policy !== undefined &&
    ((policy.allowedHostSuffixes?.length ?? 0) > 0 ||
      policy.allowCustomHttpsHost === true ||
      policy.allowLoopback === true)
  );
}

/**
 * Attaches `best.atd.mcpAuth` to HTTP MCP servers, checks `mcpAuth` and `mcpPolicies` target
 * existing HTTP servers, and drops any HTTP server whose templated URL lacks a usable policy.
 */
export function applyAtdMcp(ctx: AdapterContext, atd: AtdPlugin | undefined): void {
  const mcpByName = new Map<string, McpComponent>();
  for (const component of ctx.components) {
    if (component.kind === 'mcp') mcpByName.set(component.name, component);
  }
  for (const [server, oauth] of Object.entries(atd?.mcpAuth ?? {})) {
    const target = mcpByName.get(server);
    if (target === undefined || target.transport.type === 'stdio') {
      const reason =
        target === undefined
          ? `names unknown MCP server "${server}"`
          : `cannot apply to stdio MCP server "${server}"`;
      report(
        ctx,
        'warning',
        'invalid-component',
        `best.atd.mcpAuth.${server} ${reason}; ignored.`,
        {
          path: MANIFEST,
          component: { kind: 'mcp', name: server },
        },
      );
      continue;
    }
    target.transport.oauth = oauth;
  }
  for (const server of Object.keys(atd?.mcpPolicies ?? {})) {
    const target = mcpByName.get(server);
    if (target === undefined || target.transport.type === 'stdio') {
      const reason =
        target === undefined
          ? `names unknown MCP server "${server}"`
          : `cannot apply to stdio MCP server "${server}"`;
      report(
        ctx,
        'warning',
        'invalid-component',
        `best.atd.mcpPolicies.${server} ${reason}; ignored.`,
        { path: MANIFEST, component: { kind: 'mcp', name: server } },
      );
    }
  }
  const kept = ctx.components.filter((component) => {
    if (
      component.kind !== 'mcp' ||
      component.transport.type !== 'http' ||
      !component.transport.url.includes('${') ||
      hasUsablePolicy(atd?.mcpPolicies?.[component.name])
    ) {
      return true;
    }
    report(
      ctx,
      'warning',
      'invalid-component',
      `MCP server "${component.name}": templated HTTP "url" requires best.atd.mcpPolicies.${component.name} with "allowedHostSuffixes", "allowCustomHttpsHost" or "allowLoopback".`,
      { path: 'mcp.json', component: { kind: 'mcp', name: component.name } },
    );
    ctx.taken.get('mcp')?.delete(component.name);
    return false;
  });
  ctx.components.splice(0, ctx.components.length, ...kept);
}
