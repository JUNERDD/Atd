import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { acquireLock, getConfigRecoveryState, prepareServe, releaseLock } from '../dist/config.js';
import {
  KeyringBackend,
  keyringServiceName,
  LAUNCH_APPROVAL_KEY_ACCOUNT,
} from '../dist/credentials/keyring.js';
import { probeWindowsKeyringPassive } from '../dist/credentials/keyring-windows.js';
import { VAULT_MASTER_KEY_ACCOUNT } from '../dist/credentials/win-vault.js';
import { probeLaunchApprovalKeyState, readLaunchKey } from '../dist/mcp/launch-key.js';
import { extractionLayout } from '../dist/file-loader/extraction-paths.js';
import { sweepExtractions } from '../dist/file-loader/extraction-store-sweep.js';
import { servicePaths } from '../dist/storage.js';
import { withWindowsPrivateDirectory } from '../dist/windows-storage.js';

const WINDOWS = process.platform === 'win32';

async function tempRoot(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-lock-smoke-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test(
  'Windows service owner outlives helper preparation, excludes contenders, and releases on service death',
  { skip: !WINDOWS },
  async (t) => {
    const root = await tempRoot(t);
    const paths = servicePaths(root);
    const configUrl = new URL('../dist/config.js', import.meta.url).href;
    const storageUrl = new URL('../dist/storage.js', import.meta.url).href;
    const fixture = `
    import { acquireLock } from ${JSON.stringify(configUrl)};
    import { servicePaths } from ${JSON.stringify(storageUrl)};
    await acquireLock(servicePaths(process.argv[1]));
    setTimeout(() => {}, 60_000);
  `;
    const holder = spawn(process.execPath, ['--input-type=module', '-e', fixture, root], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const closed = once(holder, 'exit');
    try {
      const deadline = performance.now() + 15_000;
      let metadata = '';
      while (!metadata && performance.now() < deadline && holder.exitCode === null) {
        metadata = await readFile(paths.lockFile, 'utf8').catch(() => '');
        if (!metadata) await sleep(25);
      }
      assert.ok(metadata, 'the fixture must acquire a kernel lock');
      const owner = JSON.parse(metadata) as { pid: number; imagePath: string; startedAt: string };
      assert.equal(owner.pid, holder.pid);
      assert.ok(path.isAbsolute(owner.imagePath));
      await assert.rejects(acquireLock(paths), /Another agent service/);
      assert.equal(await readFile(paths.lockFile, 'utf8'), metadata);
      holder.kill();
      await closed;

      // Simulate reuse by the same image and a live PID. Metadata cannot imply ownership.
      await writeFile(paths.lockFile, JSON.stringify({ ...owner, version: 1, pid: process.pid }));
      await acquireLock(paths);
      assert.equal(getConfigRecoveryState().staleLockReclaimed, true);
      await assert.rejects(acquireLock(paths), /Another agent service/);
      await releaseLock(paths);
      await acquireLock(paths);
      await releaseLock(paths);
    } finally {
      if (holder.exitCode === null && holder.signalCode === null) holder.kill();
      await closed;
      await releaseLock(paths);
    }
  },
);

test(
  'Windows Credential Manager holds only two fixed keys per profile with real vault I/O',
  { skip: !WINDOWS },
  async (t) => {
    const root = await tempRoot(t);
    const serviceId = randomUUID();
    const service = keyringServiceName(serviceId);
    const { AsyncEntry, findCredentialsAsync } = await import('@napi-rs/keyring');
    const master = new AsyncEntry(service, VAULT_MASTER_KEY_ACCOUNT);
    const approval = new AsyncEntry(service, LAUNCH_APPROVAL_KEY_ACCOUNT);
    t.after(async () => {
      await Promise.all([master.deleteCredential(), approval.deleteCredential()]);
    });
    const otherRoot = await tempRoot(t);
    const first = new KeyringBackend(serviceId, root);
    const copied = new KeyringBackend(serviceId, otherRoot);
    const provider = 'provider:native-fixture';
    const mcp = `mcp:native-fixture:oauth:${'汉'.repeat(600)}`;
    const oauth = 'a'.repeat(12 * 1024);
    const state = 'b'.repeat(6 * 1024);
    await Promise.all([first.set(provider, oauth), copied.set(mcp, state)]);
    assert.equal(await first.get(provider), oauth);
    assert.equal(await copied.get(mcp), state);
    assert.equal(await first.get(mcp), undefined);
    await first.set(LAUNCH_APPROVAL_KEY_ACCOUNT, Buffer.alloc(32, 7).toString('base64'));
    const fixedNames = (await findCredentialsAsync(service)).map((entry) => entry.account);
    assert.deepEqual(
      fixedNames.sort(),
      [LAUNCH_APPROVAL_KEY_ACCOUNT, VAULT_MASTER_KEY_ACCOUNT].sort(),
    );
    assert.equal(Buffer.from((await master.getPassword())!, 'base64').length, 32);
    assert.equal(Buffer.from((await approval.getPassword())!, 'base64').length, 32);
    assert.deepEqual(await readLaunchKey(serviceId), Buffer.alloc(32, 7));
    await approval.setPassword(Buffer.alloc(32, 8).toString('base64'));
    assert.deepEqual(await readLaunchKey(serviceId), Buffer.alloc(32, 8));
    await approval.deleteCredential();
    assert.equal(await probeLaunchApprovalKeyState(serviceId), 'not_created');
    assert.equal((await probeWindowsKeyringPassive(service, root, 2_000)).available, true);
    assert.equal(await copied.delete(mcp), true);

    await master.deleteCredential();
    await assert.rejects(first.get(provider), /master key is missing/);
    await assert.rejects(first.set('plugin:fixture:secret', 'new'), /master key is missing/);
    assert.equal((await probeWindowsKeyringPassive(service, root, 2_000)).available, false);
    assert.equal((await master.getPassword()) ?? undefined, undefined);
  },
);

test(
  'Windows lost-vault CLI preserves ciphertext and approvals and allows a new sign-in',
  {
    skip: !WINDOWS,
  },
  async (t) => {
    const root = await tempRoot(t);
    const { paths, serviceId } = await prepareServe({ flagDir: root });
    await releaseLock(paths);
    const service = keyringServiceName(serviceId);
    const { AsyncEntry } = await import('@napi-rs/keyring');
    const master = new AsyncEntry(service, VAULT_MASTER_KEY_ACCOUNT);
    const approval = new AsyncEntry(service, LAUNCH_APPROVAL_KEY_ACCOUNT);
    t.after(async () => {
      await Promise.all([master.deleteCredential(), approval.deleteCredential()]);
    });
    const backend = new KeyringBackend(serviceId, root);
    const account = 'provider:recovery-fixture';
    const approvalValue = Buffer.alloc(32, 19).toString('base64');
    await backend.set(account, 'original synthetic sign-in');
    await backend.set(LAUNCH_APPROVAL_KEY_ACCOUNT, approvalValue);
    const vault = path.join(root, 'credentials', 'vault.v1.json');
    const ciphertext = await readFile(vault);
    await master.deleteCredential();
    await assert.rejects(backend.get(account), /recover-windows-vault/);
    const receipt = path.join(root, 'recovery-output');
    const output = await open(receipt, 'wx');
    try {
      const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
      const child = spawn(process.execPath, [cli, 'recover-windows-vault', '--dataDir', root], {
        stdio: ['ignore', output.fd, output.fd],
        windowsHide: true,
        env: { ...process.env, AI_AGENT_DATA_DIR: root },
      });
      const [exit] = await once(child, 'close');
      const message = await readFile(receipt, 'utf8');
      assert.equal(exit, 0, message);
      assert.match(message, /sign in to affected providers and MCP servers again/);
      assert.doesNotMatch(message, /original synthetic sign-in/);
      const backup = /^Encrypted vault backed up at (.+)\.$/m.exec(message)?.[1];
      assert.ok(backup);
      assert.equal(path.dirname(backup), path.dirname(vault));
      assert.deepEqual(await readFile(backup), ciphertext);
    } finally {
      await output.close();
    }
    assert.equal(await approval.getPassword(), approvalValue);
    assert.equal(await backend.get(account), undefined);
    await backend.set(account, 'new synthetic sign-in');
    assert.equal(await backend.get(account), 'new synthetic sign-in');
  },
);

test(
  'Windows tokens inherit a current-user-only DACL on a temporary data root',
  { skip: !WINDOWS },
  async (t) => {
    const root = await tempRoot(t);
    const paths = servicePaths(root);
    try {
      await mkdir(path.dirname(paths.tokenFile));
      await writeFile(paths.tokenFile, '{}');
      const existing = path.join(path.dirname(paths.tokenFile), 'unrelated-file');
      await writeFile(existing, 'existing fixture');
      const snapshotAcl = async (name: string) => {
        const saved = path.join(root, name);
        const icacls = path.join(process.env.SystemRoot ?? '', 'System32', 'icacls.exe');
        const child = spawn(icacls, [existing, '/save', saved], {
          stdio: 'ignore',
          windowsHide: true,
        });
        assert.equal((await once(child, 'close'))[0], 0);
        return readFile(saved);
      };
      const originalAcl = await snapshotAcl('before');
      await prepareServe({ flagDir: root });
      assert.deepEqual(await snapshotAcl('after'), originalAcl);
      const powershell = path.join(
        process.env.SystemRoot ?? '',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      );
      const checkAcl = [
        '$ErrorActionPreference = "Stop"',
        '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
        'foreach ($file in @($env:ATD_AUTH_FIXTURE, $env:ATD_PLUGIN_AUTH_FIXTURE)) {',
        '  $acl = Get-Acl -LiteralPath $file',
        '  $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])',
        '  if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid -or',
        '      $rules[0].AccessControlType -ne "Allow") { throw "Unexpected token ACL" }',
        '}',
      ].join('\n');
      const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', checkAcl], {
        env: {
          ...process.env,
          ATD_AUTH_FIXTURE: paths.tokenFile,
          ATD_PLUGIN_AUTH_FIXTURE: paths.pluginDevTokenFile,
        },
        stdio: ['ignore', 'ignore', 'inherit'],
        windowsHide: true,
      });
      const [code] = (await once(child, 'exit')) as [number | null];
      assert.equal(code, 0);
    } finally {
      await releaseLock(paths);
    }
  },
);

test(
  'Windows extraction sweep clears legacy read-only files and removes junctions without following them',
  { skip: !WINDOWS },
  async (t) => {
    const root = await tempRoot(t);
    const layout = extractionLayout(path.join(root, 'extractions'));
    const entry = path.join(layout.entries, 'a'.repeat(64));
    const staging = path.join(layout.staging, 'b'.repeat(32));
    const outside = path.join(root, 'outside');
    await Promise.all([entry, staging, outside].map((dir) => mkdir(dir, { recursive: true })));
    for (const dir of [entry, staging, outside]) {
      const file = path.join(dir, 'text.txt');
      await writeFile(file, 'fixture');
      await chmod(file, 0o444);
    }
    await symlink(outside, path.join(staging, 'outside'), 'junction');
    try {
      assert.equal(await sweepExtractions(layout, Date.now() + 7_200_000), 1);
      await assert.rejects(lstat(entry), { code: 'ENOENT' });
      await assert.rejects(lstat(staging), { code: 'ENOENT' });
      const kept = await lstat(path.join(outside, 'text.txt'));
      assert.equal(kept.mode & 0o200, 0);
    } finally {
      await chmod(path.join(outside, 'text.txt'), 0o666);
    }
  },
);

test(
  'Windows credential directory pins prevent replacement until the write finishes',
  { skip: !WINDOWS },
  async (t) => {
    const root = await tempRoot(t);
    const original = path.join(root, 'original');
    const moved = path.join(root, 'moved');
    await withWindowsPrivateDirectory(original, async () => {
      await assert.rejects(rename(original, moved));
      await writeFile(path.join(original, 'fixture'), 'private');
    });
    await rename(original, moved);
    assert.equal(await readFile(path.join(moved, 'fixture'), 'utf8'), 'private');
  },
);
