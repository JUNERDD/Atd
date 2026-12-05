import { realpathSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadToolchain, PLUGIN_TYPECHECK } from '@atd/app-kit/node';
import { cliBuild } from './context.js';
import type { Project } from './project.js';

/**
 * `atd plugin types`: the type snapshot editors read, `<project>/.atd/sdk`. It copies, from this
 * Atd's own toolchain, the declarations the plugin check resolves: the plugin and client SDKs with
 * the runtime modules they import, `@atd/agent-contracts` with `@atd/plugin-kit`, typebox,
 * `@types/node` and React's types. Surface packages such as `@atd/ui` are not part of it; the
 * check, which links them, stays the reference. `stamp.json` records the build that wrote it, so
 * `check` can tell when the snapshot belongs to another Atd.
 */

const SDK = 'sdk';
const MODULES = 'node_modules';
const STAMP = 'stamp.json';
/** Folders a snapshot never copies. */
const SKIPPED = new Set(['node_modules', 'test', 'tests', '__tests__', '.git']);

/** Which entries of a package to copy: `rel` is package-relative, with `/` separators. */
type Keep = (rel: string, dir: boolean) => boolean;

const skipped = (rel: string) => SKIPPED.has(path.posix.basename(rel));
/** The SDK sources, the runtime modules they import, and app-kit's manifest. */
const appKit: Keep = (rel, dir) =>
  dir
    ? rel === 'src' || rel === 'runtime' || rel === 'src/sdk' || rel.startsWith('src/sdk/')
    : rel === 'package.json' ||
      rel === 'src/contracts.ts' ||
      (rel.startsWith('src/sdk/') && rel.endsWith('.ts')) ||
      /^runtime\/[^/]+\.mjs$/.test(rel);
/** TypeScript sources and declarations: workspace packages ship one or the other. */
const typeSources: Keep = (rel, dir) =>
  dir
    ? !skipped(rel)
    : rel === 'package.json' || (/\.[cm]?ts$/.test(rel) && !/\.test\.[cm]?ts$/.test(rel));
const declarations: Keep = (rel, dir) =>
  dir ? !skipped(rel) : rel === 'package.json' || /\.d\.[cm]?ts$/.test(rel);

/** The installed package `name` as Node would find it from `fromDir`, real. */
function packageFrom(fromDir: string, name: string): string {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, MODULES, ...name.split('/'));
    try {
      return realpathSync(candidate);
    } catch {
      if (path.dirname(dir) === dir) throw new Error(`${name} is not installed beside ${fromDir}.`);
    }
  }
}

/** Every package of the snapshot: its name, real folder and what of it to copy. */
function snapshotPackages(): [name: string, dir: string, keep: Keep][] {
  const toolchain = loadToolchain();
  const types = toolchain.typePackages;
  const need = (name: string): string => {
    const dir = types[name];
    if (!dir) throw new Error(`The toolchain has no ${name}.`);
    return dir;
  };
  const contracts = need('@atd/agent-contracts');
  const node = need('@types/node');
  const react = need('@types/react');
  return [
    ['@atd/app-kit', toolchain.root, appKit],
    ['@atd/agent-contracts', contracts, typeSources],
    ['@atd/plugin-kit', packageFrom(contracts, '@atd/plugin-kit'), typeSources],
    ['typebox', need('typebox'), declarations],
    ['@types/node', node, declarations],
    ['undici-types', packageFrom(node, 'undici-types'), declarations],
    ['@types/react', react, declarations],
    ['@types/react-dom', need('@types/react-dom'), declarations],
    ['csstype', packageFrom(react, 'csstype'), declarations],
  ];
}

async function copyPackage(from: string, to: string, keep: Keep): Promise<void> {
  await cp(from, to, {
    recursive: true,
    filter: async (file) => {
      const rel = path.relative(from, file).split(path.sep).join('/');
      if (rel === '') return true;
      const stats = await lstat(file);
      if (stats.isDirectory()) return keep(rel, true);
      return stats.isFile() && keep(rel, false);
    },
  });
}

/** The snapshot's paths, relative to the project, as the editor configuration names them. */
const SNAPSHOT = `./.atd/${SDK}`;
const APP_KIT = `${SNAPSHOT}/${MODULES}/@atd/app-kit`;

/**
 * The editor configuration `init` writes once: the check's compiler options and program, with
 * module resolution pointed at the snapshot. Runtime modules are listed because TypeScript leaves
 * JavaScript inside `node_modules` out of a program, as the check does (`typecheckPlugin`).
 */
export function editorTsconfig(): string {
  const { compilerOptions, include, envDeclarations } = PLUGIN_TYPECHECK;
  const config = {
    compilerOptions: {
      ...compilerOptions,
      typeRoots: [`${SNAPSHOT}/${MODULES}/@types`],
      paths: {
        '@atd/app-kit/plugin': [`${APP_KIT}/src/sdk/plugin/index.ts`],
        '@atd/app-kit/client': [`${APP_KIT}/src/sdk/client/index.ts`],
        '*': [`${SNAPSHOT}/${MODULES}/*`, `${SNAPSHOT}/${MODULES}/@types/*`],
      },
    },
    include: [
      ...include
        .filter((entry) => entry !== envDeclarations.file)
        .map((entry) => `plugin/${entry}`),
      `${SNAPSHOT}/${envDeclarations.file}`,
      `${APP_KIT}/runtime/*.mjs`,
    ],
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** Rewrites `<project>/.atd/sdk` from this Atd's toolchain; answers its size in bytes. */
export async function writeSnapshot(project: Project): Promise<{ dir: string; bytes: number }> {
  const target = path.join(project.state, SDK);
  const next = `${target}.next`;
  await rm(next, { recursive: true, force: true });
  await mkdir(path.join(next, MODULES), { recursive: true });
  for (const [name, dir, keep] of snapshotPackages())
    await copyPackage(dir, path.join(next, MODULES, ...name.split('/')), keep);
  const { envDeclarations } = PLUGIN_TYPECHECK;
  await writeFile(path.join(next, envDeclarations.file), envDeclarations.text);
  const { stamp } = await cliBuild();
  await writeFile(path.join(next, STAMP), `${JSON.stringify({ version: 1, build: stamp })}\n`);
  await rm(target, { recursive: true, force: true });
  await rename(next, target);
  return { dir: target, bytes: await sizeOf(target) };
}

async function sizeOf(dir: string): Promise<number> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  let bytes = 0;
  for (const entry of entries)
    if (entry.isFile()) bytes += (await lstat(path.join(entry.parentPath, entry.name))).size;
  return bytes;
}

/**
 * A note for `check` when the snapshot is missing or another Atd build wrote it; null when it
 * matches this CLI.
 */
export async function snapshotNote(project: Project): Promise<string | null> {
  const { stamp } = await cliBuild();
  const text = await readFile(path.join(project.state, SDK, STAMP), 'utf8').catch(() => null);
  if (text === null)
    return 'No type snapshot in .atd/sdk; `atd plugin types` writes one for editors.';
  let build: unknown;
  try {
    build = (JSON.parse(text) as { build?: unknown }).build;
  } catch {
    build = undefined;
  }
  return build === stamp
    ? null
    : 'The type snapshot in .atd/sdk is from another Atd build; run `atd plugin types` to refresh it.';
}
