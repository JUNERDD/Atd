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

Agents and people working outside Atd, in a coding harness for example, build plugins with
`atd`, the command line every Atd app ships at `Atd.app/Contents/Resources/bin/atd`. It runs the
staging, type check and build above and plugin-kit's validation and review, the same steps the
in-app agent's builds take, and leaves installing, turning on and reviewing to the user in Atd.
To put it on `PATH`:

```sh
ln -s "/Applications/Atd.app/Contents/Resources/bin/atd" ~/.local/bin/atd
```

A Release app's `atd` works with the installed Atd and its own Node; a Debug app's (`Atd Dev`)
works with the service `pnpm dev` runs and the checkout's built CLI. `AI_AGENT_DATA_DIR`
overrides either, as it does for the service. In this repository,
`node apps/agent-service/dist/plugin-cli.js plugin …` runs the same CLI
(`apps/agent-service/src/plugin-cli.ts`).

A project keeps the plugin in `plugin/` (the source folder described above) and its own tooling,
such as `package.json`, lint configuration, a README or tests, beside it. `.atd/` belongs to the
CLI and is never committed: `.atd/sdk` holds the type snapshot the project's `tsconfig.json`
points editors at, `.atd/build` the built bundle Atd installs from, and `.atd/project.json` the
plugin id and data directory of the last push. The project's root need not be the repository's:
in a repository that holds other work, the plugin project lives in a folder of its own, and
`init` says so when it finds a `tsconfig.json` it leaves alone. Each command runs as
`atd plugin <command>`:

| Command                                            | Needs Atd | Does                                                                                                                   |
| -------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------- |
| `init [dir]`                                       | no        | lays out a project with the starter plugin, never overwriting a file                                                   |
| `types [dir]`                                      | no        | rewrites `.atd/sdk` from this Atd's SDK; `check` says when it belongs to another build                                 |
| `check [dir]`                                      | no        | staging refusals, build errors, the type check, manifest diagnostics and the review summary, keeping nothing           |
| `build [dir]`                                      | no        | `check`, then replaces `.atd/build` in one step; a failed build keeps the previous one                                 |
| `push [dir] [--wait <s>]`                          | yes       | builds in Atd, then opens the install review there (first install) or reinstalls the plugin                            |
| `dev [dir]`                                        | yes       | pushes after every change under `plugin/` and prints the runtime log until Ctrl-C                                      |
| `status [id\|dir]`                                 | yes       | install state (`not-installed` too), revision, review, runtime, the last failed reinstall and diagnostics              |
| `logs [id\|dir] [--follow]`, `reload [id\|dir]`    | yes       | the runtime log, and a runtime restart                                                                                 |
| `slots [--slot <slot>]`, `capabilities [--module]` | yes       | the slots and capability modules this Atd offers plugins                                                               |
| `skill export <skills-dir>`                        | no        | writes `<skills-dir>/atd-plugin/`, the skill that teaches a harness's agent this workflow, refusing a non-empty folder |

`skill export` into `~/.agents/skills` writes the skill but warns (`warnings` with `--json`):
Atd's own agent reads that folder too.

While Atd runs, `check` and `build` run in its service. A local invocation checks that it can
start its build sandbox and exits 3 if the sandbox is unavailable. On macOS, a harness already
inside Seatbelt can run the same command through Atd's service. Every command takes `--json`. Exit codes: 0 done;
1 a check, build or reinstall failed, or a push was refused; 2 usage; 3 Atd is not running for
that data directory, or must be restarted after an update; 4 waiting for the user in Atd. A push
answers `updated` (exit 0; `enabled` keeps the user's choice), `review-requested` (Atd opened the
review; nothing installs until the user confirms it), `installed-disabled` (off until the user
turns it on), `needs-review` (the new revision asks for more than the user reviewed, and Atd
opened the plugin's page), each exit 4, or `reinstall-failed` (exit 1; the running revision
stays). A push is refused with exit 1 and a `reason` when another source holds the plugin's name
(`name-conflict`) or the plugin was installed from another folder (`other-folder`). `--wait <s>`
keeps polling until the plugin is installed, reviewed and on (exit 0), and exits 4 when the time
runs out. `status` answers `state: 'not-installed'` with exit 0 for a plugin not installed yet.

### Sharing a built plugin

Atd installs built plugin bundles and never compiles TypeScript or installs npm packages on install.
Keep `.atd/` gitignored in the source project, and publish the built bundle instead of raw `.ts`
source:

- **Declarative-only plugins** (no `runtime/` or `surfaces/`): `plugin/` is already a ready-to-install
  bundle.
- **Plugins with runtime code or surfaces**: run `atd plugin build` and distribute the contents of
  `.atd/build` (where `runtime/index.mjs` and built `surfaces/` sit beside `plugin.json`).
- **Git**: publish that built bundle to a release branch, tag, or dedicated folder (installed in Atd
  with `<repo-url>#<ref>:<folder>`).
- **npm**: publish the built bundle with `plugin.json` at the package root so unpacking the tarball
  yields a valid bundle directly.
- **Curated marketplace (`atd.best/plugins`)**: open a GitHub pull request adding
  `apps/website/plugins/<slug>/bundle/` (from `.atd/build` or `plugin/`) and its bilingual
  `market.yaml`.

### Without the CLI

A plugin built with its author's own tools only, such as a local folder Atd follows in
development mode, ships its built runtime entry itself. Atd never installs a plugin's npm
dependencies (a local folder is copied without `node_modules`), so bundle the entry into files
that need only `node:` built-ins and each other. The runtime serves the plugin's functions only
from a default export that carries the `definePlugin` mark, `Symbol.for('atd.definePlugin')` set
to `true`, which code without the SDK can set itself:

```js
const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });
```

Each function must be declared in `plugin.json`; the types in `src/sdk/plugin/` describe what each
kind of function receives and must answer.

### Threat model

What Atd enforces:

- The CLI reads only the plugin development token, `<dataDir>/auth/plugin-dev-token` (mode 0600,
  replaced at every service start), never the app's main token. That token reaches only the
  developer routes (`/v1/admin/plugin-dev/*`), and every other route answers 403. None of them
  installs, turns on, accepts a review, grants or trusts; a reinstall takes the install path
  with its fingerprint and review checks.
- Approvals stay with the user: installing, turning on and reviews in Atd's Settings, plugin
  trust and MCP launch approvals in Atd's native confirmation. `agent-service approve` only asks
  Atd to show it; a `y` typed on an interactive terminal counts only while no shell is connected,
  as under `pnpm dev:headless`.
- Builds run in a network-less sandbox using Seatbelt on macOS and AppContainer with a Job Object
  on Windows. The service writes the project's build results under `.atd/`.

What the OS user boundary or the harness's own sandbox can enforce: any process running
as the same user can read the main token (`<dataDir>/auth/token`) and change the data directory's
files, and so act as the app. To make the boundary hard, let the harness's file sandbox read only
`<dataDir>/endpoint.json` and `<dataDir>/auth/plugin-dev-token` of the data directory, deny the
rest of it, and allow loopback network: the CLI needs nothing else of Atd's data.

## Development

```sh
pnpm --filter @atd/app-kit typecheck   # SDKs, runtime, builder, node entry and both starters
pnpm --filter @atd/app-kit lint
pnpm --filter @atd/app-kit build       # compiles ./node into dist/
```

`pnpm --filter @atd/app-kit test` builds the native helper on Windows from the current checkout.
The Windows tests exercise the native compiler, app and plugin builders, npm, the authenticated IPC
channel, AppContainer's network policy, and Job Object cleanup. For development commands outside
the test suite, `AI_WINDOWS_SANDBOX_HELPER` can point to an absolute helper executable path from a
different build directory.
