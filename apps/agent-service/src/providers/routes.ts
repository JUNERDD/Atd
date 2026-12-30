import { randomUUID } from 'node:crypto';
import { recordChatGPTConsent } from './chatgpt-usage.js';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  Identifier,
  parse,
  ProviderConnectRequestSchema,
  ProviderCreateRequestSchema,
  ProviderDisconnectRequestSchema,
  ProviderRemoveQuerySchema,
  type ServiceConnection,
} from '@atd/agent-contracts';
import type { TelemetryService } from '../telemetry/index.js';
import { ConnectionStore, serviceConfigurationId } from '../credentials/connections.js';
import { KeyringBackend, type KeyringStatus } from '../credentials/keyring.js';
import { ServiceCredentialStore } from '../credentials/service-store.js';
import { ConflictError } from '../errors.js';
import { getServiceCatalog } from './catalog.js';
import { modelCheck, storeConnectionCredential, type CredentialCheck } from './credential.js';
import { registerAliasRoutes } from './alias-routes.js';
import { registerConnectionRoutes } from './connection-routes.js';
import {
  assertProviderModels,
  mustConnection,
  presentConnection,
  presentStored,
} from './connection-view.js';
import { ProviderLogins } from './login.js';
import type { ProviderStores } from './runtime.js';
import { RENDERER_ROUTE } from '../relay-routes.js';
import { assertProviderAuth, assertUploadedCredential } from './auth-policy.js';
import { cleanupRetiredCredentials } from './retire-credentials.js';
import { discardCreatedConnection } from './credential-transactions.js';
import { invalidateOffRoute } from '../invalidate.js';
import {
  clearCredentialIssue,
  currentCredentialIssues,
  expectsStoredCredential,
  onCredentialIssuesChanged,
  recordCredentialIssue,
} from './credential-issues.js';
import { isSecureUsageUrl } from './usage-adapters.js';
import { providerUsageReports } from './usage-reports.js';

export interface ProviderRouteContext {
  telemetry?: TelemetryService | undefined;
  serviceId: string;
  dataDir: string;
}

/** Matches `ServiceConnectionsFileSchema`'s `connections` maxItems. */
const CONNECTION_LIMIT = 100;

/**
 * Live provider routes (T6b) over the T2 connection store, keyring backend
 * and credential store: list/get/status/create/connect/disconnect/remove here, edits,
 * preferences, thinking levels, refresh, verification and sign-in in
 * connection-routes. Status, create and connect run the local model check
 * (credential resolution only, never network).
 */
export function registerProviderRoutes(app: FastifyInstance, ctx: ProviderRouteContext): void {
  const stopWatching = ConnectionStore.onChanged(ctx.dataDir, () =>
    invalidateOffRoute(app, { type: 'invalidate', scope: 'providers' }),
  );
  const stopIssueWatching = onCredentialIssuesChanged(ctx.dataDir, () =>
    invalidateOffRoute(app, { type: 'invalidate', scope: 'providers' }),
  );
  app.addHook('onClose', async () => {
    stopWatching();
    stopIssueWatching();
  });
  const stores = async (): Promise<ProviderStores> => {
    const opened = {
      dataDir: ctx.dataDir,
      connections: await ConnectionStore.load(ctx.dataDir),
      keyring: new KeyringBackend(ctx.serviceId),
    };
    await cleanupRetiredCredentials(opened);
    return opened;
  };
  const logins = new ProviderLogins();

  app.get('/v1/providers', RENDERER_ROUTE, async () => {
    const { connections } = await stores();
    const credentialIssues = currentCredentialIssues(ctx.dataDir, connections.data.connections);
    return {
      defaultConnectionId: connections.data.defaultConnectionId,
      connections: await Promise.all(connections.data.connections.map(presentConnection)),
      defaultAliasId: connections.data.defaultAliasId ?? null,
      aliases: connections.data.aliases ?? [],
      ...(credentialIssues ? { credentialIssues } : {}),
      usageReports: providerUsageReports(connections.data.connections),
    };
  });

  // Static catalog before the :connectionId param so "catalog" never captures as an id.
  app.get('/v1/providers/catalog', RENDERER_ROUTE, async () => {
    return { catalog: await getServiceCatalog() };
  });

  /**
   * Create and connect in one step. The record and its credential land
   * together: a failure removes the credential and record, retaining an unusable
   * cleanup record only while the keyring cannot delete it. Without a credential
   * the connection is saved disconnected; account-login connections receive theirs
   * from sign-in.
   */
  app.post('/v1/providers', RENDERER_ROUTE, async (request) => {
    const body = parse(ProviderCreateRequestSchema, request.body);
    assertProviderAuth(body);
    assertProviderModels(body);
    if (body.credential) assertUploadedCredential(body, body.credential);
    const { connections, keyring } = await stores();
    const connection: ServiceConnection = {
      connectionId: randomUUID(),
      provider: body.provider,
      ...(body.presetId ? { presetId: body.presetId } : {}),
      name: body.name,
      baseUrl: body.baseUrl,
      authType: body.authType,
      ...(body.provider === 'openai' && body.authType === 'oauth'
        ? { oauthProtocol: 'siwc' as const }
        : {}),
      defaultModel: body.defaultModel,
      revision: 1,
      connected: false,
      hasCredential: false,
      configurationId: serviceConfigurationId({
        provider: body.provider,
        baseUrl: body.baseUrl,
        authType: body.authType,
        options: body.options,
        customModels: body.customModels,
      }),
      verifiedModel: '',
      migratedAt: null,
      ...(body.allowInsecureUsage && body.baseUrl && !isSecureUsageUrl(body.baseUrl)
        ? { allowInsecureUsage: true }
        : {}),
      options: body.options,
      customModels: body.customModels,
      ...(body.defaultThinkingLevel ? { defaultThinkingLevel: body.defaultThinkingLevel } : {}),
    };
    recordChatGPTConsent(connection, body.chatgptConsent);
    await connections.change((data) => {
      if (data.connections.length >= CONNECTION_LIMIT)
        throw new TypeError('The connection limit is reached. Remove one before adding another.');
      data.connections.push(connection);
      // The first connected connection becomes the default so a run can
      // resolve a model without a separate preference write.
      if (body.credential) data.defaultConnectionId ??= connection.connectionId;
    });
    if (body.credential === null)
      return {
        connection: await presentStored(connections, connection.connectionId),
        readable: false,
        modelCheck: 'unchecked' as const,
      };
    let ownedRevision = connection.revision;
    try {
      const outcome = await storeConnectionCredential(
        connections,
        keyring,
        {
          connectionId: connection.connectionId,
          providerId: connection.provider,
          configurationId: connection.configurationId,
          credential: body.credential,
        },
        {
          expectedRevision: connection.revision,
          onCommitted: (revision) => {
            ownedRevision = revision;
          },
        },
      );
      return {
        connection: await presentStored(connections, connection.connectionId),
        readable: outcome.readable,
        modelCheck: outcome.modelCheck,
      };
    } catch (error) {
      await discardCreatedConnection(connections, keyring, connection.connectionId, ownedRevision);
      throw mapUploadError(error);
    }
  });

  registerAliasRoutes(app, stores);

  app.get<{ Params: { connectionId: string } }>(
    '/v1/providers/:connectionId',
    RENDERER_ROUTE,
    async (request) => {
      const { connections } = await stores();
      return {
        connection: await presentStored(
          connections,
          parse(Identifier, request.params.connectionId),
        ),
      };
    },
  );

  app.get<{ Params: { connectionId: string } }>(
    '/v1/providers/:connectionId/status',
    RENDERER_ROUTE,
    async (request) => {
      const { connections, keyring } = await stores();
      const connection = mustConnection(
        connections,
        parse(Identifier, request.params.connectionId),
      );
      const check = await modelCheck(connections, keyring, connection.connectionId);
      const probe: KeyringStatus = check.readable
        ? {
            available: true,
            backend:
              process.platform === 'darwin'
                ? 'keychain'
                : process.platform === 'win32'
                  ? 'credential-manager'
                  : 'secret-service',
            detail: 'Credential read succeeded.',
          }
        : await keyring.status();
      if (check.issue && expectsStoredCredential(connection)) {
        recordCredentialIssue(ctx.dataDir, connection.connectionId, check.issue);
      } else if (check.readable || !expectsStoredCredential(connection)) {
        clearCredentialIssue(ctx.dataDir, connection.connectionId);
      }
      return {
        connection: await presentConnection(connection),
        keyring: {
          available: probe.available,
          backend: probe.backend,
          detail: probe.detail.slice(0, 2000),
        },
        readable: check.readable,
        ...(check.issue && expectsStoredCredential(connection)
          ? { credentialIssue: check.issue }
          : {}),
        modelCheck: check.modelCheck,
        detail: check.detail.slice(0, 2000),
      };
    },
  );

  app.post<{ Params: { connectionId: string } }>(
    '/v1/providers/:connectionId/connect',
    RENDERER_ROUTE,
    async (request) => {
      const pathId = parse(Identifier, request.params.connectionId);
      const body = parse(ProviderConnectRequestSchema, request.body);
      if (body.connectionId !== pathId)
        throw new TypeError('Invalid data: path id and body connectionId differ.');
      const { connections, keyring } = await stores();
      mustConnection(connections, pathId);
      let outcome: CredentialCheck;
      try {
        outcome = await storeConnectionCredential(connections, keyring, body);
      } catch (error) {
        throw mapUploadError(error);
      }
      if (outcome.readable) clearCredentialIssue(ctx.dataDir, pathId);
      return {
        connection: await presentStored(connections, pathId),
        readable: outcome.readable,
        modelCheck: outcome.modelCheck,
      };
    },
  );

  app.post<{ Params: { connectionId: string } }>(
    '/v1/providers/:connectionId/disconnect',
    RENDERER_ROUTE,
    async (request) => {
      const pathId = parse(Identifier, request.params.connectionId);
      const body = parse(ProviderDisconnectRequestSchema, request.body);
      const { connections, keyring } = await stores();
      const live = mustConnection(connections, pathId);
      if (live.revision !== body.expectedRevision)
        throw new ConflictError('This connection changed. Reload before disconnecting.');
      await logins.cancelConnection(pathId);
      await new ServiceCredentialStore(
        keyring,
        connections,
        live.connectionId,
        live.provider,
        live.configurationId,
      ).disconnect(live.provider, { expectedRevision: body.expectedRevision });
      clearCredentialIssue(ctx.dataDir, pathId);
      return { connection: await presentStored(connections, pathId) };
    },
  );

  /**
   * Removes a connection for good: its secret, its record and its model files. The secret goes
   * first, like a disconnect, so a keyring failure leaves the connection as it was. Tasks,
   * commands and automations that named it keep the reference and report it as removed.
   */
  app.delete<{ Params: { connectionId: string } }>(
    '/v1/providers/:connectionId',
    RENDERER_ROUTE,
    async (request) => {
      const pathId = parse(Identifier, request.params.connectionId);
      // Query values arrive as strings; coerce before the integer check.
      const raw = (request.query as { expectedRevision?: unknown }).expectedRevision;
      const { expectedRevision } = parse(ProviderRemoveQuerySchema, {
        expectedRevision: typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw,
      });
      const { connections, keyring } = await stores();
      const live = mustConnection(connections, pathId);
      if (live.revision !== expectedRevision)
        throw new ConflictError('This connection changed. Reload before removing it.');
      await logins.cancelConnection(pathId);
      const warning = await new ServiceCredentialStore(
        keyring,
        connections,
        pathId,
        live.provider,
        live.configurationId,
      ).remove(live.provider, expectedRevision);
      clearCredentialIssue(ctx.dataDir, pathId);
      await rm(path.join(ctx.dataDir, 'providers', pathId), { recursive: true, force: true });
      return {
        removed: true as const,
        connectionId: pathId,
        defaultConnectionId: connections.data.defaultConnectionId,
        ...(warning ? { warning } : {}),
      };
    },
  );

  registerConnectionRoutes(app, stores, logins, ctx.telemetry);
}

/** Stale-credential bindings are client state drift (409), not server faults. */
function mapUploadError(error: unknown): Error {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('wrong provider') || message.includes('configuration changed'))
    return new ConflictError(message);
  return error instanceof Error ? error : new Error('The credential could not be stored.');
}
