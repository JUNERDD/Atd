import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { containedRelativePath } from '@atd/agent-contracts';
import { materializeWindowsToolchain } from './windows-toolchain-copy.js';
import { collectInstalledPackages, mappedToolchain } from './windows-toolchain.js';

/**
 * Where app-kit and the fixed toolchain live on disk, resolved once from app-kit's own
 * `package.json`. Every path is a realpath: pnpm links, macOS `/var` → `/private/var`, and the
 * sandbox profiles and `--allow-fs-read` flags all compare real paths.
 */

/** Bare packages app page code may import (plus `@atd/app-kit/client`). */
export const WEB_PACKAGES = [
  'react',
  'react-dom',
  '@atd/ui',
  'lucide-react',
  'motion',
  '@tanstack/react-query',
  'typebox',
  'tailwindcss',
] as const;
/** Bare packages app backend code may import (plus `@atd/app-kit/server` and `node:` builtins). */
export const SERVER_PACKAGES = ['typebox'] as const;
/**
 * The plugin starter (`template-plugin/`): `plugin.json` with a `best.atd` runtime entry and one
 * runtime command, and `runtime/index.ts`, whose `definePlugin` serves it. Shipped with this
 * package, so the repository and the Release service pack copy the same files.
 */
export const PLUGIN_TEMPLATE_DIR = fileURLToPath(new URL('../../template-plugin', import.meta.url));
/**
 * Packages Atd provides, one copy each per bundle: an app imports them without declaring them,
 * and a package from its dependency tree that imports one gets Atd's copy (one React per page).
 */
export const PROVIDED_PACKAGES: readonly string[] = WEB_PACKAGES;
/** Packages (and `@scope/*` scopes) that make up the app build itself; apps cannot declare them. */
export const TOOLCHAIN_PACKAGES = [
  'vite',
  '@vitejs/*',
  '@tailwindcss/*',
  'typescript',
  'npm',
  '@types/node',
  '@types/react',
  '@types/react-dom',
] as const;
/** The React packages a dependency tree pins as root peers at the toolchain's versions. */
const PEER_PINNED = ['react', 'react-dom', '@types/react', '@types/react-dom'] as const;

/** An exact import specifier the builder pins to a toolchain file. */
export interface ModuleAlias {
  specifier: string;
  file: string;
}

export interface Toolchain {
  /** The app-kit package directory. */
  root: string;
  packageJson: string;
  runtimeDir: string;
  builderScript: string;
  /**
   * Directories holding the toolchain's code and its dependency closure (the pnpm store, or the
   * hoisted `node_modules`, and workspace packages such as `@atd/ui`): what the builder and `tsc`
   * may read, and where bundled modules may come from.
   */
  readRoots: string[];
  /**
   * Specifiers resolved to fixed files. Tailwind resolves CSS `@import`s with a resolver that
   * skips plugin `resolveId` hooks but honors `resolve.alias`, so CSS-reachable packages are pinned
   * here; the SDK entries are pinned so app code reaches only the side it runs on.
   */
  cssAliases: ModuleAlias[];
  /** The SDK entries: pages and surfaces, app backends, plugin runtimes. */
  sdk: { client: string; server: string; plugin: string };
  /** The native TypeScript compiler binary. */
  tsc: string;
  /** Packages an app typecheck sees in its `node_modules`, by name. */
  typePackages: Record<string, string>;
  /**
   * npm, an exact app-kit dependency, which installs the packages an app declares: its package
   * directory, its CLI script (run with the service's Node) and its version.
   */
  npm: { dir: string; cli: string; version: string };
  /** The exact versions of `PEER_PINNED` installed here, which every dependency tree pins. */
  peerPins: Record<string, string>;
}

const PNPM_STORE = `${path.sep}node_modules${path.sep}.pnpm${path.sep}`;
const NODE_MODULES = `${path.sep}node_modules${path.sep}`;

export function realpath(file: string): string {
  return fs.realpathSync.native(file);
}

/** Relative path from `root` to `file` when `file` is `root` or lies inside it. */
export function relativeInside(file: string, root: string): string | undefined {
  const relative = path.relative(root, file);
  return containedRelativePath(relative, path.sep, path.isAbsolute(relative));
}

/** True when `file` is `root` or lies inside it. */
export function isInside(file: string, root: string): boolean {
  return relativeInside(file, root) !== undefined;
}

/** The directory a dependency's whole closure lives under, for a dependency's real directory. */
function closureRoot(dir: string): string {
  const store = dir.indexOf(PNPM_STORE);
  if (store >= 0) return dir.slice(0, store + PNPM_STORE.length - 1);
  const hoisted = dir.lastIndexOf(NODE_MODULES);
  return hoisted >= 0 ? dir.slice(0, hoisted + NODE_MODULES.length - 1) : dir;
}

/** `roots` without duplicates and without entries inside another entry. */
function outermost(roots: string[]): string[] {
  const unique = [...new Set(roots)].sort((a, b) => a.length - b.length);
  return unique.filter(
    (root, index) => !unique.slice(0, index).some((outer) => isInside(root, outer)),
  );
}

function readJson(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object.`);
  }
  return Object.fromEntries(Object.entries(parsed));
}

/** The CSS entry of a package: its `exports["."].style`, else its `style` field. */
function styleEntry(packageDir: string): string {
  const pkg = readJson(path.join(packageDir, 'package.json'));
  const dot: unknown =
    pkg.exports !== null && typeof pkg.exports === 'object' ? Reflect.get(pkg.exports, '.') : null;
  const style: unknown =
    dot !== null && typeof dot === 'object' ? Reflect.get(dot, 'style') : pkg.style;
  if (typeof style !== 'string') throw new Error(`${packageDir} has no CSS entry.`);
  return path.join(packageDir, style);
}

/**
 * The real directory of package `name` as Node would find it from `fromDir`: the nearest
 * `node_modules/<name>` up the tree (works for packages whose `exports` hide `package.json`).
 */
export function findPackageDir(name: string, fromDir: string): string | undefined {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return realpath(candidate);
    if (path.dirname(dir) === dir) return undefined;
  }
}

function packageDir(name: string, fromDir: string): string {
  const directory = findPackageDir(name, fromDir);
  if (directory === undefined) throw new Error(`Cannot find ${name} from ${fromDir}.`);
  return directory;
}

function dependencyNames(packageDirectory: string): string[] {
  const dependencies = readJson(path.join(packageDirectory, 'package.json')).dependencies;
  return dependencies !== null && typeof dependencies === 'object' ? Object.keys(dependencies) : [];
}

/**
 * The closure roots of `root`'s dependencies. A store or hoisted `node_modules` root covers the
 * packages inside it; a workspace package (linked from outside any `node_modules`) is its own
 * root, and its dependencies are followed in turn (`@atd/agent-contracts` → `@atd/plugin-kit`).
 */
function dependencyRoots(root: string): string[] {
  const roots = new Set<string>();
  const pending = [root];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const name of dependencyNames(dir)) {
      const found = packageDir(name, dir);
      const closure = closureRoot(found);
      if (roots.has(closure)) continue;
      roots.add(closure);
      if (closure === found) pending.push(found);
    }
  }
  return [...roots];
}

let cached: Toolchain | null = null;

/** The toolchain of this app-kit install; resolved once per process. */
export function loadToolchain(): Toolchain {
  if (cached) return cached;
  const root = realpath(fileURLToPath(new URL('../..', import.meta.url)));
  const packageJson = path.join(root, 'package.json');
  const require = createRequire(packageJson);
  const dependencyDir = (name: string) => packageDir(name, root);
  const ui = dependencyDir('@atd/ui');

  const typescript = dependencyDir('typescript');
  const platformCompiler = createRequire(path.join(typescript, 'package.json')).resolve(
    `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
  );

  const tscName = process.platform === 'win32' ? 'tsc.exe' : 'tsc';
  const typePackageNames = [
    ...WEB_PACKAGES,
    '@atd/agent-contracts',
    '@types/node',
    '@types/react',
    '@types/react-dom',
  ];
  const version = (dir: string) => {
    const value = readJson(path.join(dir, 'package.json')).version;
    if (typeof value !== 'string') throw new Error(`${dir} has no version.`);
    return value;
  };
  const npm = dependencyDir('npm');
  cached = {
    root,
    packageJson,
    runtimeDir: path.join(root, 'runtime'),
    builderScript: path.join(root, 'builder', 'build.mjs'),
    readRoots: outermost([root, ...dependencyRoots(root)]),
    cssAliases: [
      { specifier: '@atd/ui/styles.css', file: realpath(require.resolve('@atd/ui/styles.css')) },
      { specifier: 'tailwindcss', file: realpath(styleEntry(dependencyDir('tailwindcss'))) },
      {
        specifier: 'tw-animate-css',
        file: realpath(styleEntry(packageDir('tw-animate-css', ui))),
      },
      { specifier: 'shadcn/tailwind.css', file: path.join(root, 'vendor', 'shadcn-tailwind.css') },
    ],
    sdk: {
      client: path.join(root, 'src', 'sdk', 'client', 'index.ts'),
      server: path.join(root, 'src', 'sdk', 'server', 'index.ts'),
      plugin: path.join(root, 'src', 'sdk', 'plugin', 'index.ts'),
    },
    tsc: realpath(path.join(path.dirname(platformCompiler), 'lib', tscName)),
    typePackages: {
      ...Object.fromEntries(typePackageNames.map((name) => [name, dependencyDir(name)])),
      '@atd/app-kit': root,
    },
    npm: { dir: npm, cli: path.join(npm, 'bin', 'npm-cli.js'), version: version(npm) },
    peerPins: Object.fromEntries(PEER_PINNED.map((name) => [name, version(dependencyDir(name))])),
  };
  return cached;
}

let windowsToolchain: Toolchain | undefined;
let windowsRuntime: string | undefined;
let windowsNpm: SandboxNpm | undefined;
const windowsNode = new Map<string, string>();

/** The sandbox reads private physical copies of the dependencies it uses on NTFS. */
export function loadSandboxToolchain(): Toolchain {
  const toolchain = loadToolchain();
  if (process.platform !== 'win32') return toolchain;
  if (windowsToolchain) return windowsToolchain;
  const packages = collectInstalledPackages(toolchain.root, readJson, findPackageDir, ['npm']);
  const copy = materializeWindowsToolchain(packages);
  windowsToolchain = mappedToolchain(toolchain, copy);
  return windowsToolchain;
}

/** Runtime-only launches need the bootstrap modules, without copying the compiler and builder. */
export function runtimeToolchainDir(): string {
  const source = loadToolchain().runtimeDir;
  if (process.platform !== 'win32') return source;
  if (windowsRuntime) return windowsRuntime;
  const copy = materializeWindowsToolchain([{ source, imports: new Map() }]);
  const runtime = copy.packages.get(source);
  if (!runtime) throw new Error('The Windows sandbox runtime could not be prepared.');
  windowsRuntime = runtime;
  return runtime;
}

type SandboxNpm = Toolchain['npm'] & { readRoot: string };

/** npm's shipped dependency closure; it does not need access to the builder and SDK packages. */
export function loadSandboxNpm(): SandboxNpm {
  const npm = loadToolchain().npm;
  if (process.platform !== 'win32') return { ...npm, readRoot: npm.dir };
  if (windowsNpm) return windowsNpm;
  const packages = collectInstalledPackages(npm.dir, readJson, findPackageDir);
  const copy = materializeWindowsToolchain(packages);
  const dir = copy.packages.get(npm.dir);
  if (!dir) throw new Error('The Windows sandbox npm toolchain could not be prepared.');
  windowsNpm = {
    ...npm,
    dir,
    cli: path.join(dir, path.relative(npm.dir, npm.cli)),
    readRoot: copy.root,
  };
  return windowsNpm;
}

export interface NodeBinary {
  /** The path to exec. */
  path: string;
  /** Its realpath (Seatbelt matches exec rules on both). */
  realPath: string;
  /** The installation prefix (`<prefix>/bin/node`), which Node reads at startup. */
  prefix: string;
}

export function nodeBinary(nodePath: string = process.execPath): NodeBinary {
  const realPath = realpath(nodePath);
  if (process.platform !== 'win32') {
    return { path: nodePath, realPath, prefix: path.dirname(path.dirname(realPath)) };
  }
  let copy = windowsNode.get(realPath);
  if (copy === undefined) {
    copy = materializeWindowsToolchain([], realPath).node;
    if (!copy) throw new Error('The Windows sandbox Node executable could not be prepared.');
    windowsNode.set(realPath, copy);
  }
  return { path: copy, realPath: copy, prefix: path.dirname(copy) };
}
