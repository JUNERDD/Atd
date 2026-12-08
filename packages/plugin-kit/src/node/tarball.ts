import { mkdir, realpath, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { extract, type ReadEntry } from 'tar';
import type { FetchLimits } from './installer.js';
import { createBudget, FetchLimitError } from './limits.js';
import { isPathInside, isValidWindowsSegment } from './windows-path.js';

/** Downloads a response body, refusing to buffer more than `maxBytes`. */
export async function readCapped(
  response: Response,
  maxBytes: number,
  label = 'tarball',
): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FetchLimitError(`The ${label} is larger than ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** The entry path after tar strips the leading `package/` directory ('' when fully stripped). */
function stripFirst(entryPath: string): string {
  return entryPath.replace(/^\.\//, '').split('/').slice(1).join('/');
}

function escapes(target: string): boolean {
  return path.posix.isAbsolute(target) || target === '..' || target.startsWith('../');
}

export interface DirectoryLink {
  path: string;
  target: string;
}

function validWindowsArchivePath(value: string, allowParent = false): boolean {
  if (value.includes('\\')) return false;
  const trimmed = value.replace(/\/+$/, '');
  if (trimmed === '') return false;
  for (const segment of trimmed.split('/')) {
    if (allowParent && (segment === '.' || segment === '..')) continue;
    if (!isValidWindowsSegment(segment)) return false;
  }
  return true;
}

const JUNCTION_REFUSALS = new Set(['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EEXIST', 'EINVAL']);

/** The native junction needs an absolute target. Validate both final paths before creating it. */
export async function createJunction(root: string, link: DirectoryLink): Promise<boolean> {
  try {
    const file = path.join(root, link.path);
    const target = await realpath(path.join(root, link.target));
    const parent = await realpath(path.dirname(file));
    if (
      !isPathInside(parent, root) ||
      !isPathInside(target, root) ||
      isPathInside(parent, target) ||
      !(await stat(target)).isDirectory()
    )
      return false;
    await symlink(target, path.join(parent, path.basename(file)), 'junction');
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && JUNCTION_REFUSALS.has(String(error.code)))
      return false;
    throw error;
  }
}

/**
 * Extracts a tarball into `tree`, stripping the leading directory, and returns the paths of
 * dropped links. Files, directories and links that stay inside the root are extracted; links
 * pointing outside are dropped; any other entry type rejects the whole package.
 */
export async function extractTarball(
  file: string,
  tree: string,
  limits: FetchLimits,
): Promise<string[]> {
  const budget = createBudget(limits);
  const dropped: string[] = [];
  const junctions: DirectoryLink[] = [];
  const windows = process.platform === 'win32';
  let failure: Error | undefined;
  await mkdir(tree, { recursive: true });
  await extract({
    file,
    cwd: tree,
    strip: 1,
    strict: true,
    preserveOwner: false,
    filter(entryPath, entry) {
      if (failure !== undefined) return false;
      const readEntry = entry as ReadEntry;
      const stripped = stripFirst(entryPath);
      try {
        // An if-chain rather than a switch: tar has many entry types and every unlisted one is refused.
        const { type } = readEntry;
        if (type === 'Directory') {
          if (windows && stripped !== '' && !validWindowsArchivePath(stripped)) {
            throw new Error(`The tarball contains an invalid Windows path: "${stripped}".`);
          }
          return true;
        }
        if (type === 'File' || type === 'OldFile' || type === 'ContiguousFile') {
          if (windows && !validWindowsArchivePath(stripped)) {
            throw new Error(`The tarball contains an invalid Windows path: "${stripped}".`);
          }
          budget.add(readEntry.size);
          return true;
        }
        if (type === 'SymbolicLink') {
          const link = readEntry.linkpath ?? '';
          const target = path.posix.normalize(path.posix.join(path.posix.dirname(stripped), link));
          if (
            path.posix.isAbsolute(link) ||
            escapes(target) ||
            (windows &&
              (!validWindowsArchivePath(stripped) ||
                !validWindowsArchivePath(link, true) ||
                !validWindowsArchivePath(target)))
          ) {
            dropped.push(stripped);
            return false;
          }
          budget.add(0);
          if (!windows) return true;
          // Defer until all files are present, including directories later in the archive.
          junctions.push({ path: stripped, target });
          return false;
        }
        if (type === 'Link') {
          const target = path.posix.normalize(stripFirst(readEntry.linkpath ?? ''));
          if (
            escapes(target) ||
            (windows && (!validWindowsArchivePath(stripped) || !validWindowsArchivePath(target)))
          ) {
            dropped.push(stripped);
            return false;
          }
          budget.add(0);
          return true;
        }
        throw new Error(`The tarball contains an unsupported ${type} entry.`);
      } catch (error) {
        failure = error as Error;
        return false;
      }
    },
  });
  if (failure !== undefined) throw failure;
  if (junctions.length > 0) {
    const root = await realpath(tree);
    for (const link of junctions) {
      if (!(await createJunction(root, link))) dropped.push(link.path);
    }
  }
  return dropped.sort();
}
