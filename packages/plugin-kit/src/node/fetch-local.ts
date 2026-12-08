import { cp, lstat, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FetchLimits } from './installer.js';
import { createBudget } from './limits.js';
import type { FetchedSource } from './fetch.js';
import { createJunction, type DirectoryLink } from './tarball.js';
import { isPathInside, stripWindowsNamespace } from './windows-path.js';

/** Directory names never copied into a revision: VCS metadata and installed dependencies. */
const EXCLUDED = new Set(['.git', 'node_modules']);

/** The warning a fetcher reports for a symlink it did not publish. */
export function droppedLinkWarning(relativePath: string): string {
  const reason =
    process.platform === 'win32'
      ? 'its target is outside the plugin or cannot be represented by a directory junction'
      : 'it points outside the plugin';
  return `Dropped the symlink "${relativePath}" because ${reason}.`;
}

/**
 * Copies `from` into `to` (which must not exist) within `limits` and returns the root-relative
 * POSIX paths of dropped symlinks. On POSIX, relative symlinks staying inside the canonicalized
 * `from` root are copied verbatim; on Windows, in-root directory links (both relative symlinks and
 * absolute NTFS junctions) are materialized as `'junction'` links in `to` while file or escaping
 * links are dropped. Sockets, FIFOs and devices are skipped.
 */
export async function copyTree(
  from: string,
  to: string,
  limits: FetchLimits,
  options?: { windows?: boolean },
): Promise<string[]> {
  const windows = options?.windows ?? process.platform === 'win32';
  const sourceRoot = await realpath(path.resolve(from));
  const budget = createBudget(limits);
  const dropped: string[] = [];
  const junctions: DirectoryLink[] = [];
  await cp(sourceRoot, to, {
    recursive: true,
    verbatimSymlinks: true,
    errorOnExist: true,
    force: false,
    async filter(source) {
      if (source !== sourceRoot && EXCLUDED.has(path.basename(source))) return false;
      const stats = await lstat(source);
      if (stats.isDirectory()) return true;
      if (stats.isSymbolicLink()) {
        const relative = path.relative(sourceRoot, source).split(path.sep).join('/');
        const rawLink = await readlink(source);
        if (windows) {
          const cleanLink = stripWindowsNamespace(rawLink);
          const resolvedLink = path.resolve(path.dirname(source), cleanLink);
          if (!path.isAbsolute(cleanLink) && !isPathInside(resolvedLink, sourceRoot)) {
            dropped.push(relative);
            return false;
          }
          const realTarget = await realpath(resolvedLink).catch(() => null);
          const realParent = await realpath(path.dirname(source)).catch(() => null);
          const relTarget =
            realTarget !== null && isPathInside(realTarget, sourceRoot)
              ? path.relative(sourceRoot, realTarget)
              : '';
          if (
            realTarget === null ||
            realParent === null ||
            relTarget === '' ||
            isPathInside(realParent, realTarget) ||
            relTarget.split(path.sep).some((part) => EXCLUDED.has(part)) ||
            !(await stat(realTarget).catch(() => null))?.isDirectory()
          ) {
            dropped.push(relative);
            return false;
          }
          budget.add(0);
          junctions.push({ path: relative, target: relTarget.split(path.sep).join('/') });
          return false;
        }
        // An absolute target on POSIX names the source location, never the published copy.
        const target = path.resolve(path.dirname(source), rawLink);
        const realTarget = await realpath(target).catch(() => null);
        if (
          path.isAbsolute(rawLink) ||
          !isPathInside(target, sourceRoot) ||
          (realTarget !== null && !isPathInside(realTarget, sourceRoot))
        ) {
          dropped.push(relative);
          return false;
        }
      } else if (!stats.isFile()) return false;
      budget.add(stats.isFile() ? stats.size : 0);
      return true;
    },
  });
  if (junctions.length > 0) {
    const destRoot = await realpath(to);
    for (const link of junctions) {
      if (!(await createJunction(destRoot, link))) dropped.push(link.path);
    }
  }
  return dropped.sort();
}

/** Copies a local plugin directory. The recorded path is the source's real absolute path. */
export async function fetchLocal(
  sourcePath: string,
  tree: string,
  limits: FetchLimits,
): Promise<FetchedSource> {
  let real: string;
  try {
    real = await realpath(path.resolve(sourcePath));
  } catch {
    throw new Error(`The plugin folder "${sourcePath}" does not exist.`);
  }
  if (!(await stat(real)).isDirectory()) {
    throw new Error(`The plugin source "${sourcePath}" is not a folder.`);
  }
  const dropped = await copyTree(real, tree, limits);
  return {
    source: { kind: 'local', path: real },
    resolved: {},
    warnings: dropped.map(droppedLinkWarning),
  };
}
