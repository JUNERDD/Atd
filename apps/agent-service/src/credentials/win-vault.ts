import { randomBytes, randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, rename } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from '../config.js';
import {
  acquireWindowsFileLock,
  checkExistingWindowsPrivateFile,
  protectExistingWindowsFile,
  withWindowsKeyringLock,
  withWindowsPrivateDirectory,
} from '../windows-storage.js';
import {
  decodeCredentialKey,
  isVaultAccount,
  parseVault,
  seal,
  unseal,
  type VaultState,
} from './win-vault-crypto.js';

export { decodeCredentialKey, isVaultAccount };

export const VAULT_MASTER_KEY_ACCOUNT = 'security:vault-master-key';
const KEY_CHECK = 'security:vault-check';
const LOCK_TIMEOUT_MS = 10_000;
const MISSING_MASTER_MESSAGE =
  'The Windows vault master key is missing. Restore it or use agent-service recover-windows-vault --dataDir <dir> to preserve the encrypted vault and sign in again.';

interface CachedVault {
  stats: BigIntStats;
  master: Buffer;
  state: VaultState;
  decrypted: Map<string, string>;
}

interface VaultKey {
  get(signal?: AbortSignal): Promise<string | undefined>;
  set(secret: string, signal?: AbortSignal): Promise<void>;
}

interface VaultStorage {
  withDirectory<T>(
    dir: string,
    operation: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  lock(
    file: string,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<(() => Promise<void>) | undefined>;
  protect(file: string): Promise<void>;
  check(file: string): Promise<void>;
  initializeKey<T>(service: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

const nativeStorage: VaultStorage = {
  withDirectory: withWindowsPrivateDirectory,
  lock: acquireWindowsFileLock,
  protect: protectExistingWindowsFile,
  check: checkExistingWindowsPrivateFile,
  initializeKey: withWindowsKeyringLock,
};

function sameSnapshot(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.mtimeMs === right.mtimeMs &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs &&
    left.size === right.size &&
    left.ino === right.ino
  );
}

/** The vault file is replaceable. The fixed 32-byte master lives in Credential Manager. */
export class WindowsCredentialVault {
  private readonly dir: string;
  private readonly file: string;
  private cached: CachedVault | undefined;
  private writeGeneration = 0;

  constructor(
    dataDir: string,
    private readonly service: string,
    private readonly keyring: VaultKey,
    private readonly storage: VaultStorage = nativeStorage,
  ) {
    this.dir = path.join(dataDir, 'credentials');
    this.file = path.join(this.dir, 'vault.v1.json');
  }

  private invalidateCache(): void {
    this.writeGeneration += 1;
    this.cached = undefined;
  }

  async get(account: string, signal?: AbortSignal): Promise<string | undefined> {
    const opened = await this.openCached(signal);
    const envelope = opened?.state.entries[account];
    if (!opened || !envelope) return undefined;
    const hit = opened.decrypted.get(account);
    if (hit !== undefined) return hit;
    const plain = unseal(opened.master, this.context(account), envelope);
    opened.decrypted.set(account, plain);
    return plain;
  }

  async list(signal?: AbortSignal): Promise<string[]> {
    const opened = await this.openCached(signal);
    if (!opened) return [];
    return Object.entries(opened.state.entries).map(([account, value]) => {
      if (!opened.decrypted.has(account)) {
        opened.decrypted.set(account, unseal(opened.master, this.context(account), value));
      }
      return account;
    });
  }

  async set(account: string, value: string, signal?: AbortSignal): Promise<void> {
    if (!isVaultAccount(account)) throw new Error('The Windows credential account is invalid.');
    await this.mutate(signal, async (pin) => {
      const { state, master } = (await this.openUncached(pin)) ?? (await this.initialize(pin));
      state.entries[account] = seal(master, this.context(account), value);
      pin.throwIfAborted();
      await atomicWrite(this.file, state, undefined, pin);
    });
  }

  async delete(account: string, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    if ((await this.statPath()) === undefined) return false;
    return this.mutate(signal, async (pin) => {
      if ((await this.statPath()) === undefined) return false;
      const opened = await this.openUncached(pin);
      const previous = opened?.state.entries[account];
      if (!opened || !previous) return false;
      unseal(opened.master, this.context(account), previous);
      delete opened.state.entries[account];
      pin.throwIfAborted();
      await atomicWrite(this.file, opened.state, undefined, pin);
      return true;
    });
  }

  /** Preserves the unreadable vault when Credential Manager confirms the master is absent. */
  async recoverLostMaster(signal?: AbortSignal): Promise<string> {
    return this.mutate(signal, (pin) =>
      this.storage.initializeKey(
        this.service,
        async () => {
          const read = await this.readState(pin);
          if (!read) throw new Error('There is no Windows credential vault to recover.');
          if ((await this.masterKey(pin)) !== undefined)
            throw new Error(
              'The Windows vault master key is present. Recovery requires a missing key.',
            );
          const backup = path.join(this.dir, `vault.v1.lost-master-${randomUUID()}.json`);
          pin.throwIfAborted();
          // Same-directory atomic move preserves the encrypted bytes and the protected ACL.
          await rename(this.file, backup);
          return backup;
        },
        pin,
      ),
    );
  }

  /** Checks keyring readability and an existing vault's integrity without mutating either. */
  async probe(signal?: AbortSignal): Promise<boolean> {
    return (
      (await this.openCached(signal)) !== undefined || (await this.masterKey(signal)) !== undefined
    );
  }

  private context(account: string): Buffer {
    return Buffer.from(`${this.service}\0${account}`);
  }

  private async statPath(): Promise<BigIntStats | undefined> {
    try {
      return await lstat(this.file, { bigint: true });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async masterKey(signal?: AbortSignal): Promise<Buffer | undefined> {
    signal?.throwIfAborted();
    const stored = await this.keyring.get(signal);
    if (stored === undefined) return undefined;
    const master = decodeCredentialKey(stored);
    if (!master) throw new Error('The Windows vault master key is malformed.');
    return master;
  }

  private async readState(
    signal?: AbortSignal,
  ): Promise<{ state: VaultState; stats: BigIntStats; stable: boolean } | undefined> {
    signal?.throwIfAborted();
    await this.storage.check(this.file);
    let handle;
    try {
      handle = await open(this.file, 'r');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile()) throw new Error('The Windows credential vault must be a regular file.');
      const text = await handle.readFile({ encoding: 'utf8', signal });
      const after = await handle.stat({ bigint: true });
      return { state: parseVault(text), stats: after, stable: sameSnapshot(before, after) };
    } finally {
      await handle.close();
    }
  }

  private async openCached(signal?: AbortSignal): Promise<CachedVault | undefined> {
    signal?.throwIfAborted();
    const generation = this.writeGeneration;
    const stats = await this.statPath();
    if (!stats) {
      if (this.writeGeneration === generation) this.cached = undefined;
      return undefined;
    }
    const current = this.cached;
    if (
      current &&
      this.writeGeneration === generation &&
      stats.isFile() &&
      sameSnapshot(current.stats, stats)
    ) {
      const master = await this.masterKey(signal);
      if (!master) {
        if (this.writeGeneration === generation) this.cached = undefined;
        throw new Error(MISSING_MASTER_MESSAGE);
      }
      if (!master.equals(current.master)) {
        unseal(master, this.context(KEY_CHECK), current.state.check);
        if (this.writeGeneration !== generation || this.cached !== current) {
          return { stats: current.stats, state: current.state, master, decrypted: new Map() };
        }
        current.decrypted.clear();
        current.master = master;
      }
      return current;
    }
    const readGen = this.writeGeneration;
    const opened = await this.openUncached(signal);
    if (!opened) {
      if (this.writeGeneration === readGen) this.cached = undefined;
      return undefined;
    }
    const next: CachedVault = {
      stats: opened.stats,
      master: opened.master,
      state: opened.state,
      decrypted: new Map(),
    };
    if (opened.stable && this.writeGeneration === readGen) this.cached = next;
    return next;
  }

  private async openUncached(
    signal?: AbortSignal,
  ): Promise<
    { state: VaultState; master: Buffer; stats: BigIntStats; stable: boolean } | undefined
  > {
    const read = await this.readState(signal);
    if (!read) return undefined;
    const master = await this.masterKey(signal);
    if (!master) throw new Error(MISSING_MASTER_MESSAGE);
    unseal(master, this.context(KEY_CHECK), read.state.check);
    return { state: read.state, master, stats: read.stats, stable: read.stable };
  }

  private async initialize(signal?: AbortSignal): Promise<{ state: VaultState; master: Buffer }> {
    const master = await this.storage.initializeKey(
      this.service,
      async () => {
        const existing = await this.masterKey(signal);
        if (existing) return existing;
        const created = randomBytes(32);
        await this.keyring.set(created.toString('base64'), signal);
        return created;
      },
      signal,
    );
    const state: VaultState = {
      version: 1,
      check: seal(master, this.context(KEY_CHECK), ''),
      entries: Object.create(null) as VaultState['entries'],
    };
    return { state, master };
  }

  private async mutate<T>(
    signal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted();
    this.invalidateCache();
    return this.storage.withDirectory(
      this.dir,
      async (pin) => {
        const release = await this.storage.lock(
          path.join(this.dir, '.vault-writer'),
          LOCK_TIMEOUT_MS,
          pin,
        );
        if (!release) throw new Error('Timed out waiting to update the Windows credential vault.');
        try {
          this.invalidateCache();
          pin.throwIfAborted();
          await this.storage.protect(this.file);
          pin.throwIfAborted();
          return await operation(pin);
        } finally {
          this.invalidateCache();
          await release();
        }
      },
      signal,
    );
  }
}
