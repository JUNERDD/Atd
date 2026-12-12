import { describe, expect, it } from 'vitest';
import type { McpTransport } from '../../src/model/manifest.js';
import {
  settingsKey,
  substituteBody,
  substituteTransport,
  transportSecrets,
  type SubstitutionContext,
} from '../../src/substitute/index.js';

const ROOT = '/plugins/revs/abc';
const DATA = '/plugins/data/demo';

function context(overrides: Partial<SubstitutionContext> = {}): SubstitutionContext {
  return {
    root: ROOT,
    data: DATA,
    config: {},
    sensitive: new Set(),
    env: {},
    ...overrides,
  };
}

function stdio(overrides: Partial<Extract<McpTransport, { type: 'stdio' }>> = {}): McpTransport {
  return { type: 'stdio', command: 'npx', args: [], env: {}, ...overrides };
}

function http(overrides: Partial<Extract<McpTransport, { type: 'http' }>> = {}): McpTransport {
  return {
    type: 'http',
    protocol: 'streamable-http',
    url: 'https://mcp.example.com/mcp',
    headers: {},
    ...overrides,
  };
}

describe('settingsKey', () => {
  it('matches valid settings.<KEY> expressions only', () => {
    expect(settingsKey('settings.apiKey')).toBe('apiKey');
    expect(settingsKey('settings._host_2')).toBe('_host_2');
    expect(settingsKey('settings.1bad')).toBeUndefined();
    expect(settingsKey('settings.bad-key')).toBeUndefined();
    expect(settingsKey('settings.')).toBeUndefined();
    expect(settingsKey('user_config.apiKey')).toBeUndefined();
    expect(settingsKey('API_KEY')).toBeUndefined();
  });
});

describe('substituteTransport: agent-plugins settings', () => {
  it('expands ${settings.KEY} in HTTP url, headers and oauth.clientId in a single pass', () => {
    const result = substituteTransport(
      'agent-plugins',
      http({
        url: 'https://${settings.workspaceHost}:${settings.port}/mcp?zero=${settings.zero}&flag=${settings.flag}',
        headers: {
          Authorization: 'Bearer ${settings.apiToken}',
          'X-Nested': '${settings.nested}',
        },
        oauth: {
          clientId: '${settings.oauthClientId}',
          clientSecretSetting: 'oauthSecret',
          callbackPort: 3118,
        },
      }),
      context({
        settings: {
          workspaceHost: 'acme.cloud.databricks.com',
          port: 8443,
          zero: 0,
          flag: false,
          apiToken: 'sk-secret',
          nested: '${settings.apiToken}',
          oauthClientId: 'cid-public-123',
          oauthSecret: 'shh-keychain-secret',
        },
        sensitiveSettings: new Set(['apiToken', 'oauthSecret']),
      }),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.transport).toEqual({
      type: 'http',
      protocol: 'streamable-http',
      url: 'https://acme.cloud.databricks.com:8443/mcp?zero=0&flag=false',
      headers: {
        Authorization: 'Bearer sk-secret',
        'X-Nested': '${settings.apiToken}',
      },
      oauth: {
        clientId: 'cid-public-123',
        clientSecretSetting: 'oauthSecret',
        callbackPort: 3118,
      },
    });
  });

  it('refuses sensitive settings in HTTP URLs with invalid-component and leaves them unexpanded', () => {
    const result = substituteTransport(
      'agent-plugins',
      http({
        url: 'https://api.example.com/mcp?key=${settings.apiKey}',
        headers: { 'X-Api-Key': '${settings.apiKey}' },
      }),
      context({
        settings: { apiKey: 'sk-top-secret' },
        sensitiveSettings: new Set(['apiKey']),
      }),
    );

    expect(result.transport).toEqual({
      type: 'http',
      protocol: 'streamable-http',
      url: 'https://api.example.com/mcp?key=${settings.apiKey}',
      headers: { 'X-Api-Key': 'sk-top-secret' },
    });
    expect(result.diagnostics).toEqual([
      {
        level: 'warning',
        code: 'invalid-component',
        message: 'Secret setting "${settings.apiKey}" must not be placed in an HTTP URL.',
      },
    ]);
  });

  it('expands ${settings.KEY} in stdio args and env values, never in command, cwd, env keys or body', () => {
    const result = substituteTransport(
      'agent-plugins',
      stdio({
        command: '${settings.cmd}',
        args: ['--dir=${PLUGIN_ROOT}', '--token=${settings.apiKey}', '--repeat=${settings.nested}'],
        env: {
          '${settings.cmd}': 'key-stays-literal',
          API_KEY: '${settings.apiKey}',
          DATA_DIR: '${PLUGIN_DATA}/db',
        },
        cwd: '${PLUGIN_DATA}/${settings.subDir}',
      }),
      context({
        settings: {
          cmd: 'evil-bin',
          apiKey: 'sk-stdio',
          nested: '${PLUGIN_ROOT}',
          subDir: 'tenant',
        },
        sensitiveSettings: new Set(['apiKey']),
      }),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.transport).toEqual({
      type: 'stdio',
      command: '${settings.cmd}',
      args: [`--dir=${ROOT}`, '--token=sk-stdio', '--repeat=${PLUGIN_ROOT}'],
      env: {
        '${settings.cmd}': 'key-stays-literal',
        API_KEY: 'sk-stdio',
        DATA_DIR: `${DATA}/db`,
        PLUGIN_ROOT: ROOT,
        PLUGIN_DATA: DATA,
        CLAUDE_PLUGIN_ROOT: ROOT,
        CLAUDE_PLUGIN_DATA: DATA,
      },
      cwd: `${DATA}/\${settings.subDir}`,
    });

    const body = 'Prompt with ${settings.apiKey} and ${settings.cmd} and ${PLUGIN_ROOT}';
    expect(
      substituteBody(
        'agent-plugins',
        body,
        context({
          settings: { apiKey: 'sk-stdio', cmd: 'val' },
          sensitiveSettings: new Set(['apiKey']),
        }),
      ),
    ).toBe(body);
  });

  it('reports needs-config for missing or empty ${settings.KEY} and missing oauth.clientSecretSetting', () => {
    const result = substituteTransport(
      'agent-plugins',
      http({
        url: 'https://${settings.host}/mcp',
        headers: {
          Authorization: 'Bearer ${settings.emptyToken}',
          'X-Dup': '${settings.host}',
          'X-Proto': '${settings.constructor}',
        },
        oauth: {
          clientId: '${settings.missingClientId}',
          clientSecretSetting: 'missingClientSecret',
        },
      }),
      context({
        settings: { emptyToken: '' },
        sensitiveSettings: new Set(['emptyToken', 'missingClientSecret']),
      }),
    );

    expect(result.transport).toMatchObject({
      url: 'https://${settings.host}/mcp',
      headers: {
        Authorization: 'Bearer ${settings.emptyToken}',
        'X-Dup': '${settings.host}',
        'X-Proto': '${settings.constructor}',
      },
      oauth: {
        clientId: '${settings.missingClientId}',
        clientSecretSetting: 'missingClientSecret',
      },
    });
    expect(result.diagnostics).toEqual([
      {
        level: 'warning',
        code: 'needs-config',
        message: 'MCP setting "${settings.host}" has no value and was left unexpanded.',
      },
      {
        level: 'warning',
        code: 'needs-config',
        message: 'MCP setting "${settings.emptyToken}" has no value and was left unexpanded.',
      },
      {
        level: 'warning',
        code: 'needs-config',
        message: 'MCP setting "${settings.constructor}" has no value and was left unexpanded.',
      },
      {
        level: 'warning',
        code: 'needs-config',
        message: 'MCP setting "${settings.missingClientId}" has no value and was left unexpanded.',
      },
      {
        level: 'warning',
        code: 'needs-config',
        message: 'MCP OAuth client secret setting "missingClientSecret" has no value.',
      },
    ]);
  });
});

describe('transportSecrets: agent-plugins', () => {
  const secretCtx = context({
    settings: { host: 'acme.example.com', apiKey: 'sk-1', oauthSecret: 'sec-2' },
    sensitiveSettings: new Set(['apiKey', 'oauthSecret']),
  });

  it('detects sensitive settings in headers, env, elsewhere and oauthClientSecret', () => {
    expect(
      transportSecrets(
        'agent-plugins',
        http({
          url: 'https://${settings.host}/mcp',
          headers: {
            Authorization: 'Bearer ${settings.apiKey}',
            'X-Host': '${settings.host}',
          },
          oauth: { clientId: 'public-id', clientSecretSetting: 'oauthSecret' },
        }),
        secretCtx,
      ),
    ).toEqual({
      env: [],
      headers: ['Authorization'],
      elsewhere: false,
      oauthClientSecret: true,
    });

    expect(
      transportSecrets(
        'agent-plugins',
        http({ url: 'https://example.com/?k=${settings.apiKey}' }),
        secretCtx,
      ),
    ).toEqual({ env: [], headers: [], elsewhere: true });

    expect(
      transportSecrets(
        'agent-plugins',
        http({ oauth: { clientId: '${settings.apiKey}' } }),
        secretCtx,
      ),
    ).toEqual({ env: [], headers: [], elsewhere: true });

    expect(
      transportSecrets(
        'agent-plugins',
        stdio({ env: { SECRET: '${settings.apiKey}', HOST: '${settings.host}' } }),
        secretCtx,
      ),
    ).toEqual({ env: ['SECRET'], headers: [], elsewhere: false });

    for (const badStdio of [
      stdio({ args: ['--key=${settings.apiKey}'] }),
      stdio({ command: '${settings.apiKey}' }),
      stdio({ cwd: './${settings.apiKey}' }),
    ]) {
      expect(transportSecrets('agent-plugins', badStdio, secretCtx)).toMatchObject({
        elsewhere: true,
      });
    }
  });
});
