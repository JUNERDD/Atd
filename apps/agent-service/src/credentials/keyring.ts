/**
 * Persistent credentials on `@napi-rs/keyring`; Windows uses it for the two fixed 32-byte keys
 * and wraps provider, MCP, and plugin values in the profile's encrypted vault.
 *
 * Namespace (freeze candidate `keyring-namespace v1`):
 * - keyring service: `ai-agent-service:<serviceId>`
 * - keyring account: `provider:<connectionId>`
 * - MCP server entries: account `mcp:<serverKey>` (see server-keys.ts), the server's bearer token
 * - MCP stdio env and HTTP header values: `mcp:<serverKey>:env:<NAME>` and
 *   `mcp:<serverKey>:header:<Name>` (mcp/server-store.ts)
 * - MCP OAuth sign-in: account `mcp:<serverKey>:oauth`, one JSON document per server with its
 *   client registration and tokens (mcp/oauth-store.ts); it sits under the server's own account
 *   prefix, so removing the server deletes it
 * - sensitive plugin config: account `plugin:<pluginId>:<key>` (plugins/secrets.ts); plugin ids
 *   never contain `:` and config keys are identifiers, so accounts cannot collide
 * - launch approval key: account `security:launch-approval-key` (mcp/launch-key.ts), the profile's
 *   random HMAC key for MCP launch fingerprints, never written to the data dir
 *
 * Linux pins `secret-service`; keyutils is kernel memory and must never be
 * reported as persistent storage. When no durable backend exists the backend
 * reports unavailable truthfully and the service keeps running on explicit
 * temporary credentials (see credentials.ts TempCredentialStore).
 *
 * Only `readKeyringItem` reaches outside this service's namespace: the one-time import of
 * pi-mcp-adapter's OAuth credentials reads that product's own keychain service, and nothing here
 * writes to or deletes from it.
 */
import { randomUUID } from 'node:crypto';
import {
  dedupeInflight,
  getCachedSecret,
  hasCachedSecret,
  inflightGets,
  invalidateSecretCache,
  isTestMode,
  runCachedStatus,
  secretCache,
  withKeyringGate,
} from './keyring-cache.js';
import {
  asKeyringUnavailable,
  entryOptions,
  keyringEntry,
  KeyringUnavailable,
  loadKeyring,
  probeTestKeyringPassive as probeTestNativeRead,
} from './keyring-native.js';
import { windowsStatus, windowsVault } from './keyring-windows.js';
import { decodeCredentialKey, isVaultAccount, type WindowsCredentialVault } from './win-vault.js';

export {
  __setKeyringModuleForTests,
  hasKeyringModule,
  KeyringUnavailable,
} from './keyring-native.js';

export interface KeyringStatus {
  available: boolean;
  backend: 'keychain' | 'credential-manager' | 'secret-service' | 'unavailable';
  detail: string;
}

export function keyringServiceName(serviceId: string): string {
  return `ai-agent-service:${serviceId}`;
}

export function keyringAccount(connectionId: string): string {
  return `provider:${connectionId}`;
}

export function keyringMcpAccount(serverKey: string): string {
  return `mcp:${serverKey}`;
}

/**
 * One stdio env or HTTP header value of an MCP server. The server key has a fixed shape
 * (`mcp:<serviceId>:<serverId>:<hash8>`, see server-keys.ts) and the name is everything after the
 * kind, so each (server, kind, name) has its own account, and the server's own `mcp:<serverKey>`
 * account (its bearer token) prefixes all of them.
 */
export function keyringMcpSecretAccount(
  serverKey: string,
  kind: 'env' | 'header',
  name: string,
): string {
  return `${keyringMcpAccount(serverKey)}:${kind}:${name}`;
}

/** The OAuth sign-in of one MCP server (client registration and tokens); see mcp/oauth-store.ts. */
export function keyringMcpOAuthAccount(serverKey: string): string {
  return `${keyringMcpAccount(serverKey)}:oauth`;
}

export const LAUNCH_APPROVAL_KEY_ACCOUNT = 'security:launch-approval-key';

export function keyringPluginAccount(pluginId: string, key: string): string {
  return `plugin:${pluginId}:${key}`;
}

/** Non-mutating and gate-free, so a diagnostics check cannot trigger a keychain prompt. */
export function probeTestKeyringPassive(
  serviceId: string,
  timeoutMs: number,
): Promise<KeyringStatus> {
  return probeTestNativeRead(keyringServiceName(serviceId), timeoutMs);
}

function windowsKeyring(): boolean {
  return process.platform === 'win32' && !isTestMode();
}

/** Persistent keyring partitioned by service identity. */
export class KeyringBackend {
  private readonly service: string;

  constructor(
    serviceId: string,
    private readonly dataDir?: string,
  ) {
    if (!serviceId) throw new Error('KeyringBackend requires a serviceId.');
    this.service = keyringServiceName(serviceId);
  }

  private vault(): WindowsCredentialVault {
    if (!this.dataDir)
      throw new KeyringUnavailable('Windows credential storage needs a data directory.');
    return windowsVault(this.service, this.dataDir);
  }

  private entry(account: string) {
    return keyringEntry(this.service, account);
  }

  private async useVault<T>(
    account: string,
    action: string,
    operation: (vault: WindowsCredentialVault) => Promise<T>,
  ): Promise<T> {
    if (!isVaultAccount(account))
      throw new KeyringUnavailable('This Windows credential account is unsupported.');
    try {
      return await operation(this.vault());
    } catch (error) {
      throw asKeyringUnavailable(action, error);
    }
  }

  /** Probe with a throwaway entry; never reports keyutils as persistent. */
  async status(signal?: AbortSignal): Promise<KeyringStatus> {
    if (windowsKeyring()) {
      if (!this.dataDir)
        return { available: false, backend: 'unavailable', detail: 'Data directory missing.' };
      return windowsStatus(this.service, this.dataDir, signal);
    }
    return runCachedStatus(this.service, signal, () =>
      withKeyringGate<KeyringStatus>(async () => {
        const module = await loadKeyring();
        if (!module) return { available: false, backend: 'unavailable', detail: 'Module missing.' };
        try {
          const entry = new module.AsyncEntry(this.service, 'probe:availability', entryOptions());
          await entry.setPassword(`probe-${Date.now()}`, signal ?? null);
          await entry.getPassword(signal ?? null);
          await entry.deleteCredential(signal ?? null);
          return {
            available: true,
            backend:
              process.platform === 'darwin'
                ? 'keychain'
                : process.platform === 'win32'
                  ? 'credential-manager'
                  : 'secret-service',
            detail: 'Probe write/read/delete succeeded.',
          };
        } catch (error) {
          return {
            available: false,
            backend: 'unavailable',
            detail: error instanceof Error ? error.message : 'Probe failed.',
          };
        }
      }),
    );
  }

  async set(account: string, secret: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (windowsKeyring()) {
      if (account !== LAUNCH_APPROVAL_KEY_ACCOUNT)
        return this.useVault(account, 'stored', (vault) => vault.set(account, secret, signal));
      if (!decodeCredentialKey(secret))
        throw new KeyringUnavailable('The launch approval key must contain 32 bytes.');
    }
    const key = `${this.service}\0${account}`;
    invalidateSecretCache(key);
    try {
      await withKeyringGate(async () => {
        signal?.throwIfAborted();
        try {
          await (await this.entry(account)).setPassword(secret, signal ?? null);
        } catch (error) {
          if (signal?.aborted || process.platform !== 'darwin' || isTestMode()) throw error;
          // Prove the keychain is unlocked and accepts `secret` before deleting a legacy ACL item.
          const probe = await this.entry(`probe:replace:${randomUUID()}`);
          await probe.setPassword(secret, signal ?? null);
          await probe.deleteCredential(null).catch(() => false);
          await (await this.entry(account)).deleteCredential(signal ?? null);
          await (await this.entry(account)).setPassword(secret, signal ?? null);
        }
        if (!isTestMode() && !windowsKeyring()) secretCache.set(key, secret);
      });
    } catch (error) {
      secretCache.delete(key);
      throw asKeyringUnavailable('stored', error);
    }
  }

  async get(account: string, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    if (windowsKeyring() && account !== LAUNCH_APPROVAL_KEY_ACCOUNT)
      return this.useVault(account, 'read', (vault) => vault.get(account, signal));
    const key = `${this.service}\0${account}`;
    // A second process may revoke or rotate the one value read directly from Credential Manager.
    const cache = !isTestMode() && !windowsKeyring();
    if (cache && hasCachedSecret(key)) return getCachedSecret(key);
    const read = async (): Promise<string | undefined> => {
      try {
        return await withKeyringGate(async () => {
          signal?.throwIfAborted();
          if (cache && hasCachedSecret(key)) return getCachedSecret(key);
          const value =
            (await (await this.entry(account)).getPassword(signal ?? null)) ?? undefined;
          if (typeof value === 'string' && cache) secretCache.set(key, value);
          else if (value === undefined) secretCache.delete(key);
          return value;
        });
      } catch (error) {
        secretCache.delete(key);
        throw asKeyringUnavailable('read', error);
      }
    };
    return signal ? read() : dedupeInflight(inflightGets, key, read);
  }

  async delete(account: string, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    if (windowsKeyring() && account !== LAUNCH_APPROVAL_KEY_ACCOUNT)
      return this.useVault(account, 'deleted', (vault) => vault.delete(account, signal));
    const key = `${this.service}\0${account}`;
    invalidateSecretCache(key);
    try {
      return await withKeyringGate(async () => {
        signal?.throwIfAborted();
        return await (await this.entry(account)).deleteCredential(signal ?? null);
      });
    } catch (error) {
      throw asKeyringUnavailable('deleted', error);
    } finally {
      secretCache.delete(key);
    }
  }

  /** Lists accounts in this service namespace; secret values are never returned. */
  async listAccounts(signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted();
    if (windowsKeyring()) {
      try {
        return await this.vault().list(signal);
      } catch (error) {
        throw asKeyringUnavailable('listed', error);
      }
    }
    return withKeyringGate(async () => {
      signal?.throwIfAborted();
      const module = await loadKeyring();
      if (!module?.findCredentialsAsync)
        throw new KeyringUnavailable('The OS keyring cannot enumerate accounts.');
      try {
        const found = await module.findCredentialsAsync(this.service, null, signal ?? null);
        return found.map((item) => item.account);
      } catch (error) {
        throw asKeyringUnavailable('listed', error);
      }
    });
  }
}

/**
 * Reads one item of another keychain service by its exact name (not prefixed with
 * `ai-agent-service:`): the one-time import of pi-mcp-adapter's OAuth credentials
 * (mcp/oauth-migration.ts). Answers undefined when the item does not exist and throws
 * `KeyringUnavailable` when the keychain cannot be read. There is deliberately no way to write or
 * delete a foreign item.
 */
export async function readKeyringItem(
  service: string,
  account: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted();
  return withKeyringGate(async () => {
    signal?.throwIfAborted();
    const module = await loadKeyring();
    if (!module) throw new KeyringUnavailable('The OS keyring module is not installed.');
    try {
      const entry = new module.AsyncEntry(service, account, entryOptions());
      return (await entry.getPassword(signal ?? null)) ?? undefined;
    } catch (error) {
      throw asKeyringUnavailable('read', error);
    }
  });
}
