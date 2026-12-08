# plugin-kit

Install, normalize and resolve agent plugin bundles for any agent harness.

> Working name. The package is `private` until its public name is chosen. License: MIT.

## What it does

- **Normalizes** four bundle layouts into one model:
  [Agent Plugins 1.0](https://agent-plugins.org/specification) (`plugin.json` + `skills/` + `mcp.json`),
  Claude Code plugins (`.claude-plugin/plugin.json`, `skills/`, `agents/`, `commands/`, `.mcp.json`),
  [pi packages](https://github.com/earendil-works/pi) (`package.json` `pi` key) and bare
  [Agent Skills](https://agentskills.io) folders. Agent Plugins bundles may add the Atd extension
  (`extensions["best.atd"]`): a runtime, permissions, hooks and the Atd-only component kinds.
- **Installs** from a local path, a git URL (pinned to the resolved commit), an npm spec
  (verified against the registry's SRI integrity) or a curated `catalog` id (same-origin tarball
  verified against strong SRI integrity) into immutable, content-addressed revisions, and
  publishes directories an agent task built (`agent` sources, the last 20 revisions kept).
- **Reviews** what a revision may do (capabilities, `net.fetch` hosts, hooks, executables, kinds)
  and blocks what goes beyond the scope the user last reviewed.
- **Resolves** host-owned and installed plugins into one catalog with qualified names
  (`<plugin>:<item>`), effective enablement and per-run snapshots.

## Entry points

| Import             | Runtime        | Contents                                                                                      |
| ------------------ | -------------- | --------------------------------------------------------------------------------------------- |
| `plugin-kit`       | any JS runtime | model and TypeBox schemas, names, format adapters over `ReadonlyFs`, substitution, resolution |
| `plugin-kit/model` | any JS runtime | schemas, types and name helpers only (depends on `typebox` alone)                             |
| `plugin-kit/node`  | Node ≥ 22      | `createNodeFs`, `createPluginInstaller` (fetch, staging, registry, state, GC)                 |

## Ports

The host supplies `SecretStore` (sensitive user config), and optionally `Clock` and `Logger`.
Host-owned plugins (built-ins, personal items) are passed to `resolveCatalog` as `HostPlugin`s;
the kit never reads host stores.

## Security model

- Installing never runs code: no npm lifecycle scripts, no git hooks, no hooks from bundles.
- Every path is realpath-checked against the plugin root.
- New plugins land disabled. Whether an MCP server may launch is the host's decision, not the kit's.
- The host normalizes installed plugins again from their immutable revisions at startup
  (`renormalize`), so a stricter adapter rule also applies to plugins installed before it.
- No bundle format defines signing. Integrity is limited to the git commit and the npm or catalog
  tarball integrity; the install preview lists executables, URLs, the runtime, capabilities, hooks
  and `net.fetch` hosts (`anyHost` flags a bare `*`) for review.
- Each revision has a fingerprint: `permissionsHash` (SHA-256 of the canonical JSON of its
  permissions and executables), its sorted executables, and a content hash per instruction, rule,
  hook and tool. The runtime counts as one executable by entry path only (`runtime:<entry>`), so
  code that changes within the declared permissions needs no new review; the content hash of the
  entry's directory is kept apart as `runtimeContentHash` for the host's trusted tier.
- The trusted tier is the host's to grant, record and enforce; the kit only marks which runtimes
  are eligible: those from `local` and `agent` sources (`InstallReview.runtime.trustedEligible`),
  code the user or their own agent put there. Atd asks for trust in a native dialog, runs a trusted
  runtime outside its sandbox, and binds the trust to `runtimeContentHash`: once the code changes,
  the runtime stays stopped until the user trusts it again or withdraws trust.
- `state.reviews` keeps the scope the user last reviewed per plugin; a fresh install from a local,
  git, npm or catalog source records it. A revision outside that scope (or, without a record, outside the
  baseline of skills, agents, commands and MCP servers with no permissions) is `needs-review`:
  only the items the reviewed scope still covers stay effective until the host calls
  `acceptReview` with the revision and hash the user saw. A narrower revision stays reviewed.
- `engines.atd` is checked with semver against the host's `hostApiVersion`; a plugin whose range
  rejects it cannot be turned on (`PluginEngineError`) and all its items are blocked.
- An agent publish records no review of its own: the host calls `acceptReview` for it (Atd does
  once the user approves the build). It cannot be updated from its source; the task publishes again
  instead.
- Imported but never executed: Claude hooks, `bin/`, LSP, output styles, `` !`cmd` `` prompt
  blocks, pi extensions and themes. They are reported as diagnostics.

## Naming

Items of installed plugins are qualified as `<plugin>:<item>` (`installedItemName`), so plugins
cannot shadow each other or the host. A `skill`-format plugin (a bare Agent Skills folder) keeps its
skill's bare name. Nested component paths are flattened with `-` (`commands/db/migrate.md` becomes
`db-migrate`). Hosts find an item's plugin through `pluginId`, never by parsing names.

Plugin names of the form `app-` followed by ten lowercase letters or digits
(`AGENT_RESERVED_NAME_PATTERN`, `isAgentReservedName`) are reserved for `agent` sources: they are
the ids Atd gives the apps its agent builds, which become plugins under the same id. A preview from
any other source refuses such a name, so no installed plugin can take over an app's id.

## Format notes

- **Agent Plugins 1.0**: closed manifest schema; unknown fields are reported and ignored;
  `extensions` namespaces other than `best.atd` are reported as unsupported. `${PLUGIN_ROOT}` and
  `${PLUGIN_DATA}` are substituted in stdio `args`, `env` values and `cwd`; `${settings.KEY}` is
  substituted in HTTP `url` (non-sensitive settings only, when `best.atd.mcpPolicies` declares a
  host policy), HTTP `headers` values, HTTP `oauth.clientId`, and stdio `args` and `env` values
  (never in `command`, `cwd`, or markdown bodies).
- **Atd extension** (`extensions["best.atd"]`, files under `best.atd/`): closed schema, unknown
  fields reported and ignored, every path realpath-checked. It declares `engines.atd`, a `runtime`
  (`entry`, `activation`, `resident`), `permissions` (`capabilities` as `{op, hosts?, purpose}`,
  `hosts` only for `net.fetch`; `hooks` as `{event, mode, priority, scopes?, volatile?}`),
  `mcpAuth` (pre-registered public or BYOA OAuth clients by HTTP MCP server, never a literal
  `clientSecret`), `mcpPolicies` (host suffix / loopback / custom-HTTPS rules for templated HTTP
  MCP URLs), `prerequisites` (external CLI binaries checked on `PATH`),
  `contributes` (instructions, rules, themes, tools, commands, views, surfaces, settings, layout,
  status items, automations, presets, triggers) and `locales` (`<lng>.json` tables; texts written
  as `%key%` resolve with `localize`, `en` is required). Each hook becomes a `hook` item named
  `<event-with-dashes>-<mode>`. Hooks, tools, triggers and runtime commands need a runtime.
  Rules, shortcuts and layout entries that collide across plugins are reported as `conflicts`.
  - **Commands** take one `handler`: `prompt` (exactly one of `template`, in pi syntax, or a
    markdown `file`), `runtime` (`fn`, a function the runtime exports), `view` (a view of the
    plugin) or `surface` (one of its `window`, `panel` or `overlay` surfaces; the host places the
    other surface types itself). A `view` or `surface` handler that names no such item of the
    plugin skips the command.
  - **Views** are drawn by the host and filled by the runtime; `home: true` offers one as a choice
    for the empty home screen.
  - **Surfaces** (`{name, kind, document, title?, window?, material?, tools?}`) are HTML documents.
    `toolRenderer`, `settings` (at most one per plugin), `overlay` and `homeEmpty` are embedded in
    a host page; `window` and `panel` stand alone, and only they take `window` (sizes of 200–4000
    points) and `material` (`glass` or `opaque`). A standalone document's file name must be one
    segment of letters, digits, `.`, `_` or `-` (no leading dot, not `api`), or the surface is
    skipped. `tools` (`<mcp server>/<tool>` of the plugin's own MCP servers) applies only to a
    `toolRenderer`. A field on the wrong type is reported and dropped.
  - **Settings** (`{schema}`) name a JSON Schema file the host renders as the plugin's settings.
    Atd treats a string property with `writeOnly: true` as a secret: it keeps the value in the
    keychain through the `SecretStore` under the key `settings.<key>` (a Claude `userConfig` key
    cannot contain a dot, so the two never share an entry), reports only whether it is set, and
    passes it to the runtime.
- **Claude Code**: `$ARGUMENTS[N]` and `$N` are 0-based in Claude's docs and become 1-based argument
  segments. `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${user_config.KEY}` and
  `${VAR:-default}` are substituted; sensitive config values are redacted from model-visible text.
  In an HTTP `url` or header, a process-environment `${VAR}` stays `${VAR}` (unless its `:-`
  default applies) for the MCP client to fill in when it connects.
- **pi packages**: the `pi` key selects resources exactly as pi does (globs, `!` exclusions);
  prompt templates become commands; extensions and themes are reported as unsupported.

## Fetching

| Source  | How                                                                                       | Pinned by                 |
| ------- | ----------------------------------------------------------------------------------------- | ------------------------- |
| local   | directory copy (no `.git`, `node_modules`)                                                | content hash              |
| git     | `isomorphic-git` shallow clone over HTTPS (optional `ref` and `subdir` via `#ref:folder`) | resolved commit           |
| npm     | registry packument + tarball, verified against `dist.integrity` (SRI)                     | exact version + integrity |
| catalog | catalog JSON + same-origin tarball, verified against strong SRI (`sha256`/`384`/`512`)    | exact version + integrity |

Symlinks that resolve outside the plugin are dropped before publishing. Limits: 50 MiB and 5000
files per bundle by default. `publish({ dir, taskId })` copies an agent-built directory like a
local source and records it as `{ kind: 'agent', taskId }`.

Because installing only copies or unpacks files and never compiles TypeScript or installs npm
dependencies, bundles distributed via Git, npm or a catalog must ship built outputs (such as
`.atd/build` from `atd plugin build`, or `plugin/` directly when declarative-only) with
`plugin.json` at the bundle root rather than raw `.ts` source.

Development mode is the host's: Atd can follow a plugin installed from a local folder, and after
each change it installs the folder again as a new revision through the same install path. A
reinstall that fails keeps the running revision. Installing only copies files, so the author's own
tools build the plugin's code. Atd's command line (`atd plugin push`, app-kit's README) builds
into the project's `.atd/build` and asks for a reinstall explicitly, queued behind any reinstall
that following the folder started; its first push only makes a `preview`, which Atd's Settings
shows through `readPreview` and installs once the user confirms it.

## Store

`registry.json` and `state.json` are schema version 2. Version 1 files are copied to
`registry.v1.json` and `state.v1.json` once, then upgraded on read. Garbage collection keeps
current revisions, published history, revisions frozen by running tasks and the host's
`retainedRevisions`.

Not supported yet: npm semver ranges (use an exact version or a dist-tag), private registries and
`.npmrc` auth, git credentials and proxies, third-party multi-catalog protocols.

## Development

```sh
pnpm --filter @atd/plugin-kit test
pnpm --filter @atd/plugin-kit typecheck   # also checks the pure entry without Node types
pnpm --filter @atd/plugin-kit build
```

## Non-goals

Third-party marketplace catalogs (`marketplace.json`), memory stores, and running anything: the kit
models and checks hooks, runtimes and surfaces, and the host executes them.
