import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { PackSync, type WriteEntry } from 'tar';

export interface PackedPluginTarball {
  data: Buffer;
  bytes: number;
  sha256: string;
  sha256Prefix: string;
  integrity: string;
  tarballPath: string;
  files: string[];
}

const EPOCH = new Date(0);
const GZIP_MTIME_OFFSET = 4;
const GZIP_OS_OFFSET = 9;
const GZIP_OS_UNIX = 3;

function collectBundleFiles(bundleDir: string, prefix = ''): string[] {
  const dir = prefix ? join(bundleDir, prefix) : bundleDir;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = join(bundleDir, relative);
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Plugin bundle must not contain symbolic links (${relative}).`);
    }
    if (stat.isDirectory()) {
      files.push(...collectBundleFiles(bundleDir, relative));
    } else if (stat.isFile()) {
      files.push(relative);
    } else {
      throw new Error(`Plugin bundle contains unsupported file type (${relative}).`);
    }
  }
  return files;
}

/**
 * Packs `bundleDir` into a deterministic `.tgz` archive matching npm tarball layout
 * (`package/<relative-posix-path>`), so `@atd/plugin-kit`'s `extractTarball(..., strip: 1)`
 * extracts it cleanly and macOS and Linux emit byte-identical archives and hashes.
 */
export function packPluginBundle(id: string, bundleDir: string): PackedPluginTarball {
  const files = collectBundleFiles(bundleDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (files.length === 0) {
    throw new Error(`Plugin "${id}" bundle directory has no files to pack.`);
  }

  const chunks: Buffer[] = [];
  const packer = new PackSync({
    cwd: bundleDir,
    prefix: 'package',
    portable: true,
    gzip: false,
    mtime: EPOCH,
    onWriteEntry(entry: WriteEntry) {
      if (entry.stat) entry.stat.mode = 0o100644;
      entry.mtime = EPOCH;
      if (entry.header) {
        entry.header.mode = 0o644;
        entry.header.mtime = EPOCH;
        entry.header.uid = 0;
        entry.header.gid = 0;
        entry.header.uname = '';
        entry.header.gname = '';
        delete entry.header.atime;
        delete entry.header.ctime;
      }
    },
  });
  packer.on('data', (chunk: Buffer | Uint8Array) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  for (const file of files) {
    packer.add(file);
  }
  packer.end();

  const tarBuffer = Buffer.concat(chunks);
  const tgz = Buffer.from(gzipSync(tarBuffer, { level: 9 }));
  // Normalize gzip header mtime (bytes 4-7) and OS byte (byte 9 = Unix) for cross-platform hashes.
  tgz.writeUInt32LE(0, GZIP_MTIME_OFFSET);
  tgz[GZIP_OS_OFFSET] = GZIP_OS_UNIX;

  const sha256 = createHash('sha256').update(tgz).digest('hex');
  const sha256Prefix = sha256.slice(0, 16);
  const integrity = `sha512-${createHash('sha512').update(tgz).digest('base64')}`;
  return {
    data: tgz,
    bytes: tgz.byteLength,
    sha256,
    sha256Prefix,
    integrity,
    tarballPath: `/plugins/packages/${id}-${sha256Prefix}.tgz`,
    files,
  };
}
