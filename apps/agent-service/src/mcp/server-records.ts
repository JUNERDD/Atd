import type {
  McpLaunchApprovalState,
  McpServerConfig,
  McpServerStatus,
  McpServerStatusRow,
  PluginToolDetails,
} from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import { McpError, type ServerResolver } from './errors.js';
import {
  assertUserServers,
  loadPluginServerLayer,
  renderedToolKey,
  runPluginServers,
  withPluginOwners,
  type PluginServerLayer,
  type PluginServerSource,
} from './plugin-servers.js';
import { LaunchStore } from './launch-store.js';
import { launchKind } from './launch-fingerprint.js';
import { McpServerStore } from './server-store.js';
import { parseServerConfigs, reviseRecords } from './servers.js';

/**
 * A pending change to one layer. On commit, readers see the new records before the callback
 * retires obsolete credential writers. A user edit then prunes the durable cleanup receipt.
 */
export interface RecordChange {
  previous: McpServerConfig[];
  next: McpServerConfig[];
  commit(onCommitted?: () => Promise<void>): Promise<void>;
}

/**
 * The MCP server records one authority serves: the user's layer, persisted in `servers.json` with
 * its env and header values in the keyring (mcp/server-store.ts), and the read-only plugin layer
 * (mcp/plugin-servers.ts). This class owns their contents and serves them in full; the authority
 * applies each change to connections, states and credentials.
 */
export class McpServerRecords implements ServerResolver {
  private constructor(
    private readonly dataDir: string,
    private readonly log: Logger,
    private readonly store: McpServerStore,
    readonly launchStore: LaunchStore,
    private user: McpServerConfig[],
    private plugins: PluginServerLayer,
  ) {}

  static async load(dataDir: string, serviceId: string, log: Logger): Promise<McpServerRecords> {
    const [{ store, records }, plugins] = await Promise.all([
      McpServerStore.load(dataDir, serviceId, log),
      loadPluginServerLayer(dataDir, log),
    ]);
    const launchStore = await LaunchStore.load(
      dataDir,
      log,
      async () =>
        plugins.legacyApprovals ||
        [...records, ...plugins.records].some((record) => launchKind(record) !== null),
    );
    await store.receipt.attach(launchStore);
    return new McpServerRecords(dataDir, log, store, launchStore, records, plugins);
  }

  /** The user's servers: the ones clients and `configure_mcp` edit. */
  userRecords(): McpServerConfig[] {
    return this.user.map((record) => ({ ...record }));
  }

  /** User servers, then the plugin layer's. */
  all(): McpServerConfig[] {
    return [...this.user, ...this.plugins.records].map((record) => ({ ...record }));
  }

  find(serverId: string): McpServerConfig | undefined {
    return this.all().find((record) => record.serverId === serverId);
  }

  /** One server of either layer; an unknown id is `not_found` (the `ServerResolver` contract). */
  record(serverId: string): McpServerConfig {
    const found = this.find(serverId);
    if (!found)
      throw new McpError('not_found', serverId, `MCP server ${serverId} is not configured.`);
    return found;
  }

  /** The installed plugin a plugin server comes from; null for a user server. */
  pluginSource(serverId: string): PluginServerSource | null {
    return this.plugins.sources.get(serverId) ?? null;
  }

  /** A plugin server tool's transcript details when a `toolRenderer` surface draws it. */
  renderedTool(serverId: string, tool: string): PluginToolDetails | undefined {
    return this.plugins.rendered.get(renderedToolKey(serverId, tool));
  }

  /** A retry after a committed deletion can complete an interrupted approval revocation. */
  async retryRemovedApproval(serverId: string): Promise<boolean> {
    if (!this.store.receipt.pending.approvals?.includes(serverId)) return false;
    await this.store.receipt.retry();
    return true;
  }

  /** The servers a run may reference and bind: the user's and its frozen plugin servers. */
  async forRun(runId: string): Promise<McpServerConfig[]> {
    const plugins = await runPluginServers(this.dataDir, runId, this.plugins);
    return [...this.userRecords(), ...plugins];
  }

  /** Adds or replaces one user server (its revision carried over); plugin ids are refused. */
  putUser(record: McpServerConfig): RecordChange {
    assertUserServers([record.serverId], this.plugins);
    const next = this.user.some((entry) => entry.serverId === record.serverId)
      ? this.user.map((entry) => (entry.serverId === record.serverId ? record : entry))
      : [...this.user, record];
    return this.userChange(reviseRecords(this.user, parseServerConfigs({ servers: next })));
  }

  /** Turns one user server on or off; plugin servers are refused. */
  setUserEnabled(serverId: string, enabled: boolean): RecordChange {
    this.assertUser(serverId);
    return this.userChange(
      this.user.map((entry) =>
        entry.serverId === serverId ? { ...entry, disabled: !enabled } : entry,
      ),
    );
  }

  /** Drops one user server; plugin servers are refused. */
  removeUser(serverId: string): RecordChange {
    this.assertUser(serverId);
    return this.userChange(this.user.filter((entry) => entry.serverId !== serverId));
  }

  private assertUser(serverId: string): void {
    assertUserServers([serverId], this.plugins);
    if (!this.user.some((entry) => entry.serverId === serverId))
      throw new McpError('not_found', serverId, `MCP server ${serverId} is not configured.`);
  }

  /** Reads the plugin layer anew from the plugin catalog. */
  async reloadPlugins(): Promise<RecordChange> {
    const layer = await loadPluginServerLayer(this.dataDir, this.log);
    return {
      previous: this.plugins.records,
      next: layer.records,
      commit: async (onCommitted) => {
        this.plugins = layer;
        await onCommitted?.();
      },
    };
  }

  statusRows(
    servers: readonly McpServerStatus[],
    approvals: ReadonlyMap<string, McpLaunchApprovalState>,
  ): McpServerStatusRow[] {
    return withPluginOwners(servers, this.plugins, approvals);
  }

  /** A user-layer change; committing saves it (file and keyring) first, then serves the new set. */
  private userChange(next: McpServerConfig[]): RecordChange {
    return {
      previous: this.user,
      next,
      commit: (onCommitted) =>
        this.store.save(next, async () => {
          this.user = next;
          await onCommitted?.();
        }),
    };
  }
}
