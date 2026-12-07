import path from 'node:path';
import { keyringServiceName, type KeyringStatus } from './keyring.js';
import { asKeyringUnavailable, keyringEntry } from './keyring-native.js';
import { VAULT_MASTER_KEY_ACCOUNT, WindowsCredentialVault } from './win-vault.js';

const MAX_CACHED_VAULTS = 64;
const vaults = new Map<string, WindowsCredentialVault>();

export function windowsVault(service: string, dataDir: string): WindowsCredentialVault {
  const key = `${service}\0${path.resolve(dataDir)}`;
  const existing = vaults.get(key);
  if (existing) return existing;
  if (vaults.size >= MAX_CACHED_VAULTS) {
    const oldest = vaults.keys().next().value;
    if (oldest !== undefined) vaults.delete(oldest);
  }
  const created = new WindowsCredentialVault(dataDir, service, {
    get: async (signal) =>
      (await (await keyringEntry(service, VAULT_MASTER_KEY_ACCOUNT)).getPassword(signal)) ??
      undefined,
    set: async (secret, signal) =>
      (await keyringEntry(service, VAULT_MASTER_KEY_ACCOUNT)).setPassword(secret, signal),
  });
  vaults.set(key, created);
  return created;
}

export async function recoverLostWindowsVault(serviceId: string, dataDir: string): Promise<string> {
  return windowsVault(keyringServiceName(serviceId), dataDir).recoverLostMaster();
}

export async function windowsStatus(
  service: string,
  dataDir: string,
  signal?: AbortSignal,
): Promise<KeyringStatus> {
  try {
    const created = await windowsVault(service, dataDir).probe(signal);
    return {
      available: true,
      backend: 'credential-manager',
      detail: created ? 'Vault master key is readable.' : 'Vault master key is not created yet.',
    };
  } catch (error) {
    return {
      available: false,
      backend: 'unavailable',
      detail: asKeyringUnavailable('read', error).message,
    };
  }
}

export async function probeWindowsKeyringPassive(
  service: string,
  dataDir: string,
  timeoutMs: number,
): Promise<KeyringStatus> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<KeyringStatus>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ available: false, backend: 'unavailable', detail: 'Timed out.' });
    }, timeoutMs);
  });
  try {
    return await Promise.race([windowsStatus(service, dataDir, controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
