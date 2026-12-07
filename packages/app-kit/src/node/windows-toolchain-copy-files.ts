import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WindowsPackageInput } from './windows-toolchain-copy.js';

export class SourceChanged extends Error {
  constructor() {
    super('A Windows toolchain source changed during publication.');
  }
}

export type Entry =
  | { name: string; kind: 'dir' }
  | { name: string; kind: 'file'; source: string; digest: string; mode: number }
  | { name: string; kind: 'junction'; target: string };

export interface Inventory {
  entries: Entry[];
  packageRoots: Map<string, string>;
  fingerprint: string;
}

// Only the workspace package surfaces used by the compiler, resolver and builder. In particular,
// a developer's local files and test fixtures beside these directories are never sandbox inputs.
const WORKSPACE_CONTENT: Record<string, readonly string[]> = {
  '@atd/app-kit': ['builder', 'runtime', 'src', 'types', 'vendor'],
  '@atd/ui': ['src'],
  '@atd/agent-contracts': ['src', 'dist'],
  '@atd/plugin-kit': ['src', 'dist'],
};

function selectedRoots(source: string): readonly string[] | undefined {
  const manifest = path.join(source, 'package.json');
  const stat = fs.lstatSync(manifest, { throwIfNoEntry: false });
  if (!stat) return undefined; // Standalone bootstrap directory.
  if (!stat.isFile()) throw new Error('Expected a regular toolchain package manifest.');
  const json: unknown = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const name: unknown = json && typeof json === 'object' ? Reflect.get(json, 'name') : undefined;
  return typeof name === 'string' && Object.hasOwn(WORKSPACE_CONTENT, name)
    ? WORKSPACE_CONTENT[name]
    : undefined;
}

function safeComponent(name: string): void {
  // These names alias other NTFS objects or cannot be represented as package entries on Windows.
  if (
    !name ||
    /[<>:"/\\|?*]/u.test(name) ||
    Buffer.from(name).some((byte) => byte < 32) ||
    /[. ]$/u.test(name) ||
    /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)
  )
    throw new Error(`Invalid Windows toolchain path component: ${name}`);
}

function importParts(specifier: string): string[] {
  const parts = specifier.split('/');
  if (
    (specifier.startsWith('@') ? parts.length !== 2 : parts.length !== 1) ||
    parts.some((part) => part.startsWith('.') || part === 'node_modules')
  ) {
    throw new Error(`Invalid Windows toolchain import: ${specifier}`);
  }
  for (const part of parts) safeComponent(part);
  return parts;
}

function relativeTo(file: string, root: string): string | undefined {
  const relative = path.relative(root, file);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
    ? undefined
    : relative;
}

function real(file: string): string {
  if (!path.isAbsolute(file))
    throw new Error('The Windows toolchain requires real absolute paths.');
  return fs.realpathSync.native(file);
}

export function contentDigest(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function inventory(packages: readonly WindowsPackageInput[], node?: string): Inventory {
  if (!packages.length && !node) throw new Error('The Windows toolchain has no inputs.');
  const packageRoots = new Map<string, string>();
  const sources = [...packages].sort((a, b) =>
    Buffer.from(a.source).compare(Buffer.from(b.source)),
  );
  for (const [index, { source }] of sources.entries()) {
    if (packageRoots.has(source) || path.relative(real(source), source) !== '') {
      throw new Error('Expected distinct real package directories for the Windows toolchain.');
    }
    packageRoots.set(source, `p${index}`);
  }
  const longestFirst = [...packageRoots].sort(([a], [b]) => b.length - a.length);
  const mapped = (file: string) => {
    for (const [source, destination] of longestFirst) {
      const relative = relativeTo(file, source);
      if (relative !== undefined) return path.join(destination, relative);
    }
    throw new Error(`A toolchain link leaves the resolved package graph: ${file}`);
  };
  const entries = new Map<string, Entry>();
  const deferred: { name: string; target: string }[] = [];
  const add = (entry: Entry) => {
    const existing = entries.get(entry.name);
    if (existing && (existing.kind !== 'dir' || entry.kind !== 'dir')) {
      throw new Error(`Duplicate Windows toolchain entry: ${entry.name}`);
    }
    entries.set(entry.name, entry);
  };
  const addFile = (source: string, name: string) => {
    if (path.relative(real(source), source) !== '') throw new SourceChanged();
    const stat = fs.lstatSync(source);
    if (!stat.isFile()) throw new Error(`Expected a regular toolchain file: ${source}`);
    add({
      kind: 'file',
      name,
      source,
      digest: contentDigest(fs.readFileSync(source)),
      mode: stat.mode & 0o777,
    });
  };
  function collect(directory: string, destination: string, roots?: readonly string[]) {
    add({ kind: 'dir', name: destination });
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const { name } = entry;
      // Published files are the source of truth. npm's own builtin configuration is "npmrc".
      if (name.startsWith('.') || name === 'node_modules') continue;
      if (roots && name !== 'package.json' && !roots.includes(name)) continue;
      safeComponent(name);
      const source = path.join(directory, name);
      const copy = path.join(destination, name);
      if (entry.isSymbolicLink()) deferred.push({ name: copy, target: mapped(real(source)) });
      else if (entry.isDirectory()) collect(source, copy);
      else addFile(source, copy);
    }
  }
  for (const input of sources) {
    const destination = mapped(input.source);
    collect(input.source, destination, selectedRoots(input.source));
    for (const [name, dependency] of input.imports) {
      const target = packageRoots.get(dependency);
      if (!target) throw new Error(`Unresolved Windows toolchain package: ${name}`);
      const parts = importParts(name);
      const modules = path.join(destination, 'node_modules');
      add({ name: modules, kind: 'dir' });
      if (parts.length === 2) add({ name: path.join(modules, parts[0]!), kind: 'dir' });
      deferred.push({ name: path.join(modules, ...parts), target });
    }
  }
  for (const { name, target } of deferred) {
    const original = entries.get(target);
    if (!original)
      throw new Error(`A toolchain link points to unpublished package content: ${name}`);
    if (original.kind === 'file') add({ ...original, name });
    else if (original.kind === 'dir') add({ name, kind: 'junction', target });
    else throw new Error(`Unexpected package link target: ${target}`);
  }
  if (node !== undefined) addFile(real(node), 'node.exe');

  const ordered = [...entries.values()].sort((a, b) =>
    Buffer.from(a.name).compare(Buffer.from(b.name)),
  );
  const hash = createHash('sha256').update('atd-toolchain-copy-v1\0');
  for (const entry of ordered) {
    const payload =
      entry.kind === 'file'
        ? [entry.digest, entry.mode]
        : entry.kind === 'junction'
          ? [entry.target]
          : [];
    hash.update(JSON.stringify([entry.name, entry.kind, ...payload])).update('\n');
  }
  return { entries: ordered, packageRoots, fingerprint: hash.digest('hex') };
}
