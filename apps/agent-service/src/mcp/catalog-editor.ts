import type {
  McpLaunchApproveRequest,
  McpServerConfig,
  McpServerUpsertRequest,
} from '@atd/agent-contracts';
import { McpError } from './errors.js';
import type { LaunchApprovals } from './launch-approvals.js';
import { upsertRecord } from './server-edits.js';
import type { McpServerRecords, RecordChange } from './server-records.js';

/** Read each new snapshot after the preceding edit, its credential pruning and approval cleanup. */
export class McpCatalogEditor {
  private tail = Promise.resolve();

  constructor(
    private readonly servers: McpServerRecords,
    private readonly launches: LaunchApprovals,
    private readonly assertOpen: () => void,
    private readonly apply: (tool: string, change: RecordChange) => Promise<void>,
  ) {}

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

  settled(): Promise<void> {
    return this.tail;
  }

  upsert(serverId: string, request: McpServerUpsertRequest): Promise<McpServerConfig> {
    return this.edit(() => {
      const previous = this.servers.userRecords().find((record) => record.serverId === serverId);
      return this.save(upsertRecord(serverId, request, previous));
    });
  }

  put(record: McpServerConfig): Promise<McpServerConfig> {
    return this.edit(() => this.save(record));
  }

  private async save(record: McpServerConfig): Promise<McpServerConfig> {
    const change = this.servers.putUser(record);
    const saved = change.next.find((entry) => entry.serverId === record.serverId);
    if (!saved) throw new McpError('internal', record.serverId, 'The MCP server was not saved.');
    await this.apply('mcp:upsert', change);
    return saved;
  }

  setEnabled(serverId: string, enabled: boolean, tool: string): Promise<void> {
    return this.edit(() => this.apply(tool, this.servers.setUserEnabled(serverId, enabled)));
  }

  remove(serverId: string): Promise<void> {
    return this.edit(async () => {
      if (!this.servers.find(serverId) && (await this.servers.retryRemovedApproval(serverId)))
        return;
      await this.apply('mcp:remove', this.servers.removeUser(serverId));
    });
  }

  approve(request: McpLaunchApproveRequest) {
    return this.edit(() => this.launches.approve(request));
  }

  refreshPlugins(): Promise<void> {
    return this.edit(async () => this.apply('mcp:plugins', await this.servers.reloadPlugins()));
  }
}
