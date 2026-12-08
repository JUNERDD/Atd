import { Value } from 'typebox/value';
import { describe, expect, it } from 'vitest';
import { normalizePlugin } from '../../src/formats/index.js';
import { NormalizedPluginSchema } from '../../src/model/manifest.js';
import { memoryFs } from '../helpers/memory-fs.js';

const SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';

function loadBundle(atd: Record<string, unknown>, files: Record<string, string> = {}) {
  const fs = memoryFs({
    'plugin.json': JSON.stringify({
      $schema: SCHEMA,
      name: 'demo-plugin',
      extensions: { 'best.atd': atd },
    }),
    ...files,
  });
  return normalizePlugin(fs, { fallbackName: 'fallback' });
}

function mcpFile(servers: Record<string, unknown>) {
  return { 'mcp.json': JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: servers }) };
}

describe('best.atd mcpAuth, mcpPolicies, prerequisites, and templated HTTP URLs', () => {
  it('attaches valid mcpAuth (including BYOA clientSecretSetting) to HTTP MCP servers', async () => {
    const plugin = await loadBundle(
      {
        engines: { atd: '^1.1.0' },
        contributes: { settings: { schema: 'settings.schema.json' } },
        mcpAuth: {
          slack: {
            clientId: 'atd-public-slack',
            callbackPort: 3118,
            authServerMetadataUrl: 'https://slack.com/.well-known/oauth-authorization-server',
          },
          byoa: {
            clientId: '${settings.clientId}',
            clientSecretSetting: 'clientSecret',
            callbackPort: 65535,
            authServerMetadataUrl: 'http://127.0.0.1:9000/.well-known/oauth-authorization-server',
          },
        },
      },
      {
        'settings.schema.json': JSON.stringify({
          type: 'object',
          properties: {
            clientId: { type: 'string' },
            clientSecret: { type: 'string', writeOnly: true },
          },
        }),
        ...mcpFile({
          slack: { type: 'streamable-http', url: 'https://mcp.slack.com/mcp' },
          byoa: { type: 'sse', url: 'https://mcp.byoa.example/sse' },
        }),
      },
    );

    expect(plugin.diagnostics).toEqual([]);
    expect(Value.Check(NormalizedPluginSchema, plugin)).toBe(true);
    expect(plugin.components).toEqual([
      {
        kind: 'mcp',
        name: 'slack',
        source: 'mcp.json',
        transport: {
          type: 'http',
          protocol: 'streamable-http',
          url: 'https://mcp.slack.com/mcp',
          headers: {},
          oauth: {
            clientId: 'atd-public-slack',
            callbackPort: 3118,
            authServerMetadataUrl: 'https://slack.com/.well-known/oauth-authorization-server',
          },
        },
      },
      {
        kind: 'mcp',
        name: 'byoa',
        source: 'mcp.json',
        transport: {
          type: 'http',
          protocol: 'sse',
          url: 'https://mcp.byoa.example/sse',
          headers: {},
          oauth: {
            clientId: '${settings.clientId}',
            clientSecretSetting: 'clientSecret',
            callbackPort: 65535,
            authServerMetadataUrl: 'http://127.0.0.1:9000/.well-known/oauth-authorization-server',
          },
        },
      },
    ]);
  });

  it('drops literal clientSecret as unknown-field and rejects invalid mcpAuth targets or fields', async () => {
    const plugin = await loadBundle(
      {
        contributes: { settings: { schema: 'settings.schema.json' } },
        mcpAuth: {
          leaked: { clientId: 'pub', clientSecret: 'never-allowed' },
          badPort: { callbackPort: 0 },
          badMetaHttp: { authServerMetadataUrl: 'http://evil.example/meta' },
          badMetaCreds: { authServerMetadataUrl: 'https://u:p@evil.example/meta' },
          badMetaFrag: { authServerMetadataUrl: 'https://evil.example/meta#frag' },
          plainSecret: { clientId: 'id', clientSecretSetting: 'notWriteOnly' },
          nonStringSecret: { clientId: 'id', clientSecretSetting: 'numericField' },
          missingSecret: { clientId: 'id', clientSecretSetting: 'absentField' },
          onStdio: { clientId: 'id' },
          ghostServer: { clientId: 'id' },
        },
      },
      {
        'settings.schema.json': JSON.stringify({
          type: 'object',
          properties: {
            notWriteOnly: { type: 'string' },
            numericField: { type: 'number', writeOnly: true },
          },
        }),
        ...mcpFile({
          leaked: { type: 'streamable-http', url: 'https://mcp.example.com/leaked' },
          onStdio: { type: 'stdio', command: 'npx', args: ['srv'] },
        }),
      },
    );

    const leaked = plugin.components.find((c) => c.kind === 'mcp' && c.name === 'leaked');
    expect(
      leaked?.kind === 'mcp' && leaked.transport.type === 'http' && leaked.transport.oauth,
    ).toEqual({
      clientId: 'pub',
    });
    expect(plugin.atd?.mcpAuth?.leaked).toEqual({ clientId: 'pub' });
    expect(
      plugin.diagnostics.map((d) => `${d.level}:${d.code}:${d.component?.name ?? ''}`),
    ).toEqual([
      'warning:unknown-field:',
      'warning:invalid-component:badPort',
      'warning:invalid-component:badMetaHttp',
      'warning:invalid-component:badMetaCreds',
      'warning:invalid-component:badMetaFrag',
      'warning:invalid-component:plainSecret',
      'warning:invalid-component:nonStringSecret',
      'warning:invalid-component:missingSecret',
      'warning:invalid-component:onStdio',
      'warning:invalid-component:ghostServer',
    ]);
    expect(plugin.diagnostics[0]?.message).toContain('clientSecret');
  });

  it('validates templated HTTP URLs and enforces mcpPolicies host rules', async () => {
    const valid = await loadBundle(
      {
        mcpPolicies: {
          databricks: {
            allowedHostSuffixes: ['.cloud.databricks.com', '.azuredatabricks.net'],
          },
          n8n: { allowCustomHttpsHost: true },
          localHttp: { allowLoopback: true },
        },
      },
      mcpFile({
        databricks: {
          type: 'streamable-http',
          url: 'https://${settings.workspaceHost}/api/2.0/mcp?filter=a@b.com',
        },
        n8n: {
          type: 'streamable-http',
          url: 'https://${settings.instanceHost}/mcp/${settings.org}',
        },
        localHttp: { type: 'sse', url: 'http://127.0.0.1:${settings.port}/sse' },
      }),
    );
    expect(valid.diagnostics).toEqual([]);
    expect(valid.components.map((c) => c.name)).toEqual(['databricks', 'n8n', 'localHttp']);
    expect(Value.Check(NormalizedPluginSchema, valid)).toBe(true);

    const invalid = await loadBundle(
      {
        mcpPolicies: {
          noDot: { allowedHostSuffixes: ['databricks.com'] },
          upper: { allowedHostSuffixes: ['.Cloud.databricks.com'] },
          wildcard: { allowedHostSuffixes: ['.*.databricks.com'] },
          emptyPolicy: { allowedHostSuffixes: [] },
          extraField: { allowLoopback: true, unknownKey: 1 },
          onStdio: { allowLoopback: true },
          ghost: { allowCustomHttpsHost: true },
        },
      },
      mcpFile({
        onStdio: { type: 'stdio', command: 'npx' },
        extraField: { type: 'streamable-http', url: 'http://127.0.0.1:${settings.port}/mcp' },
        unpolicied: { type: 'streamable-http', url: 'https://${settings.host}/mcp' },
        emptyPolicy: { type: 'streamable-http', url: 'https://${settings.host}/mcp' },
        envUrl: { type: 'streamable-http', url: 'https://${ENV_VAR}/mcp' },
        mixedUrl: { type: 'streamable-http', url: 'https://${settings.host}/${ENV_VAR}' },
        badKeyUrl: { type: 'streamable-http', url: 'https://${settings.bad-key}/mcp' },
        unclosedUrl: { type: 'streamable-http', url: 'https://${settings.host/mcp' },
        userinfoUrl: { type: 'streamable-http', url: 'https://user@${settings.host}/mcp' },
        fragmentUrl: { type: 'streamable-http', url: 'https://${settings.host}/mcp#frag' },
        schemeUrl: { type: 'streamable-http', url: 'wss://${settings.host}/mcp' },
      }),
    );

    expect(invalid.components.map((c) => c.name)).toEqual(['onStdio', 'extraField']);
    expect(invalid.diagnostics.map((d) => `${d.code}:${d.component?.name ?? ''}`)).toEqual([
      'invalid-component:noDot',
      'invalid-component:upper',
      'invalid-component:wildcard',
      'unknown-field:',
      'invalid-component:envUrl',
      'invalid-component:mixedUrl',
      'invalid-component:badKeyUrl',
      'invalid-component:unclosedUrl',
      'invalid-component:userinfoUrl',
      'invalid-component:fragmentUrl',
      'invalid-component:schemeUrl',
      'invalid-component:onStdio',
      'invalid-component:ghost',
      'invalid-component:unpolicied',
      'invalid-component:emptyPolicy',
    ]);
  });

  it('normalizes prerequisites, enforces closed https rules, and checks locale keys', async () => {
    const plugin = await loadBundle(
      {
        locales: 'best.atd/locales',
        prerequisites: [
          {
            kind: 'binary',
            command: 'uvx',
            label: '%uvx.label%',
            installUrl: 'https://docs.astral.sh/uv/getting-started/installation/',
            installCommand: 'brew install uv',
            authHint: '%uvx.missingKey%',
          },
          { kind: 'binary', command: 'bad/path' },
          { kind: 'binary', command: 'has space' },
          { kind: 'binary', command: 'docker', installUrl: 'http://127.0.0.1/install' },
          { kind: 'binary', command: 'fly', installUrl: 'https://u:p@fly.io/install' },
          { kind: 'binary', command: 'gcloud', installUrl: 'https://cloud.google.com/sdk#mac' },
          { kind: 'runtime', command: 'python3' },
          { kind: 'binary', command: 'kubectl', extra: true },
        ],
      },
      {
        'best.atd/locales/en.json': JSON.stringify({ 'uvx.label': 'uv Python runner' }),
      },
    );

    expect(plugin.atd?.prerequisites).toEqual([
      {
        kind: 'binary',
        command: 'uvx',
        label: '%uvx.label%',
        installUrl: 'https://docs.astral.sh/uv/getting-started/installation/',
        installCommand: 'brew install uv',
        authHint: '%uvx.missingKey%',
      },
      { kind: 'binary', command: 'kubectl' },
    ]);
    expect(Value.Check(NormalizedPluginSchema, plugin)).toBe(true);
    expect(plugin.diagnostics.map((d) => d.code)).toEqual([
      'invalid-component',
      'invalid-component',
      'invalid-component',
      'unknown-field',
      'invalid-component',
      'invalid-component',
      'invalid-component',
      'invalid-component',
    ]);
    expect(plugin.diagnostics.at(-1)?.message).toContain('uvx.missingKey');
  });
});
