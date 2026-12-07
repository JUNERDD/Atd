import type { McpServerConfig } from '@atd/agent-contracts';
import { keyringMcpAccount, type KeyringBackend } from '../credentials/keyring.js';
import type { Logger } from '../logging.js';
import { credentialIdentity } from './servers.js';
import type { StoredCleanup } from './server-file.js';

export function serverAccounts(serviceId: string, records: readonly McpServerConfig[]) {
  return new Map(
    records.map((record) => [
      keyringMcpAccount(credentialIdentity(serviceId, record)),
      record.http?.auth.type,
    ]),
  );
}

/** Persist the cleanup intent in the same replacement as the records which retired these values. */
export function planCleanup(
  previous: ReturnType<typeof serverAccounts>,
  current: ReturnType<typeof serverAccounts>,
  held: Iterable<string>,
  named: ReadonlySet<string>,
  outstanding: StoredCleanup,
): StoredCleanup {
  const removed = new Set(outstanding.removed);
  const accounts = new Set([...outstanding.accounts, ...held]);
  for (const [base, auth] of previous) {
    if (!current.has(base)) removed.add(base);
    if (!current.has(base) || (auth === 'bearer' && current.get(base) !== 'bearer'))
      accounts.add(base);
  }
  return {
    ...(outstanding.approvals?.length ? { approvals: outstanding.approvals } : {}),
    removed: [...removed].filter((base) => !current.has(base)),
    accounts: [...accounts].filter(
      (account) => !named.has(account) && current.get(account) !== 'bearer',
    ),
  };
}

/** Only retire MCP entries belonging to this service. Never act on another credential namespace. */
export function validateCleanup(serviceId: string, cleanup: StoredCleanup): void {
  const prefix = 'mcp:mcp:' + serviceId + ':';
  function matches(account: string, whole: boolean): boolean {
    if (!account.startsWith(prefix)) return false;
    const match = /^(?:[a-zA-Z0-9_-]+:[0-9a-f]{8}|~plugin:[0-9a-f]{16})(?=$|:)/.exec(
      account.slice(prefix.length),
    );
    return !!match && (!whole || prefix.length + match[0].length === account.length);
  }
  if (
    !cleanup.removed.every((base) => matches(base, true)) ||
    !cleanup.accounts.every((account) => matches(account, false))
  ) {
    throw new Error('Saved MCP keyring cleanup entries have an invalid namespace.');
  }
}

export function pending(cleanup: StoredCleanup): boolean {
  return Boolean(cleanup.accounts.length || cleanup.removed.length || cleanup.approvals?.length);
}

/** Each operation is idempotent. Enumeration failures retain the exact removed server prefixes. */
export async function runCleanup(
  plan: StoredCleanup,
  keyring: KeyringBackend,
  log: Logger,
): Promise<StoredCleanup> {
  const accounts = new Set(plan.accounts);
  const left: StoredCleanup = { removed: [], accounts: [] };
  if (plan.removed.length) {
    try {
      for (const account of await keyring.listAccounts()) {
        if (plan.removed.some((base) => account.startsWith(base + ':'))) accounts.add(account);
      }
    } catch {
      left.removed = plan.removed;
    }
  }
  for (const account of accounts) {
    try {
      await keyring.delete(account);
    } catch {
      left.accounts.push(account);
    }
  }
  if (left.accounts.length || left.removed.length)
    log.warn(
      'MCP credential cleanup is pending. The service retries on the next catalog save or load.',
      {
        servers: left.removed.length,
        accounts: left.accounts.length,
      },
    );
  return left;
}
