// @ts-check
/**
 * The sandboxed builder child (`node --permission --allow-addons … build.mjs <config JSON>`) spawned by `runBuilder` (src/node/builder-run.ts) for `buildApp` and
 * `buildPlugin`, with cwd = the staging directory and an IPC channel. It never runs agent
 * JavaScript: the Vite config is inline (no config file, no env files, an inline PostCSS config so
 * none is searched for) and the only plugins are React, Tailwind and the module policy. For an app
 * it builds the page (`<out>/web`); for an app with a backend, `server/index.ts`, and for a plugin
 * with runtime code, `runtime/index.ts`, each as a single ESM file (`<out>/<dir>/index.mjs`, every
 * package inlined) against its SDK entry. It then reports `{t:'buildResult'}`, naming the
 * dependency tree packages each bundle used when it has a tree. Each embedded plugin surface it is
 * given (`surfaces/<name>/index.html`) builds like a page, into `<out>/surfaces/<name>/` as one
 * document, one script and at most one stylesheet, with every asset a `data:` URL, which the
 * service inlines into a single file.
 */
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { build } from 'vite';
import { modulePolicy } from './resolver.mjs';

/**
 * Mirrors `BuilderConfig` in src/node/builder-run.ts.
 * @typedef {object} BuilderConfig
 * @property {'app' | 'plugin'} kind
 * @property {string} stagingDir
 * @property {string} outDir
 * @property {boolean} hasBackend
 * @property {string[]} webPackages
 * @property {string[]} serverPackages
 * @property {string[]} fence
 * @property {{ specifier: string, file: string }[]} cssAliases
 * @property {{ client: string, server: string, plugin: string }} sdk
 * @property {string} toolchainPackageJson
 * @property {{ root: string, packageJson: string, names: string[] } | null} deps
 * @property {string[]} provided
 * @property {string[]} surfaces
 */

/** @type {BuilderConfig} */
const config = JSON.parse(process.argv[2] ?? '{}');
process.on('message', (message) => {
  if (message && typeof message === 'object' && 't' in message && message.t === 'shutdown')
    process.exit(1);
});
/** @type {import('./resolver.mjs').BuildError[]} */
const errors = [];
const report = (/** @type {import('./resolver.mjs').BuildError} */ error) => errors.push(error);
const escape = (/** @type {string} */ text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @type {import('vite').InlineConfig} */
const common = {
  configFile: false,
  envDir: false,
  logLevel: 'warn',
  clearScreen: false,
  cacheDir: path.join(config.outDir, '.vite-cache'),
  css: { postcss: { plugins: [] } },
  resolve: {
    alias: config.cssAliases.map(({ specifier, file }) => ({
      find: new RegExp(`^${escape(specifier)}$`),
      replacement: file,
    })),
  },
};
const aliasFiles = new Set(config.cssAliases.map(({ file }) => file));
const fence = [config.stagingDir, ...config.fence];
/** Tree packages each bundle took modules from. */
const used = { web: new Set(), server: new Set() };
/** The Node side's folder: an app's backend or a plugin's runtime. */
const backendDir = config.kind === 'plugin' ? 'runtime' : 'server';

/**
 * The SDK entry code on `side` imports: the page SDK in the browser, and in Node the app backend
 * SDK or, for a plugin runtime, the plugin SDK.
 * @param {'web' | 'server'} side
 */
function sdkOf(side) {
  if (side === 'web') return { specifier: '@atd/app-kit/client', file: config.sdk.client };
  return config.kind === 'plugin'
    ? { specifier: '@atd/app-kit/plugin', file: config.sdk.plugin }
    : { specifier: '@atd/app-kit/server', file: config.sdk.server };
}

/** @param {'web' | 'server'} side @param {string} viteRoot */
const policy = (side, viteRoot) =>
  modulePolicy({
    side,
    subject: config.kind,
    appRoot: config.stagingDir,
    viteRoot,
    allow: side === 'web' ? config.webPackages : config.serverPackages,
    sdk: sdkOf(side),
    fence,
    aliasFiles,
    toolchainPackageJson: config.toolchainPackageJson,
    report,
    deps: config.deps,
    provided: config.provided,
    used: used[side],
  });

async function buildWeb() {
  const root = path.join(config.stagingDir, 'web');
  await build({
    ...common,
    root,
    base: './',
    plugins: [policy('web', root), react(), tailwind()],
    // WKWebView still needs prefixes such as `-webkit-user-select`.
    build: { outDir: path.join(config.outDir, 'web'), emptyOutDir: true, target: 'safari18' },
  });
}

/**
 * One embedded surface: no code splitting, no preload helper, no public files, CSS in one file
 * and every asset inlined, so the document loads nothing but `index.js` and `index.css`.
 * @param {string} name
 */
async function buildSurface(name) {
  const root = path.join(config.stagingDir, 'surfaces', name);
  await build({
    ...common,
    root,
    base: './',
    plugins: [policy('web', root), react(), tailwind()],
    build: {
      outDir: path.join(config.outDir, 'surfaces', name),
      emptyOutDir: false,
      target: 'safari18',
      copyPublicDir: false,
      modulePreload: false,
      cssCodeSplit: false,
      assetsInlineLimit: () => true,
      rolldownOptions: {
        output: {
          entryFileNames: 'index.js',
          assetFileNames: 'index[extname]',
          codeSplitting: false,
        },
      },
    },
  });
}

async function buildBackend() {
  await build({
    ...common,
    root: config.stagingDir,
    plugins: [policy('server', config.stagingDir)],
    ssr: { noExternal: true, target: 'node' },
    build: {
      ssr: path.join(config.stagingDir, backendDir, 'index.ts'),
      outDir: path.join(config.outDir, backendDir),
      emptyOutDir: true,
      target: 'node24',
      minify: false,
      copyPublicDir: false,
      rolldownOptions: {
        output: { format: 'esm', entryFileNames: 'index.mjs', codeSplitting: false },
      },
    },
  });
}

/** @param {unknown} message */
function finish(message) {
  const exit = () => process.exit(0);
  if (process.send) process.send(message, exit);
  else exit();
}

try {
  const started = performance.now();
  if (config.kind === 'app') await buildWeb();
  for (const name of config.surfaces) await buildSurface(name);
  const web = performance.now();
  if (config.hasBackend) await buildBackend();
  const sorted = (/** @type {Set<string>} */ names) =>
    [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const depsUsed = { web: sorted(used.web), server: sorted(used.server) };
  finish({
    t: 'buildResult',
    ok: true,
    timings: { webMs: Math.round(web - started), serverMs: Math.round(performance.now() - web) },
    ...(config.deps ? { depsUsed } : {}),
  });
} catch (error) {
  const message = stripVTControlCharacters(
    error instanceof Error ? error.message : String(error),
  ).slice(0, 8000);
  finish({
    t: 'buildResult',
    ok: false,
    errors: errors.length > 0 ? errors : [{ code: 'build_failed', message }],
  });
}
