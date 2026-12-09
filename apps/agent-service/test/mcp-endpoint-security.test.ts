import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { PluginDetailSchema, PluginInstallPreviewSchema, parse } from '@atd/agent-contracts';
import { redactMcpEndpoint } from '../dist/mcp/endpoint-redaction.js';
import { client } from './launch-helpers.ts';
import { at } from './mcp-kit.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

installMemoryKeyring();

const temporary: string[] = [];
let harness: Awaited<ReturnType<typeof startTestService>>;
let api: ReturnType<typeof client>;

async function installLocalPlugin(slug: string, files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `mcp-sec-${slug}-`));
  temporary.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  }
  const prev = await api.send('/v1/plugins/preview', 'POST', {
    source: { kind: 'local', path: dir },
  });
  assert.equal(prev.status, 200, prev.text);
  const { previewId } = parse(PluginInstallPreviewSchema, prev.json);
  const inst = await api.send('/v1/plugins/install', 'POST', { previewId });
  assert.equal(inst.status, 200, inst.text);
  const id = parse(PluginDetailSchema, inst.json).plugin.id;
  const en = await api.send(`/v1/plugins/${encodeURIComponent(id)}/enabled`, 'POST', {
    enabled: true,
  });
  assert.equal(en.status, 200, en.text);
  return id;
}

before(async () => {
  harness = await startTestService();
  api = client(harness);
});

after(async () => {
  await harness.stop();
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

test('redactMcpEndpoint preserves path ${...} placeholders and rejects non-http(s) or empty hosts', () => {
  assert.equal(
    redactMcpEndpoint({
      type: 'http',
      url: 'https://api.salesforce.com/platform/mcp/v1/${settings.serverName}',
    }),
    'https://api.salesforce.com/platform/mcp/v1/${settings.serverName}',
  );
  assert.equal(
    redactMcpEndpoint({
      type: 'http',
      url: 'HTTPS://alice:pw@api.salesforce.com/platform/mcp/v1/${settings.serverName}?token=secret#frag',
    }),
    'https://api.salesforce.com/platform/mcp/v1/${settings.serverName}',
  );
  assert.equal(
    redactMcpEndpoint({
      type: 'http',
      url: 'https://user:pass@${settings.host}:8443/mcp?api_key=xyz#h',
    }),
    'https://${settings.host}:8443/mcp',
  );
  assert.equal(
    redactMcpEndpoint({ type: 'http', url: 'http://[::1]:{port}/callback' }),
    'http://[::1]:{port}/callback',
  );
  for (const bad of [
    'ftp://${TENANT}.example.com/mcp',
    'javascript:${PAYLOAD}',
    'file:///${PATH}',
    'not-a-url',
    'not-a-url-${FOO}',
    'https://',
    'https:///mcp',
    'https:///${FOO}',
    'https://user:pass@/mcp',
    'https://user:pass@',
    'https://:8080/${FOO}',
    'https://bad host/${FOO}',
    'https://evil.com\\@good.com/${FOO}',
  ]) {
    assert.equal(redactMcpEndpoint({ type: 'http', url: bad }), undefined, `must reject ${bad}`);
  }
});

test('GET /v1/mcp/status and /v1/plugins/:id never leak writeOnly Keychain settings or Claude user_config secrets', async () => {
  const redisSecret = 'rediss://default:hunter2@redis.example.com:12345/0';
  const apiSecret = 'sf-secret-token-999';
  const claudeSecret = 'test-secret-000000';

  const atdId = await installLocalPlugin('redis-sf-fixture', {
    'plugin.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'redis-sf-fixture',
      version: '1.0.0',
      description: 'Keychain stdio args + path template fixture',
      extensions: {
        'best.atd': {
          engines: { atd: '^1.1.0' },
          mcpPolicies: { sf: { allowedHostSuffixes: ['.salesforce.com'] } },
          contributes: { settings: { schema: 'settings.schema.json' } },
        },
      },
    },
    'settings.schema.json': {
      type: 'object',
      required: ['redisUrl', 'serverName', 'apiKey'],
      properties: {
        redisUrl: { type: 'string', writeOnly: true },
        serverName: { type: 'string' },
        apiKey: { type: 'string', writeOnly: true },
      },
    },
    'mcp.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        redis: {
          type: 'stdio',
          command: 'uvx',
          args: [
            '--from',
            'redis-mcp-server@latest',
            'redis-mcp-server',
            '--url',
            '${settings.redisUrl}',
          ],
        },
        sf: {
          type: 'streamable-http',
          url: 'https://api.salesforce.com/platform/mcp/v1/${settings.serverName}',
          headers: { Authorization: 'Bearer ${settings.apiKey}' },
        },
      },
    },
  });
  const saveAtd = await api.send(`/v1/plugins/${encodeURIComponent(atdId)}/settings`, 'PUT', {
    values: { redisUrl: redisSecret, serverName: 'cloud-prod', apiKey: apiSecret },
  });
  assert.equal(saveAtd.status, 200, saveAtd.text);

  const claudeId = await installLocalPlugin('claude-secret-fixture', {
    '.claude-plugin/plugin.json': {
      name: 'claude-secret-fixture',
      version: '1.0.0',
      description: 'Claude sensitive user_config fixture',
      userConfig: { secretUrl: { type: 'string', title: 'Secret URL', sensitive: true } },
    },
    '.mcp.json': {
      mcpServers: {
        cli: { command: 'node', args: ['server.js', '--secret', '${user_config.secretUrl}'] },
      },
    },
  });
  const saveClaude = await api.send(`/v1/plugins/${encodeURIComponent(claudeId)}/config`, 'PUT', {
    values: { secretUrl: claudeSecret },
  });
  assert.equal(saveClaude.status, 200, saveClaude.text);

  const statusRes = await api.send('/v1/mcp/status', 'GET');
  assert.equal(statusRes.status, 200, statusRes.text);
  for (const secret of [redisSecret, 'hunter2', apiSecret, claudeSecret]) {
    assert.ok(!statusRes.text.includes(secret), `status leaked ${secret}`);
  }
  const rows = (await api.status()).servers;
  assert.equal(
    at(rows.filter((r) => r.serverId === `${atdId}:redis`)).endpoint,
    'uvx --from redis-mcp-server@latest redis-mcp-server --url ${settings.redisUrl}',
  );
  assert.equal(
    at(rows.filter((r) => r.serverId === `${atdId}:sf`)).endpoint,
    'https://api.salesforce.com/platform/mcp/v1/${settings.serverName}',
  );
  assert.equal(
    at(rows.filter((r) => r.serverId === `${claudeId}:cli`)).endpoint,
    'node server.js --secret ${user_config.secretUrl}',
  );

  for (const id of [atdId, claudeId]) {
    const detailRes = await api.send(`/v1/plugins/${encodeURIComponent(id)}`, 'GET');
    assert.equal(detailRes.status, 200, detailRes.text);
    for (const secret of [redisSecret, 'hunter2', apiSecret, claudeSecret]) {
      assert.ok(!detailRes.text.includes(secret), `plugin detail ${id} leaked ${secret}`);
    }
  }
});
