import path from 'node:path';
import { validateWindowsPath } from '../windows-path.js';

/** A file transfer must identify a file without consulting a working directory or current drive. */
export function isLocalAbsolutePath(value: string, platform: NodeJS.Platform = process.platform) {
  if (value.includes('\0')) return false;
  if (platform !== 'win32') return value.startsWith('/') && !value.startsWith('//');
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/i.test(value)) return false;
  try {
    validateWindowsPath(value);
    return true;
  } catch {
    return false;
  }
}

/** Both paths have been resolved on this host. The root itself is never an upload or download. */
export function isFileInside(file: string, root: string): boolean {
  const relative = path.relative(root, file);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}
