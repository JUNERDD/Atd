import { errorMessage, type McpHttpAuth, type McpServerConfig } from '@atd/agent-contracts';
import { KeyringBackend } from '../credentials/keyring.js';
import type { Logger } from '../logging.js';
import { McpError } from './errors.js';
import {
  clientSecretAccount,
  KEYRING_REF,
  readServerFile,
  secretAccount,
  writeStoredServers,
  type StoredCleanup,
  type SecretKind,
  type StoredAuth,
  type StoredServer,
  type StoredValue,
  type StoredValues,
} from './server-file.js';
import { announceMcpChanged } from './changes.js';
import {
  pending,
  planCleanup,
  runCleanup,
  serverAccounts,
  validateCleanup,
} from './server-cleanup.js';
import { parseServerConfigs } from './servers.js';

/** Plugin listings read the stored servers without touching the keyring (plugins/host-plugins.ts). */
export { readStoredServers, secretAccount, type StoredServer } from './server-file.js';

/**
 * The user's MCP servers at rest. `servers.json` keeps each server with the NAMES of its stdio env
 * and HTTP header entries (server-file.ts); the OS keyring keeps their values, one account per
 * entry (`mcp:<serverKey>:env:<NAME>`, `mcp:<serverKey>:header:<Name>`, credentials/keyring.ts),
 * and an OAuth client secret under `mcp:<serverKey>:oauth-client-secret`. The
 * server key derives from the service, the server id and its principal, none of which an edit can
 * change, so an entry keeps its account until its name or server goes away. A value stays in plain
 * text only where no keyring could take it (secrets-migration.ts). Loading hydrates full records,
 * so everything that connects keeps reading complete env and header values.
 *
 * Invariants:
 * - The file never names a keyring value that was not written first: a save writes the values
 *   that changed, then the file, and only then deletes the values the file no longer names.
 * - A save that fails before its file is written puts back the keyring values it had changed.
 * - Removing a server, or moving it off bearer auth, deletes its bearer token as well.
 * - A value missing from the keyring at load turns its server off without that name, with a
 *   warning; a keyring that cannot be read at all fails the load and changes nothing.
 */

/** A keyring value a failed save changed, and what it held before (undefined: nothing). */
interface Written {
  account: string;
  before: string | undefined;
}

/** What one save has written, named and left in plain text so far. */
interface SaveState {
  written: Written[];
  named: Set<string>;
  plain: Map<string, string>;
}

export class McpServerStore {
  /** The values the keyring holds for the saved servers, by account, as last read or written. */
  private readonly held = new Map<string, string>();
  /** The values the file still keeps in plain text, by account. */
  private plain = new Map<string, string>();
  /** The saved servers' bearer token accounts, and whether each server uses bearer auth. */
  private saved: ReturnType<typeof serverAccounts> = new Map();
  private cleanup: StoredCleanup = { accounts: [], removed: [] };
  private committed: StoredServer[] = [];
  /** Saves run one at a time, so each sees the keyring as the previous one left it. */
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly dataDir: string,
    private readonly serviceId: string,
    private readonly log: Logger,
    private readonly keyring: KeyringBackend,
  ) {}

  /** Reads `servers.json` and hydrates every keyring value into full records. */
  static async load(
    dataDir: string,
    serviceId: string,
    log: Logger,
  ): Promise<{ store: McpServerStore; records: McpServerConfig[] }> {
    const store = new McpServerStore(
      dataDir,
      serviceId,
      log,
      new KeyringBackend(serviceId, dataDir),
    );
    const snapshot = await readServerFile(dataDir);
    const records: McpServerConfig[] = [];
    for (const server of snapshot.servers) records.push(await store.hydrate(server));
    const parsed = parseServerConfigs({ servers: records });
    store.saved = serverAccounts(serviceId, parsed);
    store.committed = snapshot.servers;
    if (snapshot.cleanup) {
      validateCleanup(serviceId, snapshot.cleanup);
      store.cleanup = planCleanup(
        new Map(),
        store.saved,
        [],
        new Set(store.held.keys()),
        snapshot.cleanup,
      );
      await store.retryCleanup();
    }
    return { store, records: parsed };
  }

  /** Persists the user's servers as a whole (see the invariants above). */
  save(next: McpServerConfig[], onCommitted?: () => Promise<void>): Promise<void> {
    const run = this.queue.then(() => this.write(next, onCommitted));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async hydrate(server: StoredServer): Promise<McpServerConfig> {
    const missing: string[] = [];
    const value = async (account: string, stored: StoredValue, label: string) => {
      if (typeof stored === 'string') {
        this.plain.set(account, stored);
        return stored;
      }
      const held = await this.read(account);
      if (held === undefined) missing.push(label);
      else this.held.set(account, held);
      return held;
    };
    const values = async (kind: SecretKind, stored: StoredValues) => {
      const out: Record<string, string> = {};
      for (const [name, entry] of Object.entries(stored)) {
        const account = secretAccount(this.serviceId, server, kind, name);
        const held = await value(account, entry, `${kind}:${name}`);
        if (held !== undefined) out[name] = held;
      }
      return out;
    };
    const auth = async (stored: StoredAuth): Promise<McpHttpAuth> => {
      if (stored.type !== 'oauth') return stored;
      const { clientSecret, ...rest } = stored;
      if (clientSecret === undefined) return rest;
      const account = clientSecretAccount(this.serviceId, server);
      const held = await value(account, clientSecret, 'oauth:clientSecret');
      return held === undefined ? rest : { ...rest, clientSecret: held };
    };
    const { stdio, http } = server;
    const record: McpServerConfig = {
      ...server,
      exposure: server.exposure ?? 'auto',
      stdio: stdio && { ...stdio, env: await values('env', stdio.env) },
      http: http && {
        ...http,
        headers: await values('header', http.headers),
        auth: await auth(http.auth),
      },
    };
    if (!missing.length) return record;
    this.log.warn(
      'Saved MCP server values are missing from the OS keyring; the server stays off until they are sent again.',
      { serverId: server.serverId, missing },
    );
    return { ...record, disabled: true };
  }

  private async read(account: string): Promise<string | undefined> {
    try {
      return await this.keyring.get(account);
    } catch (error) {
      throw new Error(
        `Saved MCP servers could not be loaded: the OS keyring could not be read (${errorMessage(error)}). servers.json and the keyring are unchanged.`,
      );
    }
  }

  private async retryCleanup(): Promise<void> {
    if (!pending(this.cleanup)) return;
    this.cleanup = await runCleanup(this.cleanup, this.keyring, this.log);
    try {
      await writeStoredServers(this.dataDir, this.committed, this.cleanup);
    } catch {
      // The prior atomic snapshot still carries every obligation. Replay is idempotent.
      this.log.warn(
        'MCP credential cleanup could not update its receipt. It will be retried on reload.',
      );
    }
  }

  private async write(next: McpServerConfig[], onCommitted?: () => Promise<void>): Promise<void> {
    const active = serverAccounts(this.serviceId, next);
    // A removed identity can carry an old OAuth sign-in or bearer. Reuse only after revocation.
    const overlaps = () =>
      [...active].some(
        ([base, auth]) =>
          this.cleanup.removed.includes(base) ||
          this.cleanup.accounts.some(
            (account) =>
              (account === base && auth === 'bearer') ||
              (!this.saved.has(base) && account.startsWith(base + ':')),
          ),
      );
    if (overlaps()) {
      await this.retryCleanup();
      if (overlaps())
        throw new Error(
          'MCP credentials from the prior configuration still require cleanup. Retry when the keyring is available.',
        );
    }
    const written: Written[] = [];
    const named = new Set<string>();
    const plain = new Map<string, string>();
    try {
      const servers: StoredServer[] = [];
      for (const record of next) {
        const save = { written, named, plain };
        const stash = (kind: SecretKind, values: Record<string, string>) =>
          this.stash(record, kind, values, save);
        const { stdio, http } = record;
        servers.push({
          ...record,
          stdio: stdio && { ...stdio, env: await stash('env', stdio.env) },
          http: http && {
            ...http,
            headers: await stash('header', http.headers),
            auth: await this.stashAuth(record, http.auth, save),
          },
        });
      }
      const cleanup = planCleanup(this.saved, active, this.held.keys(), named, this.cleanup);
      await writeStoredServers(this.dataDir, servers, cleanup);
      this.committed = servers;
      this.cleanup = cleanup;
    } catch (error) {
      await this.restore(written);
      throw error;
    }
    this.plain = plain;
    this.saved = active;
    for (const account of this.cleanup.accounts) this.held.delete(account);
    // Stop old credential writers after the catalog and its cleanup receipt are durable.
    await onCommitted?.();
    try {
      announceMcpChanged(this.dataDir);
    } catch {
      this.log.warn('A listener could not announce the committed MCP configuration.');
    }
    await this.retryCleanup();
  }

  /** One env or header map as stored (see `stashValue`). */
  private async stash(
    server: Pick<McpServerConfig, 'serverId' | 'principal'>,
    kind: SecretKind,
    values: Record<string, string>,
    save: SaveState,
  ): Promise<StoredValues> {
    const what = kind === 'env' ? 'environment variable' : 'header';
    const stored: StoredValues = {};
    for (const [name, value] of Object.entries(values)) {
      const account = secretAccount(this.serviceId, server, kind, name);
      stored[name] = await this.stashValue(
        server.serverId,
        account,
        value,
        `${what} "${name}"`,
        save,
      );
    }
    return stored;
  }

  /** The auth as stored: an OAuth client secret goes to the keyring like a header value. */
  private async stashAuth(
    server: Pick<McpServerConfig, 'serverId' | 'principal'>,
    auth: McpHttpAuth,
    save: SaveState,
  ): Promise<StoredAuth> {
    if (auth.type !== 'oauth' || auth.clientSecret === undefined) return auth;
    const account = clientSecretAccount(this.serviceId, server);
    const { serverId } = server;
    const what = 'OAuth client secret';
    return {
      ...auth,
      clientSecret: await this.stashValue(serverId, account, auth.clientSecret, what, save),
    };
  }

  /** One value as stored: an unchanged plain value stays, everything else is written. */
  private async stashValue(
    serverId: string,
    account: string,
    value: string,
    what: string,
    save: SaveState,
  ): Promise<StoredValue> {
    const before = this.held.get(account);
    if (before !== value && this.plain.get(account) === value) {
      // The startup migration moves it once a keyring is there; a save never has to.
      save.plain.set(account, value);
      return value;
    }
    if (before !== value) {
      try {
        await this.keyring.set(account, value);
      } catch (error) {
        throw new McpError(
          'internal',
          serverId,
          `MCP server ${serverId} was not saved: its ${what} could not be stored in the OS keyring (${errorMessage(error)}).`,
        );
      }
      save.written.push({ account, before });
      this.held.set(account, value);
    }
    save.named.add(account);
    return KEYRING_REF;
  }

  /** Puts back what a failed save wrote; a value that cannot be put back is no longer trusted. */
  private async restore(written: readonly Written[]): Promise<void> {
    for (const { account, before } of [...written].reverse()) {
      try {
        if (before === undefined) await this.keyring.delete(account);
        else await this.keyring.set(account, before);
        if (before === undefined) this.held.delete(account);
        else this.held.set(account, before);
      } catch (error) {
        this.held.delete(account);
        this.log.warn('An MCP keyring value could not be restored after a failed save.', {
          account,
          error: errorMessage(error),
        });
      }
    }
  }
}
