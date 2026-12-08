import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import type { ToolResultMessage } from '@earendil-works/pi-ai';
import {
  __setBundledNpxPathForTests,
  appendNodeDir,
  locateBundledNpxCli,
  resolveBundledNpx,
} from '../dist/mcp/bundled-npx.js';
import { McpAuthority } from '../dist/mcp/authority.js';
import { McpError } from '../dist/mcp/errors.js';
import {
  prepareMcpTools,
  type McpProxyDetails,
  type McpProxyHost,
} from '../dist/mcp/tool-proxies.js';
import {
  projectBlockDetails,
  projectToolDetails,
  type DetailsSources,
} from '../dist/transcript-details/index.js';
import { FakeMcpServer } from './mcp-fake-server.ts';
import { standardTools } from './mcp-fake-tools.ts';
import { at, facadeKit, httpRecord, piStandIn, registeredTools } from './mcp-kit.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

installMemoryKeyring();

const temporary: string[] = [];
let harness: Awaited<ReturnType<typeof startTestService>>;

before(async () => {
  harness = await startTestService();
});

after(async () => {
  __setBundledNpxPathForTests(undefined);
  await harness.stop();
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

test('resolveBundledNpx locates @atd/app-kit npm/bin/npx-cli.js and configures isolated cache and env', async () => {
  const realNpxCli = locateBundledNpxCli();
  assert.ok(realNpxCli && realNpxCli.endsWith(path.join('bin', 'npx-cli.js')));

  const dataDir = '/tmp/test-data-dir';
  const nodeDir = path.dirname(process.execPath);
  const resolved = resolveBundledNpx(dataDir, { PATH: '/usr/bin:/bin' });
  assert.ok(resolved);
  assert.equal(resolved.command, process.execPath);
  assert.equal(resolved.npxCliPath, realNpxCli);
  assert.equal(resolved.cacheDir, path.join(dataDir, 'mcp-npx-cache'));
  assert.deepEqual(resolved.env, {
    PATH: `/usr/bin:/bin${path.delimiter}${nodeDir}`,
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  });
  // Does not duplicate nodeDir when already present in PATH.
  assert.equal(
    appendNodeDir(`/usr/bin${path.delimiter}${nodeDir}`, nodeDir),
    `/usr/bin${path.delimiter}${nodeDir}`,
  );
});

test('ConnectionManager.launchSpec rewrites missing npx to bundled Node before LaunchApprovals fingerprints it, and prefers PATH npx when present', async (t: TestContext) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'npx-launch-'));
  temporary.push(dataDir);
  const emptyBin = await mkdtemp(path.join(tmpdir(), 'empty-bin-'));
  temporary.push(emptyBin);
  const customBin = await mkdtemp(path.join(tmpdir(), 'custom-bin-'));
  temporary.push(customBin);
  const fakePathNpx = path.join(customBin, 'npx');
  await writeFile(fakePathNpx, '#!/bin/sh\nexit 0\n');
  await chmod(fakePathNpx, 0o755);

  const fake = new FakeMcpServer({ tools: standardTools() });
  const { events, confirms, resources, log } = harness.service;
  const authority = await McpAuthority.createAuthority(
    { serviceId: 'npx-test', dataDir, cwd: dataDir, events, confirms, resources, log },
    { transports: fake.factory },
  );
  t.after(() => authority.close());

  await authority.upsert('devtools', {
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'chrome-devtools-mcp@latest'],
    auth: { type: 'none' },
  });

  const prevPath = process.env.PATH;
  try {
    // 1. When npx is missing from PATH, launch details & fingerprint use bundled npx.
    process.env.PATH = emptyBin;
    const details = await authority.launches.details('devtools');
    const npxCli = locateBundledNpxCli()!;
    assert.equal(details.stdio?.command, 'npx');
    assert.equal(details.stdio?.resolvedCommand, process.execPath);
    assert.deepEqual(details.stdio?.args, [
      npxCli,
      '--cache',
      path.join(dataDir, 'mcp-npx-cache'),
      '-y',
      'chrome-devtools-mcp@latest',
    ]);
    const envKeys = new Set(details.stdio?.env.map((entry) => entry.key));
    assert.ok(envKeys.has('PATH'));
    assert.ok(envKeys.has('npm_config_update_notifier'));
    assert.ok(envKeys.has('npm_config_fund'));
    assert.ok(envKeys.has('npm_config_audit'));

    // Approving that fingerprint allows connect() to pass LaunchApprovals with identical spec.
    await authority.launches.approve({
      serverId: 'devtools',
      fingerprint: details.fingerprint,
      via: 'shell',
    });
    assert.equal((await authority.launches.details('devtools')).state, 'approved');
    await authority.facade.connect('devtools');
    assert.equal(fake.launches.length, 1);
    const spawned = fake.launches[0]?.launch;
    assert.ok(spawned?.kind === 'stdio');
    assert.equal(spawned.command, process.execPath);
    assert.deepEqual(spawned.args, details.stdio?.args);
    assert.equal(spawned.env.npm_config_update_notifier, 'false');

    // 2. When npx IS on PATH, PATH npx wins and fingerprint changes accordingly.
    process.env.PATH = customBin;
    const pathDetails = await authority.launches.details('devtools');
    assert.equal(pathDetails.stdio?.resolvedCommand, fakePathNpx);
    assert.deepEqual(pathDetails.stdio?.args, ['-y', 'chrome-devtools-mcp@latest']);
    assert.equal(pathDetails.state, 'changed');
  } finally {
    process.env.PATH = prevPath;
  }
});

test('mcpProxyTool returns authRequired details on McpError auth_required and projectBlockDetails projects mcpAuthRequired on failed blocks', async (t: TestContext) => {
  const pluginRecord = httpRecord('linear:linear', { approveTools: false });
  const userRecord = httpRecord('custom-oauth', { approveTools: false });
  const fake = new FakeMcpServer({ tools: standardTools() });
  const kit = facadeKit(t, [pluginRecord, userRecord], {
    transports: fake.factory,
    services: harness.service,
  });
  const host: McpProxyHost = {
    taskId: 'task-auth',
    runId: () => 'run-auth',
    executionId: () => 'exec-auth',
    audit: () => undefined,
    log: kit.log,
    setStatus: () => undefined,
  };
  const prepared = await prepareMcpTools(host, {
    facade: kit.facade,
    records: [pluginRecord, userRecord],
    pluginOf: (serverId) => (serverId === 'linear:linear' ? 'linear' : undefined),
  });
  const tools = await registeredTools(prepared.factory);
  const pluginProxyName = prepared.bindings.find(
    (b) => b.serverId === 'linear:linear' && b.tool === 'echo',
  )?.proxyName;
  const pluginEcho = at(tools.filter((tool) => tool.name === pluginProxyName));
  const userEcho = at(tools.filter((tool) => tool.name === 'mcp__custom_oauth__echo'));

  // Force callTool to reject with McpError('auth_required', ...) as an unauthenticated OAuth server does.
  kit.states.set('linear:linear', 'auth_required', '');
  kit.states.set('custom-oauth', 'auth_required', '');

  const pluginRes = await pluginEcho.execute(
    'call-plg',
    { text: 'hi' },
    undefined,
    undefined,
    piStandIn(),
  );
  const pluginDetails = pluginRes.details as McpProxyDetails;
  assert.equal(pluginRes.isError, true);
  assert.equal(pluginDetails.authRequired, 'auth_required');
  assert.equal(pluginDetails.pluginId, 'linear');

  const userRes = await userEcho.execute(
    'call-usr',
    { text: 'hi' },
    undefined,
    undefined,
    piStandIn(),
  );
  const userDetails = userRes.details as McpProxyDetails;
  assert.equal(userRes.isError, true);
  assert.equal(userDetails.authRequired, 'auth_required');
  assert.equal(userDetails.pluginId, undefined);

  const emptySources: DetailsSources = {
    lookups: { children: new Map(), agents: new Map(), permissions: new Map() },
    subagentProgress: new Map(),
    codemodeProgress: new Map(),
  };

  // Project failed tool block details (`status: 'failed'`, i.e., `status !== 'completed'`).
  const projectedPlugin = projectBlockDetails(
    {
      id: 'call-plg',
      name: pluginEcho.name,
      args: { text: 'hi' },
      status: 'failed',
      result: {
        role: 'toolResult',
        toolCallId: 'call-plg',
        toolName: pluginEcho.name,
        content: pluginRes.content,
        details: pluginRes.details,
        isError: true,
        timestamp: Date.now(),
      } satisfies ToolResultMessage,
    },
    emptySources,
  );
  assert.deepEqual(projectedPlugin, {
    type: 'mcpAuthRequired',
    serverId: 'linear:linear',
    reason: 'auth_required',
    pluginId: 'linear',
  });

  const projectedUser = projectBlockDetails(
    {
      id: 'call-usr',
      name: userEcho.name,
      args: { text: 'hi' },
      status: 'failed',
      result: {
        role: 'toolResult',
        toolCallId: 'call-usr',
        toolName: userEcho.name,
        content: userRes.content,
        details: userRes.details,
        isError: true,
        timestamp: Date.now(),
      } satisfies ToolResultMessage,
    },
    emptySources,
  );
  assert.deepEqual(projectedUser, {
    type: 'mcpAuthRequired',
    serverId: 'custom-oauth',
    reason: 'auth_required',
  });
  assert.deepEqual(projectToolDetails(pluginEcho.name, pluginRes.details), projectedPlugin);

  // Ordinary non-auth MCP errors still throw and carry no mcpAuthRequired block details.
  kit.states.set('custom-oauth', 'closing', '');
  await assert.rejects(
    userEcho.execute('call-closing', { text: 'hi' }, undefined, undefined, piStandIn()),
    (err: unknown) => !(err instanceof McpError) && /is closing/.test(String(err)),
  );
  const ordinaryFailed = projectBlockDetails(
    {
      id: 'call-fail',
      name: userEcho.name,
      args: {},
      status: 'failed',
      result: {
        role: 'toolResult',
        toolCallId: 'call-fail',
        toolName: userEcho.name,
        content: [{ type: 'text', text: 'boom' }],
        details: {
          server: 'custom-oauth',
          tool: 'echo',
          isError: true,
          attachments: [],
          limitsNote: '',
        },
        isError: true,
        timestamp: Date.now(),
      } satisfies ToolResultMessage,
    },
    emptySources,
  );
  assert.equal(ordinaryFailed, undefined);
});
