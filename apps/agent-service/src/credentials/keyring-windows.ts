import { keyringServiceName, type KeyringStatus } from './keyring.js';
import { asKeyringUnavailable, keyringEntry } from './keyring-native.js';
import { VAULT_MASTER_KEY_ACCOUNT, WindowsCredentialVault } from './win-vault.js';

export function windowsVault(service: string, dataDir: string): WindowsCredentialVault {
  return new WindowsCredentialVault(dataDir, service, {
    get: async (signal) =>
      (await (await keyringEntry(service, VAULT_MASTER_KEY_ACCOUNT)).getPassword(signal)) ??
      undefined,
    set: async (key, signal) =>
      (await keyringEntry(service, VAULT_MASTER_KEY_ACCOUNT)).setPassword(key, signal),
  });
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
