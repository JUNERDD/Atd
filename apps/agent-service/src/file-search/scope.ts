import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Where file search may offer and attach files from. The native index decides what is searchable
 * (`crates/file-index`: hidden folders, ignore files, formats); the service re-applies none of
 * that and only keeps out what must never be offered, whatever the index holds: anything outside
 * home and the cloud roots, the OS-owned folder inside home, and the service's own data dir
 * (its token, ledger, resources and the index itself). Attach checks each resolved path again.
 */
export interface SearchScope {
  readonly platform: NodeJS.Platform;
  /** Home with links resolved, so it compares directly against resolved file paths. */
  readonly home: string;
  /** Resolved iCloud Drive folder when it exists (macOS only); searched as its own root. */
  readonly iCloud: string | null;
  /** Resolved Windows OneDrive folders whose locations are outside home. */
  readonly oneDrive: readonly CloudRoot[];
  /** The service data dir with links resolved. */
  readonly dataDir: string;
}

interface CloudRoot {
  readonly folder: string;
  readonly label: string;
}

/** The folders a scope is resolved from. */
export interface ScopeRoots {
  home: string;
  platform: NodeJS.Platform;
  dataDir: string;
}

/** The home-level folder that holds OS and application data rather than the user's files. */
const SYSTEM_FOLDERS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'library',
  win32: 'appdata',
};

/** Shown in place of iCloud Drive's real path, which sits inside the excluded Library folder. */
const ICLOUD_LABEL = 'iCloud Drive';
const ONEDRIVE_FOLDERS = [
  ['OneDrive', 'OneDrive'],
  ['OneDriveCommercial', 'OneDrive Commercial'],
] as const;

export async function resolveSearchScope({
  home,
  platform,
  dataDir,
}: ScopeRoots): Promise<SearchScope> {
  // The fs errors would carry absolute paths to the client.
  const resolved = await realpath(home).catch(() => {
    throw new Error('The home folder could not be read.');
  });
  const data = await realpath(dataDir).catch(() => {
    throw new Error('The service data folder could not be read.');
  });
  const iCloud =
    platform === 'darwin'
      ? await realpath(
          path.join(resolved, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'),
        ).catch(() => null)
      : null;
  const oneDrive = platform === 'win32' ? await resolveOneDrive(resolved) : [];
  return { platform, home: resolved, iCloud, oneDrive, dataDir: data };
}

/**
 * The home-relative parent folder ('' for home itself), or a folder under a cloud root's label.
 * This is the only form of a path that leaves the service.
 */
export function offeredLocation(scope: SearchScope, filePath: string): string | null {
  if (segmentsBelow(scope.dataDir, filePath)) return null;
  // iCloud Drive first: its real path is inside home's OS-owned Library folder.
  const inICloud = scope.iCloud === null ? null : segmentsBelow(scope.iCloud, filePath);
  if (inICloud) return [ICLOUD_LABEL, ...inICloud.slice(0, -1)].join(path.sep);
  for (const root of scope.oneDrive) {
    const inOneDrive = authorizedSegmentsBelow(root.folder, filePath);
    if (inOneDrive) return [root.label, ...inOneDrive.slice(0, -1)].join('/');
  }
  const inHome = authorizedSegmentsBelow(scope.home, filePath);
  if (!inHome) return null;
  const folders = inHome.slice(0, -1);
  if (folders[0]?.toLowerCase() === SYSTEM_FOLDERS[scope.platform]) return null;
  return folders.join('/');
}

function authorizedSegmentsBelow(root: string, filePath: string): string[] | null {
  const segments = segmentsBelow(root, filePath);
  if (segments === null || process.platform !== 'win32') return segments;
  // The paths are canonical. Windows path.relative folds case, even when NTFS distinguishes
  // two directory names. Require exact component spelling for authorization.
  const base = driveRelative(root).replace(/\\+$/, '');
  return !base || driveRelative(filePath).startsWith(`${base}\\`) ? segments : null;
}

function driveRelative(absolute: string): string {
  const normalized = path.normalize(absolute);
  return normalized.slice(path.parse(normalized).root.length);
}

async function resolveOneDrive(home: string): Promise<CloudRoot[]> {
  const roots: CloudRoot[] = [];
  for (const [name, label] of ONEDRIVE_FOLDERS) {
    const configured = process.env[name];
    if (!configured || !path.isAbsolute(configured)) continue;
    const folder = await realpath(configured).catch(() => null);
    if (folder === null || contains(home, folder) || contains(folder, home)) continue;
    if (roots.some((root) => contains(root.folder, folder))) continue;
    const directory = await stat(folder).then(
      (info) => info.isDirectory(),
      () => false,
    );
    if (!directory) continue;
    // The native engine also keeps the broader root when two configured folders overlap.
    const nested = roots.findIndex((root) => contains(folder, root.folder));
    if (nested >= 0) roots.splice(nested, 1);
    roots.push({ folder, label });
  }
  return roots;
}

function contains(root: string, target: string): boolean {
  return path.relative(root, target) === '' || segmentsBelow(root, target) !== null;
}

/** The path's segments below `root`, file name last; null when it is not inside `root`. */
function segmentsBelow(root: string, filePath: string): string[] | null {
  const relative = path.relative(root, filePath);
  if (!relative || path.isAbsolute(relative)) return null;
  const segments = relative.split(path.sep);
  return segments[0] === '..' ? null : segments;
}
