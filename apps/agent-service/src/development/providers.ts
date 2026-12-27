import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ServiceConnection, ServiceConnectionsFile } from '@atd/agent-contracts';
import { newServiceFile } from '../config.js';
import {
  connectionsFile,
  ConnectionStore,
  readConnections,
  validateConnections,
} from '../credentials/connections.js';
import { withCredentialLock } from '../credentials/service-store.js';
import { ConflictError } from '../errors.js';
import { aliasNamed } from '../providers/alias-routes.js';
import { clearCredentialIssue } from '../providers/credential-issues.js';
import { defaultDataDir, readServiceId, servicePaths } from '../storage.js';
import { assertCopyable, exists } from './paths.js';
import type { SyncCopy, SyncProfile } from './plan.js';
import { installProviderKeys } from './provider-keys.js';

export interface ProviderImport {
  sourceDir: string;
  sourceId: string;
  targetId: string;
  incoming: ServiceConnectionsFile;
  current: ServiceConnectionsFile | null;
}

/** Read only the metadata file. Runtime caches and account registrations stay in each profile. */
async function snapshot(root: string): Promise<ServiceConnectionsFile | null> {
  const file = connectionsFile(root);
  const parent = path.dirname(file);
  if ((await exists(parent)) && !(await lstat(parent)).isDirectory())
    throw new TypeError('Development sync requires a local provider directory.');
  if (!(await exists(file))) return null;
  if (!(await lstat(file)).isFile())
    throw new TypeError('Development sync requires a regular provider connections file.');
  const data = await readConnections(file);
  if (new Set(data.connections.map((row) => row.connectionId)).size !== data.connections.length)
    throw new TypeError('Duplicate provider connection IDs.');
  return data;
}

function importConnection(source: ServiceConnection, local?: ServiceConnection): ServiceConnection {
  if (local && (local.provider !== source.provider || local.authType !== source.authType))
    throw new TypeError('A development connection has a different provider or sign-in method.');
  const row = { ...source, revision: Math.max(source.revision, local?.revision ?? 0) + 1 };
  delete row.preferenceWrite;
  delete row.credentialCleanupPending;
  row.verifiedModel = '';
  if (row.authType !== 'oauth') {
    row.hasCredential = source.connected && source.hasCredential;
    if (row.authType === 'api_key') row.connected = row.hasCredential;
    return row;
  }

  // A refresh or disconnect in dev must never rotate or revoke the installed app's session.
  // Keep only the development account's authorization, consent and account-specific catalog.
  if (local && local.baseUrl !== row.baseUrl)
    throw new TypeError('A development login belongs to a different endpoint.');
  row.connected = local?.connected ?? false;
  row.hasCredential = local?.hasCredential ?? false;
  for (const field of [
    'accountLabel',
    'authNotice',
    'chatgptPlanEnabled',
    'chatgptUsagePaused',
    'chatgptUsagePauseReason',
    'chatgptConsent',
    'credentialCleanupPending',
    'catalog',
    'catalogError',
  ] as const) {
    delete row[field];
    if (local && field in local) Object.assign(row, { [field]: local[field] });
  }
  return row;
}

function mergeProviders(incoming: ServiceConnectionsFile, current: ServiceConnectionsFile | null) {
  const local = new Map(current?.connections.map((row) => [row.connectionId, row]));
  const connections = incoming.connections.map((row) => {
    const next = importConnection(row, local.get(row.connectionId));
    local.delete(row.connectionId);
    return next;
  });
  const aliases = [...(incoming.aliases ?? [])];
  for (const alias of current?.aliases ?? []) {
    if (!aliases.some((item) => item.id === alias.id) && !aliasNamed(aliases, alias.name))
      aliases.push(alias);
  }
  connections.push(...local.values());
  // A default alias takes priority over a default connection. Do not let an old local alias
  // mask an imported default, or let a signed-out account displace a usable local connection.
  const usable = (id: string | null | undefined) =>
    connections.find((row) => row.connectionId === id && row.connected);
  const preferred = usable(incoming.defaultConnectionId);
  const fallback = usable(current?.defaultConnectionId);
  const defaultAliasId = incoming.defaultAliasId ?? (preferred ? null : current?.defaultAliasId);
  return validateConnections({
    version: 1,
    connections,
    defaultConnectionId: preferred?.connectionId ?? fallback?.connectionId ?? null,
    aliases,
    defaultAliasId: aliases.find((alias) => alias.id === defaultAliasId)?.id ?? null,
  });
}

export async function planProviders(
  sourceDir: string,
  sourceId: string,
  target: SyncProfile & { serviceId?: string },
  copies: SyncCopy[],
): Promise<ProviderImport | null> {
  const incoming = await snapshot(sourceDir);
  if (!incoming || (!incoming.connections.length && !incoming.aliases?.length)) return null;
  const current = await snapshot(target.dataDir);
  const paths = servicePaths(target.dataDir);
  let targetId = target.serviceId;
  if (!targetId) {
    if (await exists(paths.serviceFile)) {
      await assertCopyable(paths.serviceFile);
      targetId = await readServiceId(paths);
    } else {
      const identity = newServiceFile();
      targetId = identity.serviceId;
      copies.push({
        label: 'service.json',
        target: paths.serviceFile,
        content: { kind: 'json', value: identity },
      });
    }
  }
  // Separate directories can still share a keyring when a profile was cloned on disk.
  const installed = servicePaths(defaultDataDir());
  if (
    targetId === sourceId ||
    (sourceDir !== installed.root &&
      (await exists(installed.serviceFile)) &&
      targetId === (await readServiceId(installed)))
  )
    throw new TypeError('Development sync requires a separate development keyring.');
  copies.push({
    label: 'providers/connections.json',
    target: connectionsFile(target.dataDir),
    content: { kind: 'json', value: mergeProviders(incoming, current) },
  });
  return { sourceDir, sourceId, targetId, incoming, current };
}

/** Take credential locks before the file queue, in the same order as login and refresh. */
export async function commitProviders(
  plan: ProviderImport,
  targetDir: string,
  install: () => void,
) {
  const ids = plan.incoming.connections.map((row) => row.connectionId).sort();
  const commit = () =>
    ConnectionStore.commit(targetDir, async () => {
      if (!isDeepStrictEqual(await snapshot(targetDir), plan.current))
        throw new ConflictError('Development providers changed during sync. Try again.');
      await installProviderKeys(plan, async () => {
        if (!isDeepStrictEqual(await snapshot(plan.sourceDir), plan.incoming))
          throw new ConflictError('Installed providers changed during sync. Try again.');
        install();
      });
    });
  const locked = ids.reduceRight<() => Promise<void>>(
    (next, id) => () => withCredentialLock(id, next),
    commit,
  );
  await locked();
  for (const row of plan.incoming.connections)
    if (row.authType !== 'oauth') clearCredentialIssue(targetDir, row.connectionId);
}
