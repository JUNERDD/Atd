import type { McpServerConfig } from '@atd/agent-contracts';
import type { KeyringBackend } from '../credentials/keyring.js';
import type { Logger } from '../logging.js';
import type { LaunchStore } from './launch-store.js';
import { pending, runCleanup, type serverAccounts } from './server-cleanup.js';
import { writeStoredServers, type StoredCleanup, type StoredServer } from './server-file.js';

type Accounts = ReturnType<typeof serverAccounts>;

/** The catalog records each outstanding revocation in the same atomic write as the deletion. */
export class CleanupReceipt {
  pending: StoredCleanup = { accounts: [], removed: [] };
  servers: StoredServer[] = [];
  private launches?: LaunchStore;

  constructor(
    private readonly dataDir: string,
    private readonly keyring: KeyringBackend,
    private readonly log: Logger,
  ) {}

  async attach(launches: LaunchStore): Promise<void> {
    this.launches = launches;
    const active = new Set(this.servers.map((record) => record.serverId));
    const orphaned = launches.orphanedUserApprovals(active);
    if (orphaned.length) this.mergeApprovals(this.pending, orphaned);
    if (this.pending.approvals?.length) await this.retry();
  }

  includeRemovedApprovals(receipt: StoredCleanup, next: StoredServer[]): void {
    const active = new Set(next.map((record) => record.serverId));
    this.mergeApprovals(
      receipt,
      this.servers.map((record) => record.serverId).filter((id) => !active.has(id)),
    );
  }

  private mergeApprovals(receipt: StoredCleanup, ids: string[]): void {
    if (ids.length) receipt.approvals = [...new Set([...(receipt.approvals ?? []), ...ids])];
  }

  async beforeReuse(next: McpServerConfig[], active: Accounts, saved: Accounts): Promise<void> {
    const overlaps = () =>
      next.some(({ serverId }) => this.pending.approvals?.includes(serverId)) ||
      [...active].some(
        ([base, auth]) =>
          this.pending.removed.includes(base) ||
          this.pending.accounts.some(
            (account) =>
              (account === base && auth === 'bearer') ||
              (!saved.has(base) && account.startsWith(base + ':')),
          ),
      );
    if (!overlaps()) return;
    await this.retry();
    if (overlaps())
      throw new Error(
        'Stored approvals or credentials from the prior MCP configuration still require cleanup. Retry when their store is available.',
      );
  }

  async retry(): Promise<void> {
    if (!pending(this.pending)) return;
    const remaining = await runCleanup(this.pending, this.keyring, this.log);
    const ids = this.pending.approvals;
    if (ids?.length) {
      if (!this.launches) remaining.approvals = ids;
      else {
        try {
          await this.launches.removeUsers(new Set(ids));
        } catch {
          remaining.approvals = ids;
          this.log.warn(
            'MCP launch approval cleanup is pending. The service retries on deletion, catalog save or reload.',
            { servers: ids.length },
          );
        }
      }
    }
    this.pending = remaining;
    try {
      await writeStoredServers(this.dataDir, this.servers, remaining);
    } catch {
      this.log.warn('MCP cleanup could not update its receipt. It will be retried on reload.');
    }
  }
}
