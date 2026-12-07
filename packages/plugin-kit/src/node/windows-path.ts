import path from 'node:path';
import { containedRelativePath } from '../windows-path.js';

export * from '../windows-path.js';

/** Relative path from `root` to `file` when `file` is `root` or lies inside it. */
export function relativePathInside(file: string, root: string): string | undefined {
  const relative = path.relative(root, file);
  return containedRelativePath(relative, path.sep, path.isAbsolute(relative));
}

/** True when `file` is `root` or lies inside it. */
export function isPathInside(file: string, root: string): boolean {
  return relativePathInside(file, root) !== undefined;
}
