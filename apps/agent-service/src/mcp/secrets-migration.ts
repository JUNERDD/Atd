import { KeyringBackend } from '../credentials/keyring.js';
import type { Logger } from '../logging.js';
import {
  KEYRING_REF,
  clientSecretAccount,
  readServerFile,
  secretAccount,
  writeStoredServers,
  type SecretKind,
  type StoredServer,
  type StoredValues,
} from './server-file.js';

/**
 * Moves MCP env, header and OAuth client secrets that `servers.json` still keeps in plain text (saved before the
 * keyring held them, including plugin duplicates) into the OS keyring. It runs at every service
 * start, before anything reads the servers, and does nothing once no plain value is left.
 *
 * Every value is written to the keyring before the file is rewritten with keyring refs, so an
 * interruption leaves plain values that the next start writes again (the same values, to the same
 * accounts) and converges. Without a usable keyring the values stay in plain text with a warning
 * and startup goes on, as provider credentials fall back when no keyring exists; a later save of a
 * new or changed value still needs the keyring (server-store.ts).
 */
export async function migrateMcpSecrets(
  dataDir: string,
  serviceId: string,
  log: Logger,
): Promise<void> {
  const { servers, cleanup } = await readServerFile(dataDir);
  const pending = servers.flatMap((server) => plainEntries(serviceId, server));
  if (!pending.length) return;
  const keyring = new KeyringBackend(serviceId, dataDir);
  try {
    for (const entry of pending) await keyring.set(entry.account, entry.value);
  } catch {
    log.warn('Legacy MCP secrets stay in plain text until the OS keyring is available.', {
      values: pending.length,
    });
    return;
  }
  await writeStoredServers(dataDir, servers.map(withKeyringRefs), cleanup);
  log.info('Moved legacy MCP secrets into the OS keyring.', {
    servers: new Set(pending.map((entry) => entry.serverId)).size,
    values: pending.length,
  });
}

function plainEntries(serviceId: string, server: StoredServer) {
  const serverId = server.serverId;
  const entries = (kind: SecretKind, values: StoredValues) =>
    Object.entries(values).flatMap(([name, value]) =>
      typeof value === 'string'
        ? [{ serverId, account: secretAccount(serviceId, server, kind, name), value }]
        : [],
    );
  return [
    ...entries('env', server.stdio?.env ?? {}),
    ...entries('header', server.http?.headers ?? {}),
    ...(server.http?.auth.type === 'oauth' && typeof server.http.auth.clientSecret === 'string'
      ? [
          {
            serverId,
            account: clientSecretAccount(serviceId, server),
            value: server.http.auth.clientSecret,
          },
        ]
      : []),
  ];
}

function withKeyringRefs(server: StoredServer): StoredServer {
  const refs = (values: StoredValues): StoredValues =>
    Object.fromEntries(Object.keys(values).map((name) => [name, KEYRING_REF]));
  return {
    ...server,
    stdio: server.stdio && { ...server.stdio, env: refs(server.stdio.env) },
    http: server.http && {
      ...server.http,
      headers: refs(server.http.headers),
      auth:
        server.http.auth.type === 'oauth' && typeof server.http.auth.clientSecret === 'string'
          ? { ...server.http.auth, clientSecret: KEYRING_REF }
          : server.http.auth,
    },
  };
}
