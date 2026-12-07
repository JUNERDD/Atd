import type { KeyringStatus } from './keyring.js';
import { resetKeyringCache } from './keyring-cache.js';

interface AsyncEntryLike {
  setPassword(password: string, signal?: AbortSignal | null): Promise<void>;
  getPassword(signal?: AbortSignal | null): Promise<string | undefined>;
  deleteCredential(signal?: AbortSignal | null): Promise<boolean>;
}

interface KeyringModule {
  AsyncEntry: new (
    service: string,
    username: string,
    options?: { linux?: { store?: 'secret-service' | 'keyutils' } } | null,
  ) => AsyncEntryLike;
  findCredentialsAsync?: (
    service: string,
    target?: string | null,
    signal?: AbortSignal | null,
  ) => Promise<Array<{ account: string; password: string }>>;
}

let cachedModule: KeyringModule | null | undefined;

export async function loadKeyring(): Promise<KeyringModule | null> {
  if (cachedModule !== undefined) return cachedModule;
  try {
    cachedModule = (await import('@napi-rs/keyring')) as unknown as KeyringModule;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

/** For tests and runtime probes that must not touch the real OS keyring. */
export function __setKeyringModuleForTests(module: KeyringModule | null | undefined): void {
  cachedModule = module;
  resetKeyringCache(module !== undefined);
}

/** Checks whether the native keyring module is loadable without touching the OS credential store. */
export async function hasKeyringModule(): Promise<boolean> {
  return (await loadKeyring()) !== null;
}

/** Non-mutating, gate-free passive probe for `isTestMode()` in-memory keyrings. */
export async function probeTestKeyringPassive(
  service: string,
  timeoutMs: number,
): Promise<KeyringStatus> {
  const module = await loadKeyring();
  if (!module) return { available: false, backend: 'unavailable', detail: 'Module missing.' };
  const backend: KeyringStatus['backend'] =
    process.platform === 'darwin'
      ? 'keychain'
      : process.platform === 'win32'
        ? 'credential-manager'
        : 'secret-service';
  try {
    const entry = new module.AsyncEntry(service, 'probe:passive', entryOptions());
    const ok = entry.getPassword(null).then((): KeyringStatus => ({
      available: true,
      backend,
      detail: 'Passive read check succeeded.',
    }));
    const timeout = new Promise<KeyringStatus>((resolve) =>
      setTimeout(
        () => resolve({ available: false, backend: 'unavailable', detail: 'Timed out.' }),
        timeoutMs,
      ),
    );
    return await Promise.race([ok, timeout]);
  } catch (error) {
    return {
      available: false,
      backend: 'unavailable',
      detail: error instanceof Error ? error.message : 'Passive check failed.',
    };
  }
}

export function entryOptions(): { linux?: { store?: 'secret-service' | 'keyutils' } } | undefined {
  // Linux-only pin; ignored on macOS/Windows. Requiring secret-service throws
  // instead of silently falling back to the in-memory keyutils store.
  return process.platform === 'linux' ? { linux: { store: 'secret-service' } } : undefined;
}

export class KeyringUnavailable extends Error {
  constructor(detail = 'No persistent credential backend is available.') {
    super(detail);
    this.name = 'KeyringUnavailable';
  }
}

export function asKeyringUnavailable(action: string, error: unknown): KeyringUnavailable {
  if (error instanceof KeyringUnavailable) return error;
  return new KeyringUnavailable(
    `The credential could not be ${action}: ${error instanceof Error ? error.message : 'unknown'}`,
  );
}

export async function keyringEntry(service: string, account: string): Promise<AsyncEntryLike> {
  const module = await loadKeyring();
  if (!module) throw new KeyringUnavailable('The OS keyring module is not installed.');
  try {
    return new module.AsyncEntry(service, account, entryOptions());
  } catch (error) {
    throw new KeyringUnavailable(
      error instanceof Error ? error.message : 'The OS keyring entry is unavailable.',
    );
  }
}
