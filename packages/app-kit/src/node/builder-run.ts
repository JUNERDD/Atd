import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatedLaunch, writableTemp } from './sandbox.js';
import { builderProfile } from './seatbelt.js';
import { runSandboxed } from './spawn.js';
import {
  loadSandboxToolchain,
  type ModuleAlias,
  type NodeBinary,
  type Toolchain,
} from './toolchain.js';

/**
 * The builder child (`builder/build.mjs`) as `buildApp` and `buildPlugin` drive it: the sandbox
 * around it, the configuration it reads, and the verdict it reports. What each build expects in
 * its output is checked by the caller.
 */

export const BUILD_TIMEOUT_MS = 120_000;

export type BuildErrorCode =
  /** A bare import outside the allow-list, a URL import, or a built-in on the page. */
  | 'import_not_allowed'
  /** A relative or absolute import that leaves the app. */
  | 'outside_app'
  /** Package CSS with a Tailwind directive (the dependency tree audit refuses it first). */
  | 'dependency_css_directive'
  /** A module the load fence refused (outside the app and the toolchain). */
  | 'load_outside'
  /** An app CSS `@import` of something other than app files, `@atd/ui` or `tailwindcss`. */
  | 'css_import'
  /**
   * `atd-app.json` is not JSON, its `accentColor` is not `#RRGGBB`, or its `window.surface` is
   * neither `glass` nor `opaque`.
   */
  | 'invalid_manifest'
  /** Anything else Vite reported (syntax errors, missing files…). */
  | 'build_failed'
  | 'timeout'
  /** The builder process died without reporting (sandbox refusal, crash, out of memory). */
  | 'builder_crashed'
  | 'missing_output';

export interface BuildError {
  code: BuildErrorCode;
  message: string;
  /** The source file the error is about, relative to the staged root, when known. */
  file?: string;
}

/** The tree packages each bundle took modules from, by name (built with `deps` only). */
export interface DependenciesUsed {
  web: string[];
  server: string[];
}

/** What `builder/build.mjs` reads from its argument; its `BuilderConfig` typedef mirrors this. */
export interface BuilderConfig {
  /**
   * An app builds its page (`web/`) and, with `hasBackend`, `server/index.ts` against
   * `@atd/app-kit/server`; a plugin builds no page and, with `hasBackend`, `runtime/index.ts`
   * against `@atd/app-kit/plugin`. Both build the given `surfaces`, and the module policy's
   * messages name the kind.
   */
  kind: 'app' | 'plugin';
  stagingDir: string;
  outDir: string;
  hasBackend: boolean;
  /** Bare packages page and surface code may import. */
  webPackages: readonly string[];
  /** Bare packages backend or runtime code may import, besides its SDK and `node:` built-ins. */
  serverPackages: readonly string[];
  /** Directories bundled modules may come from besides the staging directory. */
  fence: readonly string[];
  cssAliases: readonly ModuleAlias[];
  sdk: Toolchain['sdk'];
  toolchainPackageJson: string;
  deps: { root: string; packageJson: string; names: readonly string[] } | null;
  provided: readonly string[];
  surfaces: readonly string[];
}

export interface BuilderRunOptions {
  config: BuilderConfig;
  /** What the builder may read besides the staging and output directories. */
  readRoots: readonly string[];
  /** Scratch directory for the generated sandbox profile. */
  workDir: string;
  node: NodeBinary;
  timeoutMs?: number | undefined;
}

export type BuilderVerdict =
  | { ok: true; log: string; depsUsed: DependenciesUsed | undefined }
  | { ok: false; errors: BuildError[]; log: string };

/** The codes the builder itself reports; the others are assigned here or by the callers. */
const REPORTED_CODES: readonly string[] = [
  'import_not_allowed',
  'outside_app',
  'load_outside',
  'css_import',
  'dependency_css_directive',
  'build_failed',
] satisfies BuildErrorCode[];
const isReportedCode = (code: unknown): code is BuildErrorCode =>
  typeof code === 'string' && REPORTED_CODES.includes(code);

/** The `depsUsed` of a `buildResult` message, when it has one. */
function readUsed(message: object): DependenciesUsed | undefined {
  const used: unknown = Reflect.get(message, 'depsUsed');
  if (used === null || typeof used !== 'object') return undefined;
  const names = (side: string): string[] => {
    const list: unknown = Reflect.get(used, side);
    return Array.isArray(list) ? list.filter((name) => typeof name === 'string') : [];
  };
  return { web: names('web'), server: names('server') };
}

/** The builder's `buildResult` message, checked field by field (it comes from the sandbox). */
function readReport(
  messages: unknown[],
):
  | { ok: true; depsUsed: DependenciesUsed | undefined }
  | { ok: false; errors: BuildError[] }
  | null {
  for (const message of messages) {
    if (message === null || typeof message !== 'object') continue;
    if (Reflect.get(message, 't') !== 'buildResult') continue;
    if (Reflect.get(message, 'ok') === true) return { ok: true, depsUsed: readUsed(message) };
    const raw: unknown = Reflect.get(message, 'errors');
    const errors: BuildError[] = (Array.isArray(raw) ? raw : []).flatMap((entry: unknown) => {
      if (entry === null || typeof entry !== 'object') return [];
      const code: unknown = Reflect.get(entry, 'code');
      const text: unknown = Reflect.get(entry, 'message');
      const file: unknown = Reflect.get(entry, 'file');
      if (!isReportedCode(code) || typeof text !== 'string') return [];
      const error: BuildError = { code, message: text.slice(0, 8000) };
      return [typeof file === 'string' ? { ...error, file } : error];
    });
    return { ok: false, errors };
  }
  return null;
}

/**
 * Vite 8 probes every ancestor of its root for `package.json`/`pnpm-workspace.yaml` while looking
 * for the workspace root; under `--permission` the first probe outside the granted paths throws.
 * It stops at the first directory holding a marker, so the service writes both into each Vite
 * root (staging refuses source files with these names). Answers the files written.
 */
export async function writeRootMarkers(roots: readonly string[]): Promise<string[]> {
  const written: string[] = [];
  for (const dir of roots) {
    const packageJson = path.join(dir, 'package.json');
    const workspace = path.join(dir, 'pnpm-workspace.yaml');
    await fs.writeFile(packageJson, '{ "private": true }\n');
    await fs.writeFile(workspace, '');
    written.push(packageJson, workspace);
  }
  return written;
}

/**
 * Runs the builder in an OS sandbox (no network, writes only to `outDir`, reads the staged
 * source and toolchain) around `node --permission
 * --allow-addons` with one `--allow-fs-read` per path (Node 24 grants nothing for a comma list).
 * The environment is built from scratch; the build is killed after `timeoutMs` (120 s). Answers
 * the builder's own verdict, or why it gave none; the outputs are not checked here.
 */
export async function runBuilder(options: BuilderRunOptions): Promise<BuilderVerdict> {
  const { config, node } = options;
  const { stagingDir, outDir } = config;
  const readRoots = [...options.readRoots];
  const reads = [stagingDir, outDir, ...readRoots];
  const toolchain = loadSandboxToolchain();
  const run = await runSandboxed({
    ...isolatedLaunch({
      cwd: stagingDir,
      workDir: options.workDir,
      profileName: 'builder.sb',
      windowsIpcBootstrap: `--import=${pathToFileURL(path.join(toolchain.runtimeDir, 'windows-ipc.mjs')).href}`,
      seatbelt: () => builderProfile({ stagingDir, outDir, readRoots, node }),
      readRoots: [stagingDir, ...readRoots, node.realPath],
      writeRoots: [outDir],
      network: 'denied',
      executable: node.path,
      args: [
        '--permission',
        '--allow-addons',
        ...reads.map((dir) => `--allow-fs-read=${dir}`),
        `--allow-fs-write=${outDir}`,
        toolchain.builderScript,
        JSON.stringify(config),
      ],
      env: { LANG: 'en_US.UTF-8', NODE_ENV: 'production', ...writableTemp(outDir) },
    }),
    timeoutMs: options.timeoutMs ?? BUILD_TIMEOUT_MS,
    ipc: true,
  });
  await fs.rm(path.join(outDir, '.vite-cache'), { recursive: true, force: true });
  const log = `${run.stdout}${run.stderr}`.slice(-64 * 1024);
  const fail = (errors: BuildError[]): BuilderVerdict => ({ ok: false, errors, log });

  if (run.timedOut)
    return fail([{ code: 'timeout', message: 'The build took longer than allowed.' }]);
  const report = readReport(run.messages);
  if (!report || run.code !== 0) {
    const reason = run.signal ? `signal ${run.signal}` : `exit code ${run.code}`;
    return fail([
      {
        code: 'builder_crashed',
        message: `The builder stopped (${reason}). ${run.stderr.slice(-2000)}`,
      },
    ]);
  }
  if (!report.ok) {
    return fail(
      report.errors.length > 0
        ? report.errors
        : [{ code: 'build_failed', message: 'The build failed.' }],
    );
  }
  return { ok: true, log, depsUsed: report.depsUsed };
}

/** The first of `files` (relative to `outDir`) the build did not produce, as an error. */
export async function missingOutput(
  outDir: string,
  files: readonly string[],
): Promise<BuildError | null> {
  for (const file of files) {
    const stat = await fs.stat(path.join(outDir, file)).catch(() => null);
    if (!stat?.isFile())
      return { code: 'missing_output', message: `The build produced no ${file}.` };
  }
  return null;
}
