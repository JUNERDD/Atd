import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from '../config.js';
import {
  acquireWindowsFileLock,
  checkExistingWindowsPrivateFile,
  protectExistingWindowsFile,
  withWindowsKeyringLock,
  withWindowsPrivateDirectory,
} from '../windows-storage.js';

export const VAULT_MASTER_KEY_ACCOUNT = 'security:vault-master-key';
const KEY_CHECK = 'security:vault-check';
const CIPHER = 'aes-256-gcm';
const HKDF_EMPTY_SALT = Buffer.alloc(32);
const HKDF_FIRST_BLOCK = Buffer.from([1]);
const LOCK_TIMEOUT_MS = 10_000;

interface Envelope {
  iv: string;
  tag: string;
  data: string;
}

interface VaultState {
  version: 1;
  check: Envelope;
  entries: Record<string, Envelope>;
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

export function decodeCredentialKey(stored: string): Buffer | undefined {
  const key = Buffer.from(stored, 'base64');
  return key.length === 32 && key.toString('base64') === stored ? key : undefined;
}

export function isVaultAccount(account: string): boolean {
  return (
    /^(provider|mcp|plugin):.+$/s.test(account) && !account.includes('\0') && account.isWellFormed()
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnvelope(value: unknown): value is Envelope {
  return (
    isObject(value) &&
    canonicalBase64(value.iv, 12) &&
    canonicalBase64(value.tag, 16) &&
    canonicalBase64(value.data)
  );
}

function canonicalBase64(value: unknown, length?: number): value is string {
  if (typeof value !== 'string') return false;
  const decoded = Buffer.from(value, 'base64');
  return (
    (length === undefined || decoded.length === length) && decoded.toString('base64') === value
  );
}

function parseVault(text: string): VaultState {
  const raw: unknown = JSON.parse(text);
  if (!isObject(raw) || raw.version !== 1 || !isEnvelope(raw.check) || !isObject(raw.entries))
    throw new Error('The Windows credential vault has an invalid format.');
  const entries = Object.create(null) as VaultState['entries'];
  for (const [account, envelope] of Object.entries(raw.entries)) {
    if (!isVaultAccount(account) || !isEnvelope(envelope))
      throw new Error('The Windows credential vault contains an invalid record.');
    entries[account] = envelope;
  }
  return { version: 1, check: raw.check, entries };
}

function boundKey(master: Buffer, context: Buffer): Buffer {
  // RFC 5869 Extract and the first Expand block (one SHA-256 output). Node's hkdfSync
  // caps the info string at 1,024 bytes, shorter than some UTF-8 MCP accounts.
  const extracted = createHmac('sha256', HKDF_EMPTY_SALT).update(master).digest();
  return createHmac('sha256', extracted).update(context).update(HKDF_FIRST_BLOCK).digest();
}

function seal(master: Buffer, context: Buffer, value: string): Envelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, boundKey(master, context), iv);
  cipher.setAAD(context);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function unseal(master: Buffer, context: Buffer, secret: Envelope): string {
  try {
    const iv = Buffer.from(secret.iv, 'base64');
    const tag = Buffer.from(secret.tag, 'base64');
    const data = Buffer.from(secret.data, 'base64');
    const decipher = createDecipheriv(CIPHER, boundKey(master, context), iv, { authTagLength: 16 });
    decipher.setAAD(context);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Windows credential vault authentication failed.');
  }
}

/** The vault file is replaceable. The fixed 32-byte master lives in Credential Manager. */
export class WindowsCredentialVault {
  private readonly dir: string;
  private readonly file: string;

  constructor(
    dataDir: string,
    private readonly service: string,
    private readonly keyring: VaultKey,
    private readonly storage: VaultStorage = nativeStorage,
  ) {
    this.dir = path.join(dataDir, 'credentials');
    this.file = path.join(this.dir, 'vault.v1.json');
  }

  async get(account: string, signal?: AbortSignal): Promise<string | undefined> {
    const opened = await this.open(signal);
    const envelope = opened?.state.entries[account];
    return opened && envelope ? unseal(opened.master, this.context(account), envelope) : undefined;
  }

  async list(signal?: AbortSignal): Promise<string[]> {
    const opened = await this.open(signal);
    if (!opened) return [];
    return Object.entries(opened.state.entries).map(([account, value]) => {
      unseal(opened.master, this.context(account), value);
      return account;
    });
  }

  async set(account: string, value: string, signal?: AbortSignal): Promise<void> {
    if (!isVaultAccount(account)) throw new Error('The Windows credential account is invalid.');
    await this.mutate(signal, async (pin) => {
      const { state, master } = (await this.open(pin)) ?? (await this.initialize(pin));
      state.entries[account] = seal(master, this.context(account), value);
      pin.throwIfAborted();
      await atomicWrite(this.file, state, undefined, pin);
    });
  }

  async delete(account: string, signal?: AbortSignal): Promise<boolean> {
    // A delete on a fresh profile is already satisfied.
    if (!(await this.open(signal))?.state.entries[account]) return false;
    return this.mutate(signal, async (pin) => {
      const opened = await this.open(pin);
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
          const state = await this.readState(pin);
          if (!state) throw new Error('There is no Windows credential vault to recover.');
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
    return (await this.open(signal)) !== undefined || (await this.masterKey(signal)) !== undefined;
  }

  private context(account: string): Buffer {
    return Buffer.from(`${this.service}\0${account}`);
  }

  private async masterKey(signal?: AbortSignal): Promise<Buffer | undefined> {
    signal?.throwIfAborted();
    const stored = await this.keyring.get(signal);
    if (stored === undefined) return undefined;
    const master = decodeCredentialKey(stored);
    if (!master) throw new Error('The Windows vault master key is malformed.');
    return master;
  }

  private async readState(signal?: AbortSignal): Promise<VaultState | undefined> {
    signal?.throwIfAborted();
    await this.storage.check(this.file);
    let text: string;
    try {
      text = await readFile(this.file, { encoding: 'utf8', signal });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
    return parseVault(text);
  }

  private async open(
    signal?: AbortSignal,
  ): Promise<{ state: VaultState; master: Buffer } | undefined> {
    const state = await this.readState(signal);
    if (!state) return undefined;
    const master = await this.masterKey(signal);
    if (!master)
      throw new Error(
        'The Windows vault master key is missing. Restore it or use agent-service recover-windows-vault --dataDir <dir> to preserve the encrypted vault and sign in again.',
      );
    unseal(master, this.context(KEY_CHECK), state.check);
    return { state, master };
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
          pin.throwIfAborted();
          await this.storage.protect(this.file);
          pin.throwIfAborted();
          return await operation(pin);
        } finally {
          await release();
        }
      },
      signal,
    );
  }
}
