import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  parse,
  PluginDetailSchema,
  PluginDuplicateResponseSchema,
  PluginInstallPreviewSchema,
  PluginListResponseSchema,
} from '@atd/agent-contracts';
import { McpAuthority } from '../dist/mcp/authority.js';
import { launchKind } from '../dist/mcp/launch-fingerprint.js';
import { resolveHttpUrl, resolveLaunch } from '../dist/mcp/launch-resolve.js';
import { toLaunchSpec } from '../dist/mcp/servers.js';
import { currentPluginComponents } from '../dist/plugins/components.js';
import { client } from './launch-helpers.ts';
import { FakeMcpServer, waitFor } from './mcp-fake-server.ts';
import { standardTools } from './mcp-fake-tools.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

installMemoryKeyring();

const temporary: string[] = [];
let harness: Awaited<ReturnType<typeof startTestService>>;
let api: ReturnType<typeof client>;

before(async () => {
  harness = await startTestService();
  api = client(harness);
});

after(async () => {
  await harness.stop();
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

async function createLocalPlugin(slug: string, files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `plg-bridge-${slug}-`));
  temporary.push(dir);
  for (const [rel, json] of Object.entries(files)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof json === 'string' ? json : JSON.stringify(json), 'utf8');
  }
  const prevRes = await api.send('/v1/plugins/preview', 'POST', {
    source: { kind: 'local', path: dir },
  });
  assert.equal(prevRes.status, 200, prevRes.text);
  const { previewId } = parse(PluginInstallPreviewSchema, prevRes.json);
  const instRes = await api.send('/v1/plugins/install', 'POST', { previewId });
  assert.equal(instRes.status, 200, instRes.text);
  const enRes = await api.send(`/v1/plugins/${encodeURIComponent(slug)}/enabled`, 'POST', {
    enabled: true,
  });
  assert.equal(enRes.status, 200, enRes.text);
  return slug;
}

test('Keychain ${settings.KEY} maps into MCP, protects literal !/${VAR}, enforces CRLF, and redacts Personal duplicates including BYOA clientSecretSetting', async () => {
  const id = await createLocalPlugin('byoa-suite', {
    'plugin.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'byoa-suite',
      version: '1.0.0',
      description: 'Keychain settings + BYOA + SSRF fixture',
      extensions: {
        'best.atd': {
          engines: { atd: '^1.1.0' },
          mcpPolicies: {
            api: { allowedHostSuffixes: ['.cloud.example.com'] },
          },
          mcpAuth: {
            oauthSrv: {
              clientId: '${settings.clientId}',
              clientSecretSetting: 'clientSecret',
              callbackPort: 3118,
            },
          },
          contributes: {
            settings: { schema: 'settings.schema.json' },
          },
        },
      },
    },
    'settings.schema.json': {
      type: 'object',
      required: ['workspaceHost', 'apiKey', 'clientId', 'clientSecret'],
      properties: {
        workspaceHost: {
          type: 'string',
          title: 'Workspace Host',
          examples: ['acme.cloud.example.com'],
          helpUrl: 'https://docs.example.com/host',
        },
        apiKey: {
          type: 'string',
          title: 'API Key',
          writeOnly: true,
          helpUrl: 'https://console.example.com/keys',
        },
        clientId: { type: 'string', title: 'Client ID' },
        clientSecret: { type: 'string', title: 'Client Secret', writeOnly: true },
      },
    },
    'mcp.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        api: {
          type: 'streamable-http',
          url: 'https://${settings.workspaceHost}/mcp',
          headers: { 'X-Api-Key': '${settings.apiKey}' },
        },
        oauthSrv: {
          type: 'streamable-http',
          url: 'https://oauth.example.com/mcp',
          headers: { 'X-Trace': '!!keep-${ENV_LEAK}' },
        },
      },
    },
  });

  // Before filling required settings: PluginSummary.needsConfig is true and mapMcp omits records.
  const listBefore = parse(PluginListResponseSchema, (await api.send('/v1/plugins', 'GET')).json);
  assert.equal(listBefore.plugins.find((p) => p.id === id)?.needsConfig, true);
  const mappedBefore = await currentPluginComponents(harness.config.paths.root, ['mcp']);
  assert.equal(
    mappedBefore.components.mcp.filter((m) => m.item.pluginId === id).length,
    0,
    'unconfigured MCP servers never emit empty/unexpanded records',
  );

  // Fill settings with values containing leading `!` and `${ENV_LEAK}` to prove literal safety.
  const saveRes = await api.send(`/v1/plugins/${encodeURIComponent(id)}/settings`, 'PUT', {
    values: {
      workspaceHost: 'acme.cloud.example.com',
      apiKey: '!secret-${ENV_LEAK}-key',
      clientId: 'cid-123',
      clientSecret: 'csec-xyz',
    },
  });
  assert.equal(saveRes.status, 200, saveRes.text);
  assert.equal(parse(PluginDetailSchema, saveRes.json).plugin.needsConfig, false);

  const mappedAfter = await currentPluginComponents(harness.config.paths.root, ['mcp']);
  const apiRecord = mappedAfter.components.mcp.find((m) => m.value.serverId === `${id}:api`)?.value;
  const oauthRecord = mappedAfter.components.mcp.find(
    (m) => m.value.serverId === `${id}:oauthSrv`,
  )?.value;
  assert.ok(apiRecord?.http && oauthRecord?.http);

  assert.equal(launchKind(apiRecord), null);
  assert.equal(launchKind(oauthRecord), null);

  const env = { ENV_LEAK: 'LEAKED_ENV_VALUE', PATH: '/usr/bin' };
  assert.equal(resolveHttpUrl(apiRecord, env), 'https://acme.cloud.example.com/mcp');
  const launchedApi = await resolveLaunch(apiRecord, toLaunchSpec(apiRecord), {
    defaultCwd: harness.config.paths.root,
    env,
    bearerToken: null,
  });
  assert.ok(launchedApi.kind !== 'stdio');
  assert.equal(launchedApi.headers['X-Api-Key'], '!secret-${ENV_LEAK}-key');

  const launchedOauth = await resolveLaunch(oauthRecord, toLaunchSpec(oauthRecord), {
    defaultCwd: harness.config.paths.root,
    env,
    bearerToken: null,
  });
  assert.ok(launchedOauth.kind !== 'stdio');
  assert.equal(launchedOauth.headers['X-Trace'], '!!keep-${ENV_LEAK}');

  assert.equal(oauthRecord.http.auth.type, 'oauth');
  assert.equal(oauthRecord.http.auth.clientId, 'cid-123');
  assert.equal(oauthRecord.http.auth.clientSecret, 'csec-xyz');
  assert.equal('clientSecretSetting' in oauthRecord.http.auth, false);

  // Header CRLF injection is still refused on literal records without quoting the secret.
  await api.send(`/v1/plugins/${encodeURIComponent(id)}/settings`, 'PUT', {
    values: { apiKey: 'bad\r\nInjected: 1' },
  });
  const crlfRecord = (
    await currentPluginComponents(harness.config.paths.root, ['mcp'])
  ).components.mcp.find((m) => m.value.serverId === `${id}:api`)?.value;
  assert.ok(crlfRecord);
  await assert.rejects(
    resolveLaunch(crlfRecord, toLaunchSpec(crlfRecord), {
      defaultCwd: harness.config.paths.root,
      env,
      bearerToken: null,
    }),
    (err: unknown) => {
      assert.match(String(err), /header "X-Api-Key" is not valid/);
      assert.ok(!String(err).includes('Injected'));
      return true;
    },
  );

  // Restore clean apiKey and verify Personal duplicates strip sensitive headers and oauth.clientSecret.
  await api.send(`/v1/plugins/${encodeURIComponent(id)}/settings`, 'PUT', {
    values: { apiKey: '!clean-secret' },
  });
  const dupApi = parse(
    PluginDuplicateResponseSchema,
    (await api.send(`/v1/plugins/${encodeURIComponent(id)}/items/mcp/api/duplicate`, 'POST')).json,
  );
  assert.deepEqual(dupApi.omitted, ['X-Api-Key']);

  const dupOauth = parse(
    PluginDuplicateResponseSchema,
    (await api.send(`/v1/plugins/${encodeURIComponent(id)}/items/mcp/oauthSrv/duplicate`, 'POST'))
      .json,
  );
  assert.deepEqual(dupOauth.omitted, ['oauth.clientSecret']);
});

test('PUT /v1/plugins/:id/settings bumps MCP revision and disconnects stale open connections', async (t) => {
  const id = await createLocalPlugin('live-reload', {
    'plugin.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'live-reload',
      version: '1.0.0',
      description: 'Live settings reload fixture',
      extensions: {
        'best.atd': {
          engines: { atd: '^1.1.0' },
          contributes: { settings: { schema: 'settings.schema.json' } },
        },
      },
    },
    'settings.schema.json': {
      type: 'object',
      required: ['token'],
      properties: { token: { type: 'string', writeOnly: true } },
    },
    'mcp.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        remote: {
          type: 'streamable-http',
          url: 'https://remote.example.com/mcp',
          headers: { Authorization: 'Bearer ${settings.token}' },
        },
      },
    },
  });
  const serverId = `${id}:remote`;
  await api.send(`/v1/plugins/${encodeURIComponent(id)}/settings`, 'PUT', {
    values: { token: 'tok-v1' },
  });

  const fake = new FakeMcpServer({ tools: standardTools() });
  const { events, confirms, resources, log } = harness.service;
  const authority = await McpAuthority.createAuthority(
    {
      serviceId: harness.config.serviceId,
      dataDir: harness.config.paths.root,
      cwd: harness.config.paths.root,
      events,
      confirms,
      resources,
      log,
    },
    { transports: fake.factory },
  );
  t.after(() => authority.close());

  await authority.facade.connect(serverId);
  assert.equal(fake.open().length, 1);
  const revBefore = authority
    .snapshot()
    .servers.find((s) => s.serverId === serverId)?.configRevision;
  assert.ok(revBefore);

  const putRes = await api.send(`/v1/plugins/${encodeURIComponent(id)}/settings`, 'PUT', {
    values: { token: 'tok-v2' },
  });
  assert.equal(putRes.status, 200, putRes.text);
  const internal = authority as unknown as {
    servers: { reloadPlugins: () => Promise<unknown> };
    apply: (tool: string, change: unknown) => Promise<void>;
  };
  await internal.apply('mcp:plugins', await internal.servers.reloadPlugins());

  await waitFor(() => fake.open().length === 0);
  const rowAfter = authority.snapshot().servers.find((s) => s.serverId === serverId);
  assert.notEqual(rowAfter?.configRevision, revBefore, 'revision rotated on token update');
  assert.equal(rowAfter?.state, 'disconnected', 'stale connection closed and reset');
});
