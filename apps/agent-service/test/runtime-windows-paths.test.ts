import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  CommandsListResponseSchema,
  parse,
  PluginDetailSchema,
  PluginInstallPreviewSchema,
} from '@atd/agent-contracts';
import { PluginHost } from '../dist/plugins/host.js';
import { pluginRuntimesFor } from '../dist/plugins/runtime/index.js';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

installMemoryKeyring();

async function fixturePlugin(root: string): Promise<string> {
  const source = path.join(root, 'source');
  const runtime = path.join(source, 'runtime');
  await mkdir(runtime, { recursive: true });
  await writeFile(
    path.join(source, 'plugin.json'),
    JSON.stringify({
      name: 'runtime-path-smoke',
      version: '1.0.0',
      description: 'Runtime path validation fixture',
      extensions: {
        'best.atd': {
          engines: { atd: '^1.0.0' },
          runtime: { entry: 'runtime/index.mjs' },
          contributes: {
            commands: [
              {
                name: 'show-test-data',
                title: 'Show test data',
                description: 'A fixture command mapped through plugin substitution.',
                handler: { kind: 'runtime', fn: 'showTestData' },
              },
            ],
          },
        },
      },
    }),
  );
  await writeFile(
    path.join(runtime, 'index.mjs'),
    `import fs from 'node:fs';
    export default {
      commands: { showTestData() { return 'fixture'; } },
      api: {
        readWrite(input) {
          fs.writeFileSync('inside.txt', input);
          return fs.readFileSync('inside.txt', 'utf8');
        },
      },
    };`,
  );
  return source;
}

function directoryAcl(directory: string): string {
  const systemRoot = process.env.SystemRoot;
  assert.ok(systemRoot);
  const powershell = path.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  return execFileSync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-Acl -LiteralPath $env:ATD_TEST_ROOT).Sddl'],
    {
      env: { ...process.env, ATD_TEST_ROOT: directory },
      encoding: 'utf8',
      timeout: 10_000,
    },
  ).trim();
}

test(
  'Windows RuntimeManager confines installed plugin data to its installer directory',
  { skip: process.platform !== 'win32', timeout: 120_000 },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-service-runtime-root-'));
    const previousLocal = process.env.LOCALAPPDATA;
    let harness: Awaited<ReturnType<typeof startTestService>> | undefined;
    try {
      const local = path.join(root, 'local');
      await mkdir(local);
      process.env.LOCALAPPDATA = local;
      harness = await startTestService();
      const source = await fixturePlugin(root);
      const preview = await harness.call('/v1/plugins/preview', {
        method: 'POST',
        body: JSON.stringify({ source: { kind: 'local', path: source } }),
      });
      const previewText = await preview.text();
      assert.equal(preview.status, 200, previewText);
      const { previewId } = parse(PluginInstallPreviewSchema, JSON.parse(previewText));
      const installed = await harness.call('/v1/plugins/install', {
        method: 'POST',
        body: JSON.stringify({ previewId }),
      });
      const installedText = await installed.text();
      assert.equal(installed.status, 200, installedText);
      const { plugin } = parse(PluginDetailSchema, JSON.parse(installedText));
      const enabled = await harness.call(`/v1/plugins/${plugin.id}/enabled`, {
        method: 'POST',
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(enabled.status, 200, await enabled.text());
      const dataRoot = harness.config.paths.root;
      const runtimes = pluginRuntimesFor(dataRoot);
      assert.ok(runtimes);
      const host = await PluginHost.for(dataRoot);
      const record = await host.installer.get(plugin.id);
      assert.ok(record);
      const data = host.installer.dataPath(plugin.id);
      const commands = await harness.call('/v1/commands');
      assert.equal(commands.status, 200);
      const initial = parse(CommandsListResponseSchema, await commands.json());
      assert.ok(initial.commands.some((command) => command.pluginId === plugin.id));
      assert.equal((await host.substitution(record)).data, data);
      const acl = directoryAcl(data);
      assert.match(acl, /D:/);

      const lease = await runtimes.acquire({ pluginId: plugin.id });
      try {
        assert.equal(
          await lease.call({ kind: 'api', name: 'readWrite' }, 'runtime café'),
          'runtime café',
        );
        assert.equal(await readFile(path.join(data, 'inside.txt'), 'utf8'), 'runtime café');
      } finally {
        lease.release();
        await runtimes.stop(plugin.id, 'restart');
      }
      assert.equal(directoryAcl(data), acl, 'the original directory DACL is restored');

      const outside = path.join(root, 'ordinary');
      await mkdir(outside);
      const outsideAcl = directoryAcl(outside);
      assert.match(outsideAcl, /D:/);
      const parent = path.dirname(data);
      await rename(parent, `${parent}-retained`);
      await symlink(outside, parent, 'junction');
      const rejected = await harness.call('/v1/commands');
      assert.equal(rejected.status, 200);
      const remaining = parse(CommandsListResponseSchema, await rejected.json());
      assert.ok(!remaining.commands.some((command) => command.pluginId === plugin.id));
      await assert.rejects(
        host.substitution(record),
        /Could not prepare the Windows plugin data directory/,
      );
      await assert.rejects(
        runtimes.acquire({ pluginId: plugin.id }),
        /Windows runtime data path.*redirects/,
      );
      assert.deepEqual(await readdir(outside), []);
      assert.equal(directoryAcl(outside), outsideAcl);
    } finally {
      try {
        await harness?.stop();
      } finally {
        if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = previousLocal;
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  },
);
