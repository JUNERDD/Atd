import { parse, ProviderCredentialSchema, type ServiceConnection } from '@atd/agent-contracts';
import {
  keyringAccount,
  KeyringBackend,
  keyringServiceName,
  readKeyringItem,
} from '../credentials/keyring.js';
import { ConflictError } from '../errors.js';
import { assertUploadedCredential } from '../providers/auth-policy.js';
import type { ProviderImport } from './providers.js';

interface KeyChange {
  account: string;
  previous: string | undefined;
  next: string | undefined;
}

async function incomingKey(service: string, row: ServiceConnection): Promise<string | undefined> {
  if (!row.connected || !row.hasCredential) return undefined;
  // Keyless connections still use the empty credential created by the provider form.
  if (row.authType === 'none' || row.authType === 'ambient')
    return JSON.stringify({ type: 'api_key' });
  if (row.authType !== 'api_key') throw new TypeError('Cannot import account sign-in.');
  const raw = await readKeyringItem(service, keyringAccount(row.connectionId));
  if (!raw) throw new Error('A saved provider key is missing.');
  const credential = parse(ProviderCredentialSchema, JSON.parse(raw));
  assertUploadedCredential(row, credential);
  return JSON.stringify(credential);
}

async function changesFor(plan: ProviderImport, keyring: KeyringBackend): Promise<KeyChange[]> {
  const source = keyringServiceName(plan.sourceId);
  const changes: KeyChange[] = [];
  for (const row of plan.incoming.connections) {
    if (row.authType === 'oauth') continue;
    const next = await incomingKey(source, row);
    const local = plan.current?.connections.find((item) => item.connectionId === row.connectionId);
    if (!next && !local?.hasCredential && !local?.credentialCleanupPending) continue;
    const account = keyringAccount(row.connectionId);
    const previous = await keyring.get(account);
    if (previous !== next) changes.push({ account, previous, next });
  }
  return changes;
}

/** Keep both key values in memory only, outside the file plan, backup and response. */
export async function installProviderKeys(plan: ProviderImport, install: () => Promise<void>) {
  const keyring = new KeyringBackend(plan.targetId);
  const applied: KeyChange[] = [];
  const write = async (account: string, value: string | undefined) => {
    if (value === undefined) await keyring.delete(account);
    else await keyring.set(account, value);
  };
  let installingFiles = false;
  try {
    for (const change of await changesFor(plan, keyring)) {
      // A failed macOS replacement may already have removed the previous item.
      applied.push(change);
      await write(change.account, change.next);
    }
    installingFiles = true;
    await install();
  } catch (error) {
    const restored = await Promise.allSettled(
      applied.reverse().map(({ account, previous }) => write(account, previous)),
    );
    if (restored.some((item) => item.status === 'rejected'))
      throw new ConflictError(
        'Could not restore all development provider keys. Check the system keyring.',
        'auth_required',
      );
    if (installingFiles) throw error;
    // A JSON parser or native keyring error may contain part of a credential.
    throw new ConflictError(
      'Could not sync provider API keys. Check the saved keys and system keyring.',
      'auth_required',
    );
  }
}
