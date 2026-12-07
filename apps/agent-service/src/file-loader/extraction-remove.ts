import { chmod, lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

/** Legacy files may carry FILE_ATTRIBUTE_READONLY. Follow neither symlinks nor junctions. */
async function clearReadOnly(file: string): Promise<void> {
  try {
    const info = await lstat(file);
    if (info.isDirectory()) {
      for (const name of await readdir(file)) await clearReadOnly(path.join(file, name));
    } else if (info.isFile() && (info.mode & 0o200) === 0) {
      await chmod(file, 0o666);
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}

export async function removeExtractionPath(file: string, recursive = false): Promise<void> {
  if (process.platform === 'win32') await clearReadOnly(file);
  await rm(file, { force: true, recursive });
}
