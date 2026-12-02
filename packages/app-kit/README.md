# app-kit

The toolchain behind the apps and plugins Atd's agent builds: the SDKs their code imports, the
runtime that runs app backends and plugin runtimes, and the sandboxed staging, type check and build
the agent service drives. The package is `private` and used only inside this workspace.

How to write an app or a plugin is what the in-app agent's product skills teach:
[create-app](../../apps/agent-service/product-skills/create-app/SKILL.md) and
[create-plugin](../../apps/agent-service/product-skills/create-plugin/SKILL.md). The plugin format
itself (`plugin.json` with its `best.atd` extension, review, install) belongs to
[plugin-kit](../plugin-kit/README.md).

## Entry points

| Import                | Imported by                                        | Contents                                                                                                                         |
| --------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `@atd/app-kit/client` | an app's page; a plugin's `window` or `panel` page | `api` and `createApi` (the backend's or runtime's `api` functions), `events.subscribe`, `native` (files, clipboard, links)       |
| `@atd/app-kit/server` | an app's `server/index.ts`                         | `defineBackend`, `defineWidget` and the backend `ctx` types, `ctx.net.fetch` included                                            |
| `@atd/app-kit/plugin` | a plugin's `runtime/index.ts`                      | `definePlugin`, the types of `atd` and of each kind of function, and `PluginSurfaceAtd`, the `window.atd` of embedded surfaces   |
| `@atd/app-kit/node`   | the agent service only                             | staging, type checks and builds for apps and plugins, runtime launch specs, the sandbox self-check, the app dependency installer |

The SDK entries are TypeScript sources that the builder bundles into each app or plugin; only
`./node` is compiled (`dist/`). Beside them, `runtime/` is the child process that loads a built
backend or plugin runtime (it ships with the service, so it can change without rebuilding what was
built), `builder/` is the Vite build that runs as a sandboxed child, `template/` is the app
starter and `template-plugin/` the plugin starter.

## App builds

An app's source holds `atd-app.json`, its page (`web/index.html`), an optional backend
(`server/index.ts`) and optional `shared/` code. The service runs `prepareStaging` →
`prepareDependencies` (the npm packages `atd-app.json` declares, installed by npm in its own
sandbox) → `typecheckApp` and `buildApp`, publishes the output as a version, and launches the backend with
`runtimeSpawnSpec` after `selfCheckSandbox` passed for its network.

## Plugin builds

A plugin's source folder holds `plugin.json` (Agent Plugins with `extensions["best.atd"]`) and its
declarative content, and optionally:

- `runtime/index.ts`, built into one ESM file, `runtime/index.mjs`, which
  `best.atd.runtime.entry` names. It default-exports `definePlugin({ … })` and may import only
  `@atd/app-kit/plugin`, `node:` built-ins and its own relative files (`shared/`, for example);
  the build inlines all of them but the `node:` built-ins.
- `surfaces/<name>/index.html` with its sources, built into `surfaces/<name>/` as `index.html`,
  `index.js` and at most `index.css`, every asset a `data:` URL; the surface's `document` in the
  manifest is `surfaces/<name>/index.html`. A surface may import what an app page may
  (`WEB_PACKAGES`) and `@atd/app-kit/client`.

Plugins take no third-party npm packages: any other import fails the build as
`import_not_allowed`. The service runs `preparePluginStaging` (the same refusals and limits as an
app source: config files, hidden files, symlinks, `node_modules`, executables, 8 MiB per file,
16 MiB and 2000 files in all; it needs `plugin.json` and surface folders named like plugin items)
→ `typecheckPlugin` (strict, over `runtime/`, `surfaces/` and `shared/`; it never blocks the build)
and `buildPlugin` (the outputs above, into an empty `outDir`). It then assembles the bundle with the
built `runtime/` and `surfaces/` in place of their sources, validates it with plugin-kit and
publishes it. A plugin with neither runtime code nor surfaces needs no build.
`PLUGIN_TEMPLATE_DIR` is the starter: one command whose runtime function shows a notification.

At run time, an embedded surface loads nothing: Atd inlines its document into one file of at most
2 MiB and shows it with no network. A sandboxed runtime has no direct network either:
`atd.net.fetch` reaches the hosts `plugin.json` declares for `net.fetch`, and the global `fetch` fails.

## Plugins built outside Atd

There is no public SDK package yet. A plugin built with its author's own tools, such as a local
folder Atd follows in development mode, ships its built runtime entry itself. Atd never installs a
plugin's npm dependencies (a local folder is copied without `node_modules`), so bundle the entry
into files that need only `node:` built-ins and each other. The runtime serves the plugin's
functions only from a default export that carries the `definePlugin` mark,
`Symbol.for('atd.definePlugin')` set to `true`, which code without the SDK can set itself:

```js
const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });
```

Each function must be declared in `plugin.json`; the types in `src/sdk/plugin/` describe what each
kind of function receives and must answer.

## Development

```sh
pnpm --filter @atd/app-kit typecheck   # SDKs, runtime, builder, node entry and both starters
pnpm --filter @atd/app-kit lint
pnpm --filter @atd/app-kit build       # compiles ./node into dist/
```
