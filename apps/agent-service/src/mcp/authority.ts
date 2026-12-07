import {
  errorMessage,
  type McpLaunchApproveRequest,
  type McpServerConfig,
  type McpServerUpsertRequest,
  type McpSnapshot,
} from '@atd/agent-contracts';
import type { ConfirmStore } from '../confirms.js';
import { KeyringBackend } from '../credentials/keyring.js';
import type { EventLog } from '../event-log.js';
import type { Logger } from '../logging.js';
import type { ResourceStore } from '../resources.js';
import { McpApprovalBroker } from './approval.js';
import { migrateSignIns } from './authority-migration.js';
import { McpNotices } from './callbacks.js';
import { McpCatalogEditor } from './catalog-editor.js';
import { CatalogMemory } from './catalog-memory.js';
import { countCatalog } from './catalog.js';
import { ConnectionManager } from './connect.js';
import { McpFacade } from './facade.js';
import { LaunchApprovals } from './launch-approvals.js';
import { resolveHttpUrl, resolveLaunch } from './launch-resolve.js';
import { buildSnapshot, McpConnectionStates } from './lifecycle.js';
import { McpAuthManager } from './oauth-flow.js';
import { OAuthProviders } from './oauth-provider.js';
import { McpServerRecords } from './server-records.js';
import { bearerSecrets, toLaunchSpec } from './servers.js';
import { loadRunMcpSelection } from './staging.js';
import { prepareMcpTools, type McpProxyHost } from './tool-proxies.js';
import { CredentialTransactions } from './transactions.js';
import { createTransport } from './transports.js';
import type { McpAuthorityOptions, McpConnections } from './types.js';

/**
 * Single MCP authority per service profile (D6): the composition root of the server records,
 * launch approvals, connection states, connections, sign-in flow and facade. Runners and routes
 * reach MCP only through the facade. No model session takes part in MCP management, so nothing
 * here can call a model.
 */

export interface McpAuthorityDeps {
  serviceId: string;
  dataDir: string;
  /** Where a stdio server without its own cwd starts. */
  cwd: string;
  events: EventLog;
  confirms: ConfirmStore;
  resources: ResourceStore;
  log: Logger;
  audit?: (entry: Record<string, unknown>) => void;
}

export class McpAuthority {
  private readonly editor: McpCatalogEditor;

  private constructor(
    private readonly deps: McpAuthorityDeps,
    audit: (entry: Record<string, unknown>) => void,
    readonly states: McpConnectionStates,
    readonly transactions: CredentialTransactions,
    readonly approvals: McpApprovalBroker,
    readonly facade: McpFacade,
    readonly authManager: McpAuthManager,
    /** Where the open connections and their catalog counts live (mcp/connect.ts). */
    private readonly connections: McpConnections,
    /** User servers and the read-only plugin layer (mcp/server-records.ts). */
    private readonly servers: McpServerRecords,
    /** Whether each server may launch (mcp/launch-approvals.ts). */
    readonly launches: LaunchApprovals,
    /** Each server's last-known catalog counts (mcp/catalog-memory.ts). */
    memory: CatalogMemory,
    identities: Map<string, Set<string>>,
  ) {
    this.editor = new McpCatalogEditor({
      servers,
      launches,
      authManager,
      connections,
      memory,
      states,
      identities,
      log: deps.log,
      audit,
    });
  }

  private static readonly instances = new Map<string, Promise<McpAuthority>>();

  /** Singleton per profile root; concurrent callers share the in-flight load. */
  static authorityFor(deps: McpAuthorityDeps): Promise<McpAuthority> {
    const existing = McpAuthority.instances.get(deps.dataDir);
    if (existing) return existing;
    const pending = McpAuthority.createAuthority(deps);
    void pending.catch(() => McpAuthority.instances.delete(deps.dataDir));
    McpAuthority.instances.set(deps.dataDir, pending);
    return pending;
  }

  /**
   * Reloads the plugin layer of the profile's authority after a plugin change. An authority that
   * is not loaded yet reads the layer when it loads, so this never loads one.
   */
  static async refreshPlugins(dataDir: string): Promise<void> {
    const authority = await McpAuthority.instances.get(dataDir)?.catch(() => null);
    if (authority && !authority.editor.isClosed()) await authority.editor.refreshPlugins();
  }

  static forgetForTests(dataDir: string): void {
    McpAuthority.instances.delete(dataDir);
  }

  /**
   * Closes the profile's authority for a stopping service. An in-flight load (a first MCP use
   * still loading) settles first, so its connections and stdio children cannot outlive the
   * service; a failed load left nothing to close.
   */
  static async closeFor(dataDir: string): Promise<void> {
    const authority = await McpAuthority.instances.get(dataDir)?.catch(() => null);
    await authority?.close();
  }

  /**
   * Builds an authority outside the per-profile cache; `options` are test seams. Wires the layers
   * in dependency order: records and states, then the saved sign-ins (moved in from
   * pi-mcp-adapter before anything can connect or sign in), launch approvals, the connections
   * they gate, the facade over those and the sign-in flow.
   */
  static async createAuthority(
    deps: McpAuthorityDeps,
    options: McpAuthorityOptions = {},
  ): Promise<McpAuthority> {
    const audit =
      deps.audit ?? ((entry: Record<string, unknown>) => deps.log.debug('MCP audit.', entry));
    const states = new McpConnectionStates(deps.log, deps.dataDir);
    const transactions = new CredentialTransactions();
    const approvals = new McpApprovalBroker(deps.confirms, audit, deps.log);
    const records = await McpServerRecords.load(deps.dataDir, deps.serviceId, deps.log);
    states.reset(records.all());
    const memory = await CatalogMemory.load(deps.dataDir, deps.log);
    memory.retain(records.all().map((record) => record.serverId));
    const providers = new OAuthProviders({
      serviceId: deps.serviceId,
      keyring: new KeyringBackend(deps.serviceId, deps.dataDir),
      log: deps.log,
      // OAuth requests to the server's origin carry the record's own headers, resolved as a connect
      // resolves them (R8); a header that cannot be resolved fails the request, sanitized.
      headersFor: async (record) => {
        const launch = await resolveLaunch(record, toLaunchSpec(record), {
          defaultCwd: deps.cwd,
          env: process.env,
          bearerToken: null,
        });
        return launch.kind === 'stdio' ? {} : launch.headers;
      },
    });
    await migrateSignIns(deps, records, providers, states);
    // The gate needs the connections' launch spec and the connections need the gate: the closure
    // breaks the cycle, and nothing calls it before `connections` exists.
    const launches = new LaunchApprovals(
      deps,
      records,
      (record) => connections.launchSpec(record),
      records.launchStore,
    );
    const connections = new ConnectionManager({
      servers: records,
      secrets: bearerSecrets(deps.serviceId, deps.dataDir),
      states,
      txns: transactions,
      launch: launches,
      oauth: providers,
      counter: countCatalog,
      transports: options.transports ?? createTransport,
      memory,
      defaultCwd: deps.cwd,
      log: deps.log,
    });
    const facade = new McpFacade({
      connections,
      states,
      approvals,
      mapping: { resources: deps.resources, log: deps.log },
      audit,
      log: deps.log,
    });
    const identities = new Map<string, Set<string>>();
    const authManager = new McpAuthManager({
      servers: records,
      launch: launches,
      states,
      txns: transactions,
      connections,
      providers,
      resolveHttpUrl,
      notices: new McpNotices(deps.events, deps.log),
      audit,
      log: deps.log,
      identitiesFor: (serverId) => [...(identities.get(serverId) ?? [])],
    });
    return new McpAuthority(
      deps,
      audit,
      states,
      transactions,
      approvals,
      facade,
      authManager,
      connections,
      records,
      launches,
      memory,
      identities,
    );
  }

  /** The user's servers (servers.json) in full; clients and the model see `serverView`s. */
  configured(): McpServerConfig[] {
    return this.servers.userRecords();
  }

  /** Every server in full: the user's, then the plugin layer's (disabled unless in effect). */
  allServers(): McpServerConfig[] {
    return this.servers.all();
  }

  /** The servers a run may reference and bind: the user's and its frozen plugin servers. */
  runServers(runId: string): Promise<McpServerConfig[]> {
    return this.servers.forRun(runId);
  }

  /** Adds or updates one user server from an edit (merged by `upsertRecord`); answers it saved. */
  async upsert(serverId: string, request: McpServerUpsertRequest): Promise<McpServerConfig> {
    return this.editor.upsert(serverId, request);
  }

  /** Stores one complete user record (a plugin server's copy); answers it as saved. */
  async put(record: McpServerConfig): Promise<McpServerConfig> {
    return this.editor.put(record);
  }

  /** Turns one user server on or off; turning it off disconnects it. */
  async setEnabled(serverId: string, enabled: boolean): Promise<void> {
    return this.editor.setEnabled(serverId, enabled, 'mcp:enabled');
  }

  approveLaunch(request: McpLaunchApproveRequest) {
    return this.editor.approve(request);
  }

  /** Commits removal and its cleanup receipt together. */
  async remove(serverId: string): Promise<void> {
    return this.editor.remove(serverId);
  }

  /** Revokes a user server immediately: no new calls, cancellable ones cancel. */
  async revoke(serverId: string): Promise<void> {
    return this.editor.setEnabled(serverId, false, 'mcp:revoke');
  }

  /** Every server's connection status; `launches.status` makes the rows clients list. */
  snapshot(): McpSnapshot {
    return buildSnapshot(this.servers.all(), this.states, this.editor.revision(), (serverId) =>
      this.connections.counts(serverId),
    );
  }

  /** Binds run-frozen runner proxies; catalog changes never leak into a run. */
  async prepareRunnerTools(host: McpProxyHost, signal?: AbortSignal) {
    this.editor.assertOpen();
    // T6b additive: a frozen staged selection narrows the bind; absent
    // staging preserves bind-all. A missing file is not an error.
    const selection = await loadRunMcpSelection(this.deps.dataDir, host.runId()).catch(() => null);
    return prepareMcpTools(
      host,
      {
        facade: this.facade,
        records: await this.runServers(host.runId()),
        rendered: (serverId, tool) => this.servers.renderedTool(serverId, tool),
        ...(selection ? { selected: selection.tools } : {}),
      },
      signal,
    );
  }

  async close(): Promise<void> {
    if (!(await this.editor.close())) return;
    for (const identity of this.editor.allIdentities()) this.transactions.revoke(identity);
    // Sign-ins end first, so no callback starts a token exchange while the connections close; then
    // every connection closes and waits for OAuth refreshes to save their rotated tokens.
    await this.authManager
      .closeAll()
      .catch((error: unknown) => this.closeFailed('sign-ins', error));
    await this.connections
      .closeAll()
      .catch((error: unknown) => this.closeFailed('connections', error));
    McpAuthority.instances.delete(this.deps.dataDir);
  }

  private closeFailed(what: string, error: unknown): void {
    this.deps.log.warn(`MCP ${what} did not close cleanly.`, { error: errorMessage(error) });
  }
}
