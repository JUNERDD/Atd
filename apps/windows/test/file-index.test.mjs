import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const probe = fileURLToPath(new URL('./file-index-probe.mjs', import.meta.url));

test('the native addon tracks bursts and reconciles changes across processes', async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'atd-index-'));
  const home = path.join(fixture, 'home');
  try {
    await mkdir(home);
    await exec(process.execPath, [probe, fixture, 'watch'], { timeout: 120_000 });
    await rename(path.join(home, '原名.md'), path.join(home, '离线改名.md'));
    await rm(path.join(home, '删除.md'));
    await writeFile(path.join(home, '离线新增.md'), 'new');
    await exec(process.execPath, [probe, fixture, 'reopen'], { timeout: 120_000 });
  } finally {
    // The driver processes have exited and released their mapped index files on Windows.
    await rm(fixture, { recursive: true, force: true });
  }
});
