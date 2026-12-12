import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { McpServerConfig } from '@atd/agent-contracts';
import { authorizeMcp, McpOAuthProvider, type McpOAuthState } from '@earendil-works/pi-mcp/oauth';
import { KeyringBackend } from '../dist/credentials/keyring.js';
import { createLogger } from '../dist/logging.js';
import { McpConnectionStates } from '../dist/mcp/lifecycle.js';
import { exchangeSignIn, type PendingSignIn } from '../dist/mcp/oauth-exchange.js';
import { openStagedSignIn, OAuthProviders } from '../dist/mcp/oauth-provider.js';
import { KeychainOAuthStore, oauthAccount, oauthServerUrl } from '../dist/mcp/oauth-store.js';
import { reuseKey, serversFile } from '../dist/mcp/servers.js';
import { CredentialTransactions, LateWritebackProhibited } from '../dist/mcp/transactions.js';
import { errorCode } from './launch-helpers.ts';
import { approveAuthorization } from './mcp-http-kit.ts';
import { httpRecord, waitFor } from './mcp-kit.ts';
import { oauthApi } from './mcp-oauth-kit.ts';
import { startOAuthMock, type OAuthMock } from './mcp-oauth-mock.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

const keyring = installMemoryKeyring();
let harness: Awaited<ReturnType<typeof startTestService>>;
let mock: OAuthMock;
const oauth = oauthApi(
  () => harness,
  keyring,
  () => mock.url,
);

before(async () => {
  harness = await startTestService();
  assert.equal(
    (
      await harness.call('/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify({ language: 'en' }),
      })
    ).status,
    200,
  );
  mock = await startOAuthMock();
  const servers = [
    httpRecord(
      'reauth-cancel',
      {},
      {
        url: mock.url,
        auth: { type: 'oauth', scope: null, redirectUri: 'http://127.0.0.1:{port}/callback' },
      },
    ),
    httpRecord(
      'reauth-disable',
      {},
      {
        url: mock.url,
        auth: { type: 'oauth', scope: null, redirectUri: 'http://127.0.0.1:{port}/callback' },
      },
    ),
  ];
  const file = serversFile(harness.config.paths.root);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ version: 1, servers }));
});

after(async () => {
  await harness.stop();
  await mock.close();
});

test('cancelling forced re-auth via connect closes stale callback server while preserving done sign-ins', async () => {
  const { post, row, stored, signIn, api } = oauth();
  await signIn('reauth-cancel');
  assert.equal((await post('/v1/mcp/connect', 'reauth-cancel')).status, 200);
  assert.equal((await row('reauth-cancel')).state, 'ready');
  const storedBefore = stored('reauth-cancel');
  assert.ok(storedBefore);

  // Forced re-auth starts a waiting loopback callback server, then cancel reconnects.
  const forced = await post('/v1/mcp/auth/start', 'reauth-cancel', { force: true });
  const authUrl = (forced.json as { authorizationUrl: string }).authorizationUrl;
  const parsedAuth = new URL(authUrl);
  const redirectUri = parsedAuth.searchParams.get('redirect_uri') ?? '';
  const state = parsedAuth.searchParams.get('state') ?? '';
  assert.ok(redirectUri && state);

  assert.equal((await post('/v1/mcp/connect', 'reauth-cancel')).status, 200);
  assert.equal((await row('reauth-cancel')).state, 'ready');

  // Stale browser denial and approval both fail because the callback listener closed.
  const grantsBefore = mock.counters.codeGrants;
  await assert.rejects(
    fetch(`${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}`),
  );
  const { location } = await approveAuthorization(authUrl);
  await assert.rejects(fetch(location));
  assert.equal(mock.counters.codeGrants, grantsBefore);
  assert.equal(stored('reauth-cancel'), storedBefore);
  assert.equal((await row('reauth-cancel')).state, 'ready');
  const lateComplete = await post('/v1/mcp/auth/complete', 'reauth-cancel', { input: location });
  assert.deepEqual([lateComplete.status, errorCode(lateComplete.json)], [409, 'conflict']);

  // Completed ('done') sign-ins are NOT discarded by connect so late pastes still succeed.
  const doneStart = await post('/v1/mcp/auth/start', 'reauth-cancel', { force: true });
  const doneUrl = (doneStart.json as { authorizationUrl: string }).authorizationUrl;
  const visited = await approveAuthorization(doneUrl, { visit: true });
  await waitFor(async () => (await row('reauth-cancel')).state === 'disconnected');
  assert.equal((await post('/v1/mcp/connect', 'reauth-cancel')).status, 200);
  const repaste = await post('/v1/mcp/auth/complete', 'reauth-cancel', { input: visited.location });
  assert.deepEqual(
    [repaste.status, repaste.json],
    [200, { serverId: 'reauth-cancel', authenticated: true }],
  );

  // Disabling a server while a sign-in is waiting also closes its loopback callback server.
  const waitStart = await post('/v1/mcp/auth/start', 'reauth-cancel', { force: true });
  const waitAuth = new URL((waitStart.json as { authorizationUrl: string }).authorizationUrl);
  const waitRedirect = waitAuth.searchParams.get('redirect_uri') ?? '';
  const waitState = waitAuth.searchParams.get('state') ?? '';
  assert.equal(
    (await api.send('/v1/mcp/servers/reauth-cancel/enabled', 'POST', { enabled: false })).status,
    200,
  );
  await assert.rejects(
    fetch(`${waitRedirect}?error=access_denied&state=${encodeURIComponent(waitState)}`),
  );
  assert.equal((await row('reauth-cancel')).state, 'disabled');
});

test('mid-reauth disable preserves pre-existing Keychain tokens and keeps state disabled', async () => {
  const { post, row, stored, signIn, api } = oauth();
  await signIn('reauth-disable');
  assert.equal((await post('/v1/mcp/connect', 'reauth-disable')).status, 200);
  const stateA = stored('reauth-disable');
  assert.ok(stateA);

  // Part A: end-to-end disable while forced re-auth token exchange is in flight.
  const forced = await post('/v1/mcp/auth/start', 'reauth-disable', { force: true });
  const authUrl = (forced.json as { authorizationUrl: string }).authorizationUrl;
  const release = mock.holdGrants();
  const reqBefore = mock.counters.tokenRequests;
  const visiting = approveAuthorization(authUrl, { visit: true });
  await waitFor(() => mock.counters.tokenRequests > reqBefore);

  const disabled = await api.send('/v1/mcp/servers/reauth-disable/enabled', 'POST', {
    enabled: false,
  });
  assert.equal(disabled.status, 200, disabled.text);
  release();
  const visited = await visiting;
  assert.equal(visited.callback?.status, 200);
  assert.match(visited.callback?.text ?? '', /<h1>Sign-in cancelled<\/h1>/);
  assert.equal(stored('reauth-disable'), stateA, 'pre-existing Keychain stateA preserved');
  assert.equal((await row('reauth-disable')).state, 'disabled');

  assert.equal(
    (await api.send('/v1/mcp/servers/reauth-disable/enabled', 'POST', { enabled: true })).status,
    200,
  );
  assert.equal((await post('/v1/mcp/connect', 'reauth-disable')).status, 200);
  assert.equal((await row('reauth-disable')).state, 'ready');

  // Part B: direct LateWritebackProhibited after staged authorizeMcp leaves Keychain stateA intact.
  const serverId = 'staged-late-rollback';
  const serverUrl = oauthServerUrl(mock.url);
  let record: McpServerConfig = httpRecord(
    serverId,
    {},
    {
      url: mock.url,
      auth: { type: 'oauth', scope: null, redirectUri: 'http://127.0.0.1:{port}/callback' },
    },
  );
  const log = createLogger('error');
  const backend = new KeyringBackend(harness.config.serviceId);
  const store = new KeychainOAuthStore(
    backend,
    oauthAccount(harness.config.serviceId, record),
    log,
  );
  const seeded: McpOAuthState = {
    serverUrl,
    clientInformation: {
      client_id: 'cid-existing',
      redirect_uris: ['http://127.0.0.1:9/callback'],
    },
    tokens: {
      access_token: 'existing-access-token',
      token_type: 'Bearer',
      refresh_token: 'existing-refresh',
    },
  };
  await store.save(seeded);

  const staged = await openStagedSignIn(record, serverUrl, store, () => '');
  let redirect: URL | undefined;
  const provider = new McpOAuthProvider({
    serverUrl,
    redirectUrl: staged.redirectUrl,
    clientMetadata: { client_name: 'Test' },
    store: staged.providerStore,
    onRedirect: (url) => {
      redirect = url;
    },
  });
  try {
    await authorizeMcp(provider, { serverUrl, skipRefresh: true });
    assert.ok(redirect);
    assert.deepEqual(await store.load(), seeded, 'authorizeMcp never touches real Keychain');

    const { location } = await approveAuthorization(redirect.toString());
    const code = new URL(location).searchParams.get('code') ?? '';
    const txns = new CredentialTransactions();
    const states = new McpConnectionStates(log, `${harness.config.paths.root}:staged-test`);
    const providers = new OAuthProviders({
      serviceId: harness.config.serviceId,
      keyring: backend,
      log,
      headersFor: async () => ({}),
    });
    const identity = reuseKey(record);
    const generation = txns.generation(identity);
    // Simulate disable + revoke landing before commitChecked runs.
    record = { ...record, disabled: true };
    txns.revoke(identity);
    states.set(serverId, 'disabled', '');

    const pending: PendingSignIn = {
      serverId,
      record,
      identity,
      generation,
      serverUrl,
      state: await provider.state(),
      provider,
      providerStore: staged.providerStore,
      store,
      commitStaged: staged.commit,
      callback: staged.server,
      manual: false,
      authorizationUrl: redirect.toString(),
      timer: setTimeout(() => undefined, 60_000).unref(),
      phase: 'finishing',
    };
    await assert.rejects(
      exchangeSignIn(
        {
          servers: { record: () => record },
          launch: { assertLaunch: async () => undefined },
          states,
          txns,
          connections: {
            disconnect: async () => undefined,
            reconnect: async () => undefined,
            launchSpec: async () => ({
              serverId,
              transport: 'streamable-http',
              url: mock.url,
              headers: {},
            }),
          },
          providers,
          audit: () => undefined,
          log,
        },
        pending,
        { code },
      ),
      LateWritebackProhibited,
    );
    clearTimeout(pending.timer);
    assert.deepEqual(
      await store.load(),
      seeded,
      'Keychain stateA survives LateWritebackProhibited',
    );
    assert.equal(states.get(serverId), 'disabled', 'disabled server stays disabled on rollback');
  } finally {
    await staged.server?.close().catch(() => undefined);
  }
});
