import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import {
  McpServerToolsResponseSchema,
  PluginDetailSchema,
  PluginInstallPreviewSchema,
  parse,
} from '@atd/agent-contracts';
import { McpAuthority } from '../dist/mcp/authority.js';
import { redactMcpEndpoint } from '../dist/mcp/endpoint-redaction.js';
import { extractOAuthAccountLabel } from '../dist/mcp/oauth-identity.js';
import { oauthAccount } from '../dist/mcp/oauth-store.js';
import { serversFile } from '../dist/mcp/servers.js';
import { client, errorCode, exists } from './launch-helpers.ts';
import { approveAuthorization } from './mcp-http-kit.ts';
import { at, httpRecord, stdioRecord, waitFor } from './mcp-kit.ts';
import { oauthApi } from './mcp-oauth-kit.ts';
import { startOAuthMock, type OAuthMock } from './mcp-oauth-mock.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

const STDIO_SERVER = fileURLToPath(new URL('./mcp-stdio-server.mjs', import.meta.url));
const keyring = installMemoryKeyring();
const temporary: string[] = [];
let harness: Awaited<ReturnType<typeof startTestService>>;
let api: ReturnType<typeof client>;
let mock: OAuthMock;
let marker = '';
const oauth = oauthApi(
  () => harness,
  keyring,
  () => mock.url,
);

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  return `${header}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
}

async function spawnCount(): Promise<number> {
  const text = await readFile(marker, 'utf8').catch(() => '');
  return text.split('\n').filter((line) => /^\d+ /.test(line)).length;
}

async function passiveTools(serverId: string) {
  const res = await api.send(`/v1/mcp/servers/${encodeURIComponent(serverId)}/tools`, 'GET');
  assert.equal(res.status, 200, res.text);
  return parse(McpServerToolsResponseSchema, res.json);
}

async function installFixturePlugin(httpUrl: string) {
  const folder = await mkdtemp(path.join(tmpdir(), 'mcp-ux-plugin-'));
  temporary.push(folder);
  await mkdir(path.join(folder, '.claude-plugin'));
  await writeFile(
    path.join(folder, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'ux-kit', version: '1.0.0', description: 'MCP UX fixture' }),
  );
  await writeFile(
    path.join(folder, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        remote: { type: 'http', url: `${httpUrl}?token=plugsecret#frag` },
        local: {
          command: process.execPath,
          args: [STDIO_SERVER],
          env: { PLUGIN_SECRET: 'never-show-this' },
        },
      },
    }),
  );
  const prev = await api.send('/v1/plugins/preview', 'POST', {
    source: { kind: 'local', path: folder },
  });
  const { previewId } = parse(PluginInstallPreviewSchema, prev.json);
  const inst = parse(
    PluginDetailSchema,
    (await api.send('/v1/plugins/install', 'POST', { previewId })).json,
  );
  return api.send(`/v1/plugins/${encodeURIComponent(inst.plugin.id)}/enabled`, 'POST', {
    enabled: true,
  });
}

before(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-renderer-ux-'));
  temporary.push(dir);
  marker = path.join(dir, 'spawns');
  harness = await startTestService();
  api = client(harness);
  mock = await startOAuthMock();
  const servers = [
    httpRecord(
      'reauth-loopback',
      {},
      {
        url: `${mock.url}?secret_q=1`,
        auth: { type: 'oauth', scope: null, redirectUri: 'http://127.0.0.1:{port}/callback' },
      },
    ),
    httpRecord(
      'bearer-srv',
      {},
      { url: 'https://api.example.com/mcp?secret=hide', auth: { type: 'bearer', tokenEnv: '' } },
    ),
    stdioRecord(
      'stdio-passive',
      process.execPath,
      [STDIO_SERVER],
      { env: { SMOKE_MARKER: marker } },
      { excludeTools: ['fail'] },
    ),
  ];
  const file = serversFile(harness.config.paths.root);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ version: 1, servers }));
});

after(async () => {
  await harness.stop();
  await mock.close();
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

test('redactMcpEndpoint strips userinfo, query, and fragments and formats stdio safely', () => {
  assert.equal(
    redactMcpEndpoint({
      type: 'http',
      url: 'https://alice:hunter2@mcp.example.com:8443/v1/mcp?token=abc#frag',
    }),
    'https://mcp.example.com:8443/v1/mcp',
  );
  assert.equal(
    redactMcpEndpoint({
      type: 'http',
      url: 'https://user:pass@${TENANT}.example.com/mcp?api_key=xyz#section',
    }),
    'https://${TENANT}.example.com/mcp',
  );
  assert.equal(redactMcpEndpoint({ type: 'http', url: 'ftp://files.example.com/mcp' }), undefined);
  assert.equal(
    redactMcpEndpoint({ type: 'stdio', command: 'npx', args: ['-y', '@acme/mcp-server'] }),
    'npx -y @acme/mcp-server',
  );
});

test('extractOAuthAccountLabel reads non-secret metadata and id_token claims without leaking tokens', () => {
  const jwt = fakeJwt({ email: 'jwt@example.com', name: 'JWT User' });
  assert.equal(
    extractOAuthAccountLabel({ access_token: 'at-1', workspace_name: '  Acme\tCorp\n' }),
    'Acme Corp',
  );
  assert.equal(
    extractOAuthAccountLabel({
      access_token: 'at-1',
      owner: { user: { person: { email: 'owner@example.com' } } },
    }),
    'owner@example.com',
  );
  assert.equal(
    extractOAuthAccountLabel({ access_token: 'at-1', id_token: jwt }),
    'jwt@example.com',
  );
  assert.equal(
    extractOAuthAccountLabel({ access_token: 'at-1', id_token: fakeJwt({ org_name: 'Acme Org' }) }),
    'Acme Org',
  );
  assert.equal(
    extractOAuthAccountLabel({ access_token: 'at-1', email: 'at-1', id_token: 'not-a-jwt' }),
    undefined,
  );
  assert.equal(extractOAuthAccountLabel({ access_token: 'at-1', email: jwt }), undefined);
});

test('POST /v1/mcp/auth/start with force skips renewal, preserves tokens on cancel, and completes cleanly', async () => {
  const { post, row, stored, signIn } = oauth();
  await signIn('reauth-loopback');
  assert.equal((await post('/v1/mcp/connect', 'reauth-loopback')).status, 200);
  assert.equal((await row('reauth-loopback')).state, 'ready');

  // Non-forced auth/start renews silently when refresh token works.
  mock.expireAccessTokens();
  const silentBefore = { ...mock.counters };
  const silent = await post('/v1/mcp/auth/start', 'reauth-loopback');
  assert.deepEqual(silent.json, {
    serverId: 'reauth-loopback',
    authenticated: true,
    authorizationUrl: null,
    mode: 'oauth',
  });
  assert.equal(mock.counters.refreshGrants, silentBefore.refreshGrants + 1);

  // Forced auth/start skips renewal, sets auth_required, and keeps Keychain tokens intact.
  const storedBefore = stored('reauth-loopback');
  assert.ok(storedBefore);
  const forcedBefore = { ...mock.counters };
  const first = await post('/v1/mcp/auth/start', 'reauth-loopback', { force: true });
  const firstBody = first.json as { authenticated: boolean; authorizationUrl: string | null };
  assert.equal(firstBody.authenticated, false);
  assert.ok(firstBody.authorizationUrl?.startsWith(`${mock.base}/authorize?`));
  assert.equal(mock.counters.refreshGrants, forcedBefore.refreshGrants);
  assert.equal((await row('reauth-loopback')).state, 'auth_required');
  assert.equal(stored('reauth-loopback'), storedBefore);

  // Second forced start discards pending sign-in and issues a fresh URL without touching Keychain.
  const second = await post('/v1/mcp/auth/start', 'reauth-loopback', { force: true });
  const secondUrl = (second.json as { authorizationUrl: string | null }).authorizationUrl;
  assert.ok(secondUrl && secondUrl !== firstBody.authorizationUrl);
  assert.equal(stored('reauth-loopback'), storedBefore);

  // Cancelling mid-reauth preserves existing tokens so connect restores ready.
  assert.equal((await post('/v1/mcp/connect', 'reauth-loopback')).status, 200);
  assert.equal((await row('reauth-loopback')).state, 'ready');

  // Completing forced re-auth exchanges a new code and rotates stored tokens.
  const third = await post('/v1/mcp/auth/start', 'reauth-loopback', { force: true });
  await approveAuthorization((third.json as { authorizationUrl: string }).authorizationUrl, {
    visit: true,
  });
  await waitFor(async () => (await row('reauth-loopback')).state === 'disconnected');
  assert.equal(mock.counters.codeGrants, forcedBefore.codeGrants + 1);
  assert.notEqual(stored('reauth-loopback'), storedBefore);
  assert.equal((await post('/v1/mcp/connect', 'reauth-loopback')).status, 200);
});

test('GET /v1/mcp/status reports redacted endpoints and honest OAuth identity across sign-in and logout', async () => {
  const { post, row } = oauth();
  const account = oauthAccount(harness.config.serviceId, {
    serverId: 'reauth-loopback',
    principal: '',
  });
  const existing = JSON.parse(
    keyring.accounts(harness.config.serviceId).get(account) ?? 'null',
  ) as {
    v: 1;
    state: { tokens: Record<string, unknown> };
  };
  const idToken = fakeJwt({ email: 'ada@example.com' });
  existing.state.tokens['id_token'] = idToken;
  keyring.set(harness.config.serviceId, account, JSON.stringify(existing));
  await McpAuthority.closeFor(harness.config.paths.root);

  const statusRes = await api.send('/v1/mcp/status', 'GET');
  assert.equal(statusRes.status, 200, statusRes.text);
  assert.ok(!statusRes.text.includes('secret_q') && !statusRes.text.includes(idToken));
  assert.ok(!statusRes.text.includes(marker));

  const oauthRow = await row('reauth-loopback');
  assert.deepEqual(
    [oauthRow.transport, oauthRow.endpoint, oauthRow.oauthSignedIn, oauthRow.oauthAccountLabel],
    ['streamable-http', mock.url, true, 'ada@example.com'],
  );
  const bearerRow = await row('bearer-srv');
  assert.deepEqual(
    [bearerRow.transport, bearerRow.endpoint, bearerRow.oauthSignedIn, bearerRow.oauthAccountLabel],
    ['streamable-http', 'https://api.example.com/mcp', undefined, undefined],
  );
  const stdioRow = await row('stdio-passive');
  assert.deepEqual(
    [stdioRow.transport, stdioRow.endpoint, stdioRow.oauthSignedIn],
    ['stdio', `${process.execPath} ${STDIO_SERVER}`, undefined],
  );

  assert.equal((await post('/v1/mcp/logout', 'reauth-loopback')).status, 200);
  const afterLogout = await row('reauth-loopback');
  assert.deepEqual(
    [afterLogout.state, afterLogout.oauthSignedIn, afterLogout.oauthAccountLabel],
    ['disconnected', false, undefined],
  );
});

test('GET /v1/mcp/servers/:serverId/tools is passive across live, cached, restart, edit, and plugin servers', async () => {
  const unknown = await api.send('/v1/mcp/servers/no-such-server/tools', 'GET');
  assert.deepEqual([unknown.status, errorCode(unknown.json)], [404, 'not_found']);

  assert.deepEqual(await passiveTools('stdio-passive'), { serverId: 'stdio-passive', tools: [] });
  assert.equal(await exists(marker), false, 'passive read never spawns stdio');

  await api.approveNow('stdio-passive');
  assert.equal(
    (await api.send('/v1/mcp/connect', 'POST', { serverId: 'stdio-passive' })).status,
    200,
  );
  assert.equal(await spawnCount(), 1);
  const live = await passiveTools('stdio-passive');
  assert.ok(live.tools.some((t) => t.name === 'echo' && t.description === 'Echoes the text back.'));
  assert.ok(!live.tools.some((t) => t.name === 'fail'), 'excludeTools applied');

  assert.equal(
    (await api.send('/v1/mcp/disconnect', 'POST', { serverId: 'stdio-passive' })).status,
    200,
  );
  assert.deepEqual((await passiveTools('stdio-passive')).tools, live.tools);
  assert.equal(await spawnCount(), 1, 'no respawn after disconnect');

  await McpAuthority.closeFor(harness.config.paths.root);
  assert.deepEqual((await passiveTools('stdio-passive')).tools, live.tools);
  assert.equal(await spawnCount(), 1, 'no respawn after authority reload');

  assert.equal(
    (
      await api.send('/v1/mcp/servers/stdio-passive', 'PUT', {
        transport: 'stdio',
        command: process.execPath,
        args: [STDIO_SERVER, '--v2'],
        auth: { type: 'none' },
      })
    ).status,
    200,
  );
  assert.deepEqual((await passiveTools('stdio-passive')).tools, []);
  assert.equal(await spawnCount(), 1, 'no spawn after edit invalidation');

  const enabledRes = await installFixturePlugin(mock.url);
  assert.equal(enabledRes.status, 200, enabledRes.text);
  assert.ok(!enabledRes.text.includes('never-show-this'));
  const detail = parse(PluginDetailSchema, enabledRes.json);
  assert.ok(!JSON.stringify(detail.items).includes('plugsecret'));
  const remote = at(detail.items.filter((i) => i.kind === 'mcp' && i.localName === 'remote'));
  const local = at(detail.items.filter((i) => i.kind === 'mcp' && i.localName === 'local'));
  assert.equal(remote.mcp?.endpoint, mock.url);
  assert.equal(local.mcp?.endpoint, `${process.execPath} ${STDIO_SERVER}`);

  const pluginStatus = await api.send('/v1/mcp/status', 'GET');
  assert.ok(!pluginStatus.text.includes('plugsecret') && !pluginStatus.text.includes('never-show'));
  const pluginRow = at((await api.status()).servers.filter((s) => s.serverId === remote.name));
  assert.deepEqual(
    [pluginRow.transport, pluginRow.endpoint, pluginRow.oauthSignedIn],
    ['streamable-http', mock.url, false],
  );
  assert.deepEqual(await passiveTools(remote.name), { serverId: remote.name, tools: [] });

  await oauth().signIn(remote.name);
  assert.equal((await api.send('/v1/mcp/connect', 'POST', { serverId: remote.name })).status, 200);
  const rpcBefore = mock.counters.mcpRequests;
  const pluginLive = await passiveTools(remote.name);
  assert.deepEqual(
    pluginLive.tools.map((t) => t.name),
    ['echo'],
  );
  assert.equal(mock.counters.mcpRequests, rpcBefore, 'live passive read sends no RPC');
});
