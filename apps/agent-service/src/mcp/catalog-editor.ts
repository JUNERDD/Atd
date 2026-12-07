import {
  errorMessage,
  type McpLaunchApproveRequest,
  type McpServerConfig,
  type McpServerUpsertRequest,
} from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import type { CatalogMemory } from './catalog-memory.js';
import { McpError } from './errors.js';
import type { LaunchApprovals } from './launch-approvals.js';
import type { McpConnectionStates } from './lifecycle.js';
import type { McpAuthManager } from './oauth-flow.js';
import { upsertRecord } from './server-edits.js';
import type { McpServerRecords, RecordChange } from './server-records.js';
import { reuseKey } from './servers.js';
import type { McpConnections } from './types.js';

export interface McpCatalogEditorDeps {
  servers: McpServerRecords;
  launches: LaunchApprovals;
  authManager: McpAuthManager;
  connections: McpConnections;
  memory: CatalogMemory;
  states: McpConnectionStates;
  identities: Map<string, Set<string>>;
  log: Logger;
  audit: (entry: Record<string, unknown>) => void;
}

/**
 * Serializes catalog edits and applies their side effects in commit order: pending sign-in
 * revocation, record persistence and retired sign-in cleanup, leaving-connection teardown,
 * catalog-memory pruning, connection-state reset, identity tracking, and snapshot revisioning.
 */
export class McpCatalogEditor {
  private tail = Promise.resolve();
  private snapshotRevision = 0;
  private closed = false;

  constructor(private readonly deps: McpCatalogEditorDeps) {
    for (const record of deps.servers.all()) this.trackIdentity(record);
  }

  private trackIdentity(record: McpServerConfig): void {
    const set = this.deps.identities.get(record.serverId) ?? new Set<string>();
    set.add(reuseKey(record));
    this.deps.identities.set(record.serverId, set);
  }

  revision(): number {
    return this.snapshotRevision;
  }

  isClosed(): boolean {
    return this.closed;
  }

  assertOpen(): void {
    if (this.closed) throw new Error('The MCP authority is closed.');
  }

  async close(): Promise<boolean> {
    if (this.closed) return false;
    this.closed = true;
    await this.tail;
    return true;
  }

  *allIdentities(): Iterable<string> {
    for (const set of this.deps.identities.values()) {
      yield* set;
    }
  }

  private edit<T>(action: () => Promise<T>): Promise<T> {
    const run = this.tail.then(() => {
      this.assertOpen();
      return action();
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  upsert(serverId: string, request: McpServerUpsertRequest): Promise<McpServerConfig> {
    return this.edit(() => {
      const previous = this.deps.servers
        .userRecords()
        .find((record) => record.serverId === serverId);
      return this.save(upsertRecord(serverId, request, previous));
    });
  }

  put(record: McpServerConfig): Promise<McpServerConfig> {
    return this.edit(() => this.save(record));
  }

  private async save(record: McpServerConfig): Promise<McpServerConfig> {
    const change = this.deps.servers.putUser(record);
    const saved = change.next.find((entry) => entry.serverId === record.serverId);
    if (!saved) throw new McpError('internal', record.serverId, 'The MCP server was not saved.');
    await this.apply('mcp:upsert', change);
    return saved;
  }

  setEnabled(serverId: string, enabled: boolean, tool: string): Promise<void> {
    return this.edit(() => this.apply(tool, this.deps.servers.setUserEnabled(serverId, enabled)));
  }

  remove(serverId: string): Promise<void> {
    return this.edit(async () => {
      if (
        !this.deps.servers.find(serverId) &&
        (await this.deps.servers.retryRemovedApproval(serverId))
      )
        return;
      await this.apply('mcp:remove', this.deps.servers.removeUser(serverId));
    });
  }

  approve(request: McpLaunchApproveRequest) {
    return this.edit(() => this.deps.launches.approve(request));
  }

  refreshPlugins(): Promise<void> {
    return this.edit(async () =>
      this.apply('mcp:plugins', await this.deps.servers.reloadPlugins()),
    );
  }

  /**
   * Disabled servers cancel pending connects. Removed servers retire sign-ins once their catalog
   * change commits and before the store prunes their credentials. A failed removal keeps the
   * original sign-in and connections. Connections opened during a change close after commit.
   */
  private async apply(tool: string, change: RecordChange): Promise<void> {
    const incoming = new Map(change.next.map((record) => [record.serverId, record]));
    const leaving = change.previous.filter((old) => incoming.get(old.serverId)?.disabled ?? true);
    for (const old of leaving)
      if (incoming.has(old.serverId)) this.deps.authManager.revokePending(old.serverId);
    await change.commit(async () => {
      const removed = leaving.filter((old) => !incoming.has(old.serverId));
      await Promise.all(removed.map((old) => this.deps.authManager.retireRemoved(old.serverId)));
    });
    for (const old of leaving) {
      if (old.disabled && incoming.has(old.serverId)) continue;
      await this.deps.connections.disconnectLeaving(old.serverId).catch((error: unknown) => {
        this.deps.log.warn('MCP disconnect failed.', {
          serverId: old.serverId,
          error: errorMessage(error),
        });
      });
    }
    for (const old of change.previous)
      if (!incoming.has(old.serverId)) this.deps.memory.forget(old.serverId);
    const all = this.deps.servers.all();
    this.deps.states.reset(all);
    for (const record of all) this.trackIdentity(record);
    this.snapshotRevision += 1;
    this.deps.audit({
      tool,
      decision: 'applied',
      servers: change.next.length,
      revision: this.snapshotRevision,
    });
  }
}
