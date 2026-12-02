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
- **Installs** from a local path, a git URL (pinned to the resolved commit) or an npm spec
  (verified against the registry's SRI integrity) into immutable, content-addressed revisions, and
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
- No bundle format defines signing. Integrity is limited to the git commit and the npm tarball
  integrity; the install preview lists executables, URLs, the runtime, capabilities, hooks and
  `net.fetch` hosts (`anyHost` flags a bare `*`) for review.
- Each revision has a fingerprint: `permissionsHash` (SHA-256 of the canonical JSON of its
  permissions and executables), its sorted executables, and a content hash per instruction, rule,
  hook and tool. The runtime counts as one executable by entry path only (`runtime:<entry>`), so
  code that changes within the declared permissions needs no new review; the content hash of the
  entry's directory is kept apart as `runtimeContentHash` for the host's trusted tier.
- `state.reviews` keeps the scope the user last reviewed per plugin; a fresh install from a local,
  git or npm source records it. A revision outside that scope (or, without a record, outside the
  baseline of skills, agents, commands and MCP servers with no permissions) is `needs-review`:
  only the items the reviewed scope still covers stay effective until the host calls
  `acceptReview` with the revision and hash the user saw. A narrower revision stays reviewed.
- `engines.atd` is checked with semver against the host's `hostApiVersion`; a plugin whose range
  rejects it cannot be turned on (`PluginEngineError`) and all its items are blocked.
- An agent publish is never reviewed implicitly and cannot be updated from its source; the task
  publishes again instead.
- Imported but never executed: Claude hooks, `bin/`, LSP, output styles, `` !`cmd` `` prompt
  blocks, pi extensions and themes. They are reported as diagnostics.

## Naming

Items of installed plugins are qualified as `<plugin>:<item>` (`installedItemName`), so plugins
cannot shadow each other or the host. A `skill`-format plugin (a bare Agent Skills folder) keeps its
skill's bare name. Nested component paths are flattened with `-` (`commands/db/migrate.md` becomes
`db-migrate`). Hosts find an item's plugin through `pluginId`, never by parsing names.

## Format notes

- **Agent Plugins 1.0**: closed manifest schema; unknown fields are reported and ignored;
  `extensions` namespaces other than `best.atd` are reported as unsupported. Only `${PLUGIN_ROOT}`
  and `${PLUGIN_DATA}` are substituted, in stdio `args`, `env` values and `cwd`.
- **Atd extension** (`extensions["best.atd"]`, files under `best.atd/`): closed schema, unknown
  fields reported and ignored, every path realpath-checked. It declares `engines.atd`, a `runtime`
  (`entry`, `activation`, `resident`), `permissions` (`capabilities` as `{op, hosts?, purpose}`,
  `hosts` only for `net.fetch`; `hooks` as `{event, mode, priority, scopes?, volatile?}`),
  `contributes` (instructions, rules, themes, tools, commands, views, surfaces, settings, layout,
  status items, automations, presets, triggers) and `locales` (`<lng>.json` tables; texts written
  as `%key%` resolve with `localize`, `en` is required). Each hook becomes a `hook` item named
  `<event-with-dashes>-<mode>`. Hooks, tools, triggers and runtime commands need a runtime.
  Rules, shortcuts and layout entries that collide across plugins are reported as `conflicts`.
- **Claude Code**: `$ARGUMENTS[N]` and `$N` are 0-based in Claude's docs and become 1-based argument
  segments. `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${user_config.KEY}` and
  `${VAR:-default}` are substituted; sensitive config values are redacted from model-visible text.
  In an HTTP `url` or header, a process-environment `${VAR}` stays `${VAR}` (unless its `:-`
  default applies) for the MCP client to fill in when it connects.
- **pi packages**: the `pi` key selects resources exactly as pi does (globs, `!` exclusions);
  prompt templates become commands; extensions and themes are reported as unsupported.

## Fetching

| Source | How                                                                   | Pinned by                 |
| ------ | --------------------------------------------------------------------- | ------------------------- |
| local  | directory copy (no `.git`, `node_modules`)                            | content hash              |
| git    | `isomorphic-git` shallow clone over HTTPS                             | resolved commit           |
| npm    | registry packument + tarball, verified against `dist.integrity` (SRI) | exact version + integrity |

Symlinks that resolve outside the plugin are dropped before publishing. Limits: 50 MiB and 5000
files per bundle by default. `publish({ dir, taskId })` copies an agent-built directory like a
local source and records it as `{ kind: 'agent', taskId }`.

## Store

`registry.json` and `state.json` are schema version 2. Version 1 files are copied to
`registry.v1.json` and `state.v1.json` once, then upgraded on read. Garbage collection keeps
current revisions, published history, revisions frozen by running tasks and the host's
`retainedRevisions`.

Not supported yet: npm semver ranges (use an exact version or a dist-tag), private registries and
`.npmrc` auth, git credentials and proxies, marketplace catalogs.

## Development

```sh
pnpm --filter @atd/plugin-kit test
pnpm --filter @atd/plugin-kit typecheck   # also checks the pure entry without Node types
pnpm --filter @atd/plugin-kit build
```

## Non-goals

Marketplace catalogs (`marketplace.json`), memory stores, and running anything: the kit models
and checks hooks, runtimes and surfaces, and the host executes them.
