import fs from 'node:fs';
import path from 'node:path';
import { isInside } from './toolchain.js';

interface WindowsRuntimePath {
  path: string;
  /** Volume serial and 64-bit NTFS file ID for each component, including the drive root. */
  identities: readonly (readonly [number, string] | null)[];
}

export interface WindowsRuntimePaths {
  code: WindowsRuntimePath;
  entry: WindowsRuntimePath;
  data: WindowsRuntimePath;
}

function observe(absolute: string, kind: 'code' | 'entry' | 'data'): WindowsRuntimePath {
  const root = path.parse(absolute).root;
  const segments = absolute.slice(root.length).split(path.sep);
  let current = root;
  let missing = false;
  const identities = ['', ...segments].map((segment, index) => {
    current = path.join(current, segment);
    if (missing) return null;
    const stat = fs.lstatSync(path.toNamespacedPath(current), {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (!stat && kind === 'data' && index !== 0) {
      missing = true;
      return null;
    }
    const directory = kind !== 'entry' || index < segments.length;
    if (!(directory ? stat?.isDirectory() : stat?.isFile()) || !stat?.ino) {
      throw new Error(`Windows runtime ${kind} path is missing or redirects at ${current}.`);
    }
    // Node's Windows stat uses the low 32 bits of the volume serial and NTFS's file index.
    return [Number(BigInt.asUintN(32, stat.dev)), BigInt.asUintN(64, stat.ino).toString()] as const;
  });
  return { path: absolute, identities };
}

/** Preserve the store's authorized names and witness the components before handing off to native. */
export function windowsRuntimePaths(
  versionDir: string,
  entry: string,
  dataDir: string,
): WindowsRuntimePaths {
  const code = path.resolve(versionDir);
  const file = path.resolve(code, entry);
  if (file === code || !isInside(file, code)) throw new Error(`${entry} leads outside ${code}.`);
  return {
    code: observe(code, 'code'),
    entry: observe(file, 'entry'),
    data: observe(path.resolve(dataDir), 'data'),
  };
}
