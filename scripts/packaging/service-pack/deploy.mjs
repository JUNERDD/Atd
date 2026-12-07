/**
 * Deploys the built service with pnpm's lockfile-backed production dependency graph.
 * Legacy deploy can rewrite the shared install state and lockfile, so restore their exact
 * contents after the command and reject a deploy that requested a workspace lockfile change.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

async function readIfPresent(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function restoreSnapshot(file, bytes) {
  if (bytes === null) await rm(file, { force: true });
  else await writeFile(file, bytes, { mode: 0o600 });
}

export function runPnpm(args, { cwd, env = process.env }) {
  const options = { cwd, env, stdio: 'inherit', windowsHide: true };
  const windows = process.platform === 'win32';
  // pnpm supplies the underlying executable or JS entrypoint even when PATH contains only a .cmd shim.
  const executable = windows ? env.npm_execpath || 'pnpm.exe' : 'pnpm';
  const isJavaScript = windows && /\.[cm]?js$/i.test(executable);
  const run = spawnSync(
    isJavaScript ? process.execPath : executable,
    isJavaScript ? [executable, ...args] : args,
    options,
  );
  if (run.error) throw run.error;
  if (run.status !== 0)
    throw new Error(`pnpm ${args.join(' ')} exited with ${run.status ?? run.signal}.`);
}

export async function deployService({ repoRoot, packDir, nodeLinker = 'isolated' }) {
  const lockFile = path.join(repoRoot, 'pnpm-lock.yaml');
  const workspaceState = path.join(repoRoot, 'node_modules', '.pnpm-workspace-state-v1.json');
  const lockBefore = await readFile(lockFile);
  const workspaceStateBefore = await readIfPresent(workspaceState);
  await mkdir(path.dirname(packDir), { recursive: true });
  await rm(packDir, { recursive: true, force: true });

  let failure;
  try {
    runPnpm(
      [
        // Renderer-only patches have no target in this production service subset.
        '--config.allow-unused-patches=true',
        '--filter',
        '@atd/agent-service',
        'deploy',
        '--prod',
        '--legacy',
        '--node-linker',
        nodeLinker,
        packDir,
      ],
      { cwd: repoRoot, env: { ...process.env, npm_config_lockfile: 'false' } },
    );
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  const lockAfter = await readIfPresent(lockFile);
  const changed = !lockAfter?.equals(lockBefore);
  await Promise.all([
    restoreSnapshot(workspaceState, workspaceStateBefore),
    changed ? restoreSnapshot(lockFile, lockBefore) : undefined,
  ]);
  if (changed) throw new Error('pnpm deploy mutated pnpm-lock.yaml; restored snapshot.');
  if (failure) throw failure;
}
