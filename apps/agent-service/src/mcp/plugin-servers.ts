import {
  errorMessage,
  type McpLaunchApprovalState,
  type McpServerConfig,
  type McpServerStatus,
  type McpServerStatusRow,
  type PluginToolDetails,
} from '@atd/agent-contracts';
import { installedItemName, type InstalledPlugin } from '@atd/plugin-kit';
import type { Logger } from '../logging.js';
import { currentPluginComponents } from '../plugins/components.js';
import type { PluginView } from '../plugins/host.js';
import { USER_PLUGIN } from '../plugins/host-plugins.js';
import { componentsOfKind } from '../plugins/kind-components.js';
import { loadRunPluginSnapshot } from '../plugins/run-snapshot.js';
import { redactMcpEndpoint, redactMcpServerEndpoint } from './endpoint-redaction.js';
import { McpError } from './errors.js';
import type { McpOAuthIdentityStatus } from './oauth-identity.js';

/**
 * The read-only plugin layer of the MCP authority, next to the user's `servers.json`. Its records
 * come from installed plugins (plugins/map.ts `mapMcp`), keyed by qualified server id; they are
 * never written to `servers.json`, never changed by user-server edits, revoke or `configure_mcp`, and are
 * disabled unless the plugin catalog made them effective. Launching one still needs the user's
 * approval (mcp/launch-approvals.ts), like any user server that runs a local command.
 */
export interface PluginServerLayer {
  records: McpServerConfig[];
  /** Owning plugin by server id. */
  owners: ReadonlyMap<string, string>;
  /** The installed plugin behind each server, as a launch approval shows and binds it. */
  sources: ReadonlyMap<string, PluginServerSource>;
  /** Redacted display endpoints from raw pre-substitution plugin manifests, keyed by server id. */
  endpoints: ReadonlyMap<string, string>;
  /** Plugin state still lists approvals from before the service owned them (plugin-kit `approved`). */
  legacyApprovals: boolean;
  /**
   * The transcript details of the plugin tools a `toolRenderer` surface draws, by
   * `renderedToolKey` (`renderedTools`).
   */
  rendered: ReadonlyMap<string, PluginToolDetails>;
}

/** The installed plugin revision one plugin server comes from. */
export interface PluginServerSource {
  id: string;
  name: string;
  version: string | null;
  revision: string;
  /** `npm <name>@<version>`, `catalog <id>@<version>`, `git <url>@<commit>`, `local <path>` or `agent task <taskId>`. */
  source: string;
  /** The server's name inside its plugin. */
  localName: string;
}

export const EMPTY_PLUGIN_LAYER: PluginServerLayer = {
  records: [],
  owners: new Map(),
  sources: new Map(),
  endpoints: new Map(),
  legacyApprovals: false,
  rendered: new Map(),
};

/**
 * Reads the plugin layer as the plugin catalog resolves now. A plugin failure never takes MCP
 * down: it is logged and the layer is empty until the next reload.
 */
export async function loadPluginServerLayer(
  dataDir: string,
  log: Logger,
): Promise<PluginServerLayer> {
  try {
    const { view, components } = await currentPluginComponents(dataDir, ['mcp']);
    const plugins = new Map(view.installed.map((plugin) => [plugin.id, plugin]));
    const sources = new Map<string, PluginServerSource>();
    const endpoints = new Map<string, string>();
    for (const { item, value } of components.mcp) {
      const plugin = plugins.get(item.pluginId);
      if (!plugin) continue;
      sources.set(value.serverId, serverSource(plugin, item.localName));
      const component = plugin.plugin.components.find(
        (entry) => entry.kind === 'mcp' && entry.name === item.localName,
      );
      if (component?.kind === 'mcp') {
        const endpoint = redactMcpEndpoint(component.transport);
        if (endpoint) endpoints.set(value.serverId, endpoint);
      }
    }
    const owners = new Map(
      components.mcp.map(({ item, value }) => [value.serverId, item.pluginId]),
    );
    return {
      records: components.mcp.map(({ value }) => value),
      owners,
      sources,
      endpoints,
      legacyApprovals: Object.values(view.state.approved ?? {}).some((names) => names.length > 0),
      rendered: renderedTools(view, owners),
    };
  } catch (error) {
    log.warn('Plugin MCP servers could not be loaded.', { error: errorMessage(error) });
    return EMPTY_PLUGIN_LAYER;
  }
}

/** The key of one plugin server's tool in `PluginServerLayer.rendered`. */
export function renderedToolKey(serverId: string, tool: string): string {
  return `${serverId}\0${tool}`;
}

/**
 * The plugin MCP tools `toolRenderer` surfaces draw (C36): each surface's `<server>/<tool>`
 * references, with the details the call's transcript row then carries. A reference reaches only an
 * MCP server of the surface's own plugin (plugin-kit drops others; the owner check keeps it so),
 * and the first surface that names a tool draws it. A surface counts whether or not it is on, as a
 * runtime tool's `renderer` does: the renderer asks whether it can show the surface (C36 R2).
 */
function renderedTools(
  view: PluginView,
  owners: ReadonlyMap<string, string>,
): Map<string, PluginToolDetails> {
  const rendered = new Map<string, PluginToolDetails>();
  for (const { plugin, component } of componentsOfKind(view, 'surface')) {
    if (component.type !== 'toolRenderer') continue;
    for (const ref of component.tools ?? []) {
      const slash = ref.indexOf('/');
      const serverId = installedItemName(plugin, ref.slice(0, slash));
      const key = renderedToolKey(serverId, ref.slice(slash + 1));
      if (owners.get(serverId) !== plugin.id || rendered.has(key)) continue;
      rendered.set(key, {
        type: 'plugin',
        pluginId: plugin.id,
        pluginName: plugin.plugin.manifest.displayName ?? plugin.id,
        tool: ref,
        renderer: component.name,
        revision: plugin.revision,
      });
    }
  }
  return rendered;
}

/**
 * Refuses a user-layer write that names a plugin server. Qualified ids belong to plugins even
 * when none is installed under that name, so a user record can never take one over later.
 */
export function assertUserServers(serverIds: Iterable<string>, layer: PluginServerLayer): void {
  for (const serverId of serverIds) {
    const owner = layer.owners.get(serverId);
    if (owner || serverId.includes(':'))
      throw new McpError(
        'forbidden',
        serverId,
        `MCP server ${serverId} belongs to ${owner ? `plugin ${owner}` : 'a plugin'} and is read-only; turn it on or off from its plugin.`,
      );
  }
}

/**
 * The plugin servers one run may use: those its frozen plugin snapshot (plugins/run-snapshot.ts)
 * made effective. A server turned off after the freeze stays in the list but is disabled, so it
 * is refused like a revoked user server; one turned on after it is not added.
 */
export async function runPluginServers(
  dataDir: string,
  runId: string,
  layer: PluginServerLayer,
): Promise<McpServerConfig[]> {
  if (!layer.records.length) return [];
  const snapshot = await loadRunPluginSnapshot(dataDir, runId);
  if (!snapshot) return [];
  const allowed = new Set(snapshot.items.mcp);
  return layer.records.filter((record) => allowed.has(record.serverId));
}

/** Status rows: each server with its plugin, launch approval, redacted endpoint, and OAuth status. */
export function withPluginOwners(
  servers: readonly McpServerStatus[],
  layer: PluginServerLayer,
  approvals: ReadonlyMap<string, McpLaunchApprovalState>,
  records?: ReadonlyMap<string, McpServerConfig>,
  oauthIdentities?: ReadonlyMap<string, McpOAuthIdentityStatus | undefined>,
): McpServerStatusRow[] {
  return servers.map((server) => {
    const owner = layer.owners.get(server.serverId);
    const record = records?.get(server.serverId);
    const endpoint =
      owner !== undefined
        ? layer.endpoints.get(server.serverId)
        : record
          ? redactMcpServerEndpoint(record)
          : undefined;
    const oauth = oauthIdentities?.get(server.serverId);
    return {
      ...server,
      pluginId: owner ?? USER_PLUGIN,
      readOnly: owner !== undefined,
      approval: approvals.get(server.serverId) ?? 'required',
      ...(record ? { transport: record.transport } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(oauth ? { oauthSignedIn: oauth.oauthSignedIn } : {}),
      ...(oauth?.oauthAccountLabel ? { oauthAccountLabel: oauth.oauthAccountLabel } : {}),
    };
  });
}

/** Where the installed revision came from, pinned: one branch per source kind. */
function pinnedSource({ source, resolved }: InstalledPlugin): string {
  switch (source.kind) {
    case 'npm':
      return `npm ${packageName(source.spec)}@${resolved.version ?? 'unknown'}`;
    case 'git':
      return `git ${source.url}${source.subdir ? `#${source.subdir}` : ''}@${resolved.commit ?? source.ref ?? 'unknown'}`;
    case 'catalog':
      return `catalog ${source.id}@${resolved.version ?? 'unknown'}`;
    case 'local':
      return `local ${source.path}`;
    case 'agent':
      return `agent task ${source.taskId}`;
  }
}

function serverSource(plugin: InstalledPlugin, localName: string): PluginServerSource {
  return {
    id: plugin.id,
    name: plugin.plugin.manifest.displayName ?? plugin.id,
    version: plugin.plugin.manifest.version ?? null,
    revision: plugin.revision,
    source: pinnedSource(plugin),
    localName,
  };
}

/** `name` of an npm spec `name`, `name@range` or `@scope/name@range`. */
function packageName(spec: string): string {
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
  return at === -1 ? spec : spec.slice(0, at);
}
