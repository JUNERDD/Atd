import fs from 'node:fs/promises';
import path from 'node:path';
import type { DependencyTree } from './deps/store.js';
import { isolatedLaunch } from './sandbox.js';
import { tscProfile } from './seatbelt.js';
import { runSandboxed } from './spawn.js';
import type { StagedApp } from './staging.js';
import type { StagedPlugin } from './staging-plugin.js';
import { isInside, loadSandboxToolchain, realpath } from './toolchain.js';

/**
 * Step 3 of an app or plugin build: `tsc --noEmit` over a copy of the staged source. The result
 * never blocks a build; it is shown to the agent as diagnostics. The service writes the project
 * scaffold: `tsconfig.json`, a `declare module '*.css'` shim, and a `node_modules` of symlinks to
 * the allow-listed packages and the app's declared packages only (tsconfig `paths` cannot express
 * subpath exports such as `@atd/ui/components/*`). `@atd/app-kit` is linked whole, so its
 * `client`, `server` and `plugin` entries resolve with their types.
 */

export const TYPECHECK_TIMEOUT_MS = 60_000;
const MAX_DIAGNOSTICS = 200;

export interface TypecheckDiagnostic {
  /** Relative to the app root for app files; absolute for toolchain files. */
  file: string;
  line: number;
  column: number;
  /** `TS2322` and the like. */
  code: string;
  message: string;
}

export interface TypecheckOptions {
  app: StagedApp;
  /** Scratch directory; the project copy and the sandbox profile go here. */
  workDir: string;
  timeoutMs?: number;
  /**
   * The app's dependency tree: each declared name, `@types/*` included, is linked from it. The
   * packages' own imports of React resolve to the tree's pinned `@types/react`, which TypeScript
   * dedupes with the toolchain's (same name and version), so their props type-check fully.
   */
  deps?: Pick<DependencyTree, 'root' | 'names'> | null;
}

export interface TypecheckPluginOptions {
  plugin: StagedPlugin;
  /** Scratch directory; the project copy and the sandbox profile go here. */
  workDir: string;
  timeoutMs?: number;
}

export interface TypecheckResult {
  ok: boolean;
  errorCount: number;
  /** The first 200 diagnostics. */
  diagnostics: TypecheckDiagnostic[];
  durationMs: number;
  /** Why `tsc` produced no verdict (timeout, crash); absent when it ran to completion. */
  failure?: string;
}

const COMPILER_OPTIONS = {
  target: 'ES2022',
  // One program covers the browser and the backend code, so the WebKit 18.0 baseline applies to
  // all of it (ES2024 plus the Set methods); the Node 24 backend itself does run ES2025.
  lib: ['ES2024', 'ES2025.Collection', 'DOM', 'DOM.Iterable'],
  module: 'ESNext',
  moduleResolution: 'Bundler',
  jsx: 'react-jsx',
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  verbatimModuleSyntax: true,
  allowImportingTsExtensions: true,
  // The client SDK imports the runtime's shared `.mjs` helpers.
  allowJs: true,
  types: ['node'],
};
/** The CSS shim the scaffold writes beside the source. */
const ENV_DECLARATIONS = 'atd-env.d.ts';
const ENV_TEXT = "declare module '*.css';\n";
/** What an app program covers; `surfaces` holds embedded surface pages (`buildApp` `surfaces`). */
const APP_INCLUDE = ['web/src', 'server', 'shared', 'surfaces', ENV_DECLARATIONS];
/** What a plugin program covers: its runtime, its surface pages and code they share. */
const PLUGIN_INCLUDE = ['runtime', 'surfaces', 'shared', ENV_DECLARATIONS];

/**
 * What a plugin's type check runs with: its compiler options, what its program covers (relative
 * to the plugin folder) and the CSS shim. An editor configuration written from these agrees with
 * the check, which stays the reference (`typecheckPlugin`).
 */
export const PLUGIN_TYPECHECK = Object.freeze({
  compilerOptions: COMPILER_OPTIONS,
  include: PLUGIN_INCLUDE,
  envDeclarations: Object.freeze({ file: ENV_DECLARATIONS, text: ENV_TEXT }),
});

/**
 * The backend runtime's modules, which the SDKs import, as explicit program files. In the Release
 * service pack app-kit itself lies inside `node_modules`, where `tsc` leaves imported `.mjs` files
 * out of the program as untyped library code (TS7016) unless they are already part of it; in the
 * workspace they are loaded either way. JavaScript is not checked (`checkJs` is off).
 */
async function runtimeModules(runtimeDir: string): Promise<string[]> {
  const names = await fs.readdir(runtimeDir);
  return names
    .filter((name) => name.endsWith('.mjs'))
    .sort()
    .map((name) => path.join(runtimeDir, name));
}

/** Creates `node_modules/<name>` → `target` links for the allow-listed packages. */
async function linkPackages(projectDir: string, packages: Record<string, string>) {
  for (const [name, target] of Object.entries(packages)) {
    const link = path.join(projectDir, 'node_modules', ...name.split('/'));
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  }
}

const DIAGNOSTIC = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

/** Parses `tsc --pretty false` output; continuation lines extend the previous message. */
export function parseTscOutput(output: string, projectDir: string): TypecheckDiagnostic[] {
  const diagnostics: TypecheckDiagnostic[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = DIAGNOSTIC.exec(line);
    if (match) {
      const absolute = path.resolve(projectDir, match[1] ?? '');
      diagnostics.push({
        file: isInside(absolute, projectDir) ? path.relative(projectDir, absolute) : absolute,
        line: Number(match[2]),
        column: Number(match[3]),
        code: match[4] ?? '',
        message: match[5] ?? '',
      });
    } else if (/^\s+\S/.test(line) && diagnostics.length > 0) {
      const last = diagnostics[diagnostics.length - 1];
      if (last) last.message += `\n${line.trim()}`;
    }
  }
  return diagnostics;
}

/** One program to check: a staged source, what of it to include, and its dependency tree. */
interface TypecheckProject {
  dir: string;
  include: readonly string[];
  workDir: string;
  timeoutMs: number | undefined;
  deps: Pick<DependencyTree, 'root' | 'names'> | null;
}

/**
 * Typechecks with the native `tsc` in an OS sandbox (no network or writes, reads the project
 * copy and the toolchain). The compiler is a native
 * binary, so Node's permission model does not apply to it.
 */
async function typecheckProject(options: TypecheckProject): Promise<TypecheckResult> {
  const started = performance.now();
  const toolchain = loadSandboxToolchain();
  await fs.mkdir(options.workDir, { recursive: true });
  const projectDir = path.join(realpath(options.workDir), 'typecheck');
  await fs.rm(projectDir, { recursive: true, force: true });
  await fs.cp(options.dir, projectDir, { recursive: true });
  const tsconfig = {
    compilerOptions: COMPILER_OPTIONS,
    include: options.include,
    files: await runtimeModules(toolchain.runtimeDir),
  };
  await fs.writeFile(
    path.join(projectDir, 'tsconfig.json'),
    `${JSON.stringify(tsconfig, null, 2)}\n`,
  );
  await fs.writeFile(path.join(projectDir, ENV_DECLARATIONS), ENV_TEXT);
  const deps = options.deps;
  const declared = deps
    ? Object.fromEntries(
        deps.names.map((name) => [name, path.join(deps.root, 'node_modules', name)]),
      )
    : {};
  await linkPackages(projectDir, { ...toolchain.typePackages, ...declared });

  const readRoots = deps ? [...toolchain.readRoots, deps.root] : toolchain.readRoots;
  const run = await runSandboxed({
    ...isolatedLaunch({
      cwd: projectDir,
      workDir: options.workDir,
      profileName: 'tsc.sb',
      seatbelt: () => tscProfile({ projectDir, readRoots, tsc: toolchain.tsc }),
      readRoots: [projectDir, ...readRoots, toolchain.tsc],
      writeRoots: [],
      network: 'denied',
      executable: toolchain.tsc,
      args: ['-p', path.join(projectDir, 'tsconfig.json'), '--pretty', 'false'],
      env: { LANG: 'en_US.UTF-8' },
    }),
    timeoutMs: options.timeoutMs ?? TYPECHECK_TIMEOUT_MS,
  });
  const durationMs = Math.round(performance.now() - started);
  const diagnostics = parseTscOutput(run.stdout, projectDir);
  // tsc exits 0 when clean and 1 or 2 with diagnostics; anything else gave no verdict.
  const verdict = run.code === 0 || ((run.code === 1 || run.code === 2) && diagnostics.length > 0);
  if (run.timedOut || !verdict) {
    const reason = run.timedOut ? 'timed out' : `exited with ${run.signal ?? run.code}`;
    return {
      ok: false,
      errorCount: diagnostics.length,
      diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
      durationMs,
      failure: `tsc ${reason}. ${`${run.stdout}${run.stderr}`.slice(-2000)}`.trim(),
    };
  }
  return {
    ok: diagnostics.length === 0,
    errorCount: diagnostics.length,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    durationMs,
  };
}

/** Typechecks a staged app: its page, backend, shared code and surfaces, with its declared tree. */
export function typecheckApp(options: TypecheckOptions): Promise<TypecheckResult> {
  return typecheckProject({
    dir: options.app.dir,
    include: APP_INCLUDE,
    workDir: options.workDir,
    timeoutMs: options.timeoutMs,
    deps: options.deps ?? null,
  });
}

/**
 * Typechecks a staged plugin strictly: `runtime/`, `surfaces/` and `shared/` (whichever exist),
 * with `@atd/app-kit/plugin`, `@atd/app-kit/client` and the `node:` types available.
 */
export function typecheckPlugin(options: TypecheckPluginOptions): Promise<TypecheckResult> {
  return typecheckProject({
    dir: options.plugin.dir,
    include: PLUGIN_INCLUDE,
    workDir: options.workDir,
    timeoutMs: options.timeoutMs,
    deps: null,
  });
}
