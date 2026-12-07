import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveWindowsSandboxHelper } from './sandbox-windows.js';
import {
  contentDigest,
  type Entry,
  inventory,
  SourceChanged,
} from './windows-toolchain-copy-files.js';

/** Only the host's installed, resolved toolchain graph may be supplied here. */
export interface WindowsPackageInput {
  source: string;
  imports: ReadonlyMap<string, string>;
}

export interface WindowsToolchainCopy {
  root: string;
  packages: ReadonlyMap<string, string>;
  node?: string;
}

function privateCache(): string {
  const windows = process.platform === 'win32';
  const base = windows ? process.env.LOCALAPPDATA : os.tmpdir();
  if (!base || !path.isAbsolute(base))
    throw new Error('Missing absolute Windows toolchain cache location.');
  const cache = path.join(fs.realpathSync.native(base), 'atd-toolchains-v1');
  if (windows) {
    const result = spawnSync(
      resolveWindowsSandboxHelper(),
      ['storage-private-dir', path.toNamespacedPath(cache)],
      {
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(`Could not secure the Windows toolchain cache (exit ${result.status}).`);
  } else {
    // The graph and publication tests exercise the same copy algorithm in a temporary directory.
    fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(cache);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
      throw new Error('Expected a private toolchain cache.');
    }
  }
  return cache;
}

function install(directory: string, destination: string, entries: Entry[]): void {
  // Directories precede their children in the sorted inventory. Junctions name final targets,
  // including cyclic dependency edges, without ever writing through one.
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.kind === 'dir') {
      fs.mkdirSync(target);
    } else if (entry.kind === 'file') {
      if (path.relative(fs.realpathSync.native(entry.source), entry.source) !== '') {
        throw new SourceChanged();
      }
      const data = fs.readFileSync(entry.source);
      if (contentDigest(data) !== entry.digest) throw new SourceChanged();
      // A newly created stream has an independent NTFS identity and inherits the private DACL.
      // CopyFile would also carry source security attributes on some Windows versions.
      fs.writeFileSync(target, data, { flag: 'wx', mode: entry.mode });
    } else {
      fs.symlinkSync(path.join(destination, entry.target), target, 'junction');
    }
  }
}

function verify(directory: string, entries: Entry[]): void {
  // Inspect the physical tree; never follow a cached junction or read an unexpected path.
  if (!fs.lstatSync(directory).isDirectory())
    throw new Error('Invalid Windows toolchain cache root.');
  const expected = new Map(entries.map((entry) => [entry.name, entry]));
  const pending = [''];
  const invalid = (name: string) => new Error(`Invalid Windows toolchain cache entry: ${name}`);
  for (let relative = pending.pop(); relative !== undefined; relative = pending.pop()) {
    for (const leaf of fs.readdirSync(path.join(directory, relative))) {
      const name = path.join(relative, leaf);
      const entry = expected.get(name);
      const file = path.join(directory, name);
      if (!entry) throw invalid(name);
      expected.delete(name);
      const stat = fs.lstatSync(file);
      if (entry.kind === 'dir' && stat.isDirectory()) pending.push(name);
      else if (entry.kind === 'file' && stat.isFile() && stat.nlink === 1) {
        if (contentDigest(fs.readFileSync(file)) !== entry.digest) throw invalid(name);
      } else if (entry.kind === 'junction' && stat.isSymbolicLink()) {
        const actual = fs.readlinkSync(file);
        if (
          !path.isAbsolute(actual) ||
          path.relative(
            path.toNamespacedPath(path.join(directory, entry.target)),
            path.toNamespacedPath(actual),
          ) !== ''
        ) {
          throw invalid(name);
        }
      } else throw invalid(name);
    }
  }
  if (expected.size > 0) throw new Error('Incomplete Windows toolchain cache entry.');
}

/**
 * A process sees either the entire published snapshot or no snapshot. An interrupted writer's
 * unique scratch directory cannot be mistaken for a fingerprint. Competing writers verify the
 * winner and discard only their own unpublished files.
 */
export function materializeWindowsToolchain(
  packages: readonly WindowsPackageInput[],
  node?: string,
): WindowsToolchainCopy {
  try {
    return snapshot(packages, node);
  } catch (error) {
    // A dev rebuild may have replaced a package during the copy. Retry one fresh inventory.
    if (!(error instanceof SourceChanged)) throw error;
    return snapshot(packages, node);
  }
}

function snapshot(packages: readonly WindowsPackageInput[], node?: string): WindowsToolchainCopy {
  const { entries, packageRoots, fingerprint } = inventory(packages, node);
  const cache = privateCache();
  const root = path.join(cache, fingerprint);
  if (fs.lstatSync(root, { throwIfNoEntry: false })) {
    verify(root, entries);
  } else {
    const scratch = fs.mkdtempSync(path.join(cache, '.building-'));
    try {
      install(scratch, root, entries);
      try {
        fs.renameSync(scratch, root);
      } catch (error) {
        if (!fs.lstatSync(root, { throwIfNoEntry: false })) throw error;
        verify(root, entries);
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  return {
    root,
    packages: new Map([...packageRoots].map(([source, name]) => [source, path.join(root, name)])),
    ...(node !== undefined ? { node: path.join(root, 'node.exe') } : {}),
  };
}
