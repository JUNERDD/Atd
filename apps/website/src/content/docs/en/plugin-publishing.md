---
title: Install, share and publish plugins
description: Install plugins from the marketplace, Git, npm or a folder, understand install reviews and updates, share built bundles, and submit to atd.best/plugins.
section: plugins
order: 9
updated: 2026-12-05
---

You can install an Atd plugin from the official marketplace, a public Git repository, an npm package or a local folder. When you build a plugin of your own, you can share it directly over Git or npm without waiting for any review, or submit it to the curated marketplace at [atd.best/plugins](/plugins).

## Install a plugin

Open **Settings › Extensions › Add › Install plugin** in Atd, paste a source into **Source**, choose **Fetch**, read the install review, then choose **Install**.

| Source             | Example input                                              | Pinned by               |
| ------------------ | ---------------------------------------------------------- | ----------------------- |
| Plugin marketplace | `https://atd.best/plugins/safe-commands`                   | Catalog version and SRI |
| Git repository     | `https://github.com/owner/repo.git#main:plugins/my-plugin` | Resolved Git commit SHA |
| npm package        | `@scope/my-plugin@1.0.0` or `my-plugin`                    | Registry tarball SRI    |
| Local folder       | `/Users/me/my-plugin/.atd/build`                           | Content hash            |

### Official plugins marketplace

Browse curated plugins at [atd.best/plugins](/plugins) (or [atd.best/zh/plugins](/zh/plugins)). Each plugin page lists its contents, capabilities, internet hosts and an interactive preview before you install anything.

- Choose **Install in Atd** on the page to open the install review in Atd through the `atd://plugins/<slug>` link.
- Or paste `https://atd.best/plugins/<slug>` (or `atd:<slug>`) into **Source** in **Settings › Extensions › Add › Install plugin**.
- Atd reads the catalog index at `https://atd.best/plugins/catalog.json`, downloads the plugin archive from the same origin, and checks its SHA-512 SRI integrity hash before showing the review.

### Git repository

Paste any public HTTPS repository URL into **Source**. Atd performs a shallow clone without running Git hooks and pins the installation to the resolved commit SHA.

```text
https://github.com/owner/repo.git
https://github.com/owner/repo.git#v1.2.0
https://github.com/owner/repo.git#main:plugins/my-plugin
https://github.com/owner/repo.git#:dist
```

- Append `#ref` for a branch, tag or full 40-character commit SHA.
- Append `#ref:folder` to install a subfolder from that ref, or `#:folder` to install a subfolder from the repository's default branch.
- Only `https://` URLs are supported. SSH URLs, Git credentials and proxies are not supported.

### npm package

Enter a package name from the public npm registry (`https://registry.npmjs.org`), optionally prefixed with `npm:`:

```text
my-plugin
my-plugin@1.2.0
@scope/my-plugin
@scope/my-plugin@latest
```

- Pin an exact version (such as `@1.2.0`) or a dist-tag (such as `@latest`). Semver ranges like `^1.0.0`, private registries and `.npmrc` credentials are not supported.
- Atd downloads the package tarball directly, verifies it against the registry's SRI integrity hash (`dist.integrity`) and extracts its files without running npm or any lifecycle scripts (`preinstall`, `postinstall` or similar).

### Local folder

Enter an absolute path (such as `/path/to/my-plugin/.atd/build`) to a folder containing a built plugin bundle. Relative paths and `~/…` are not accepted.

- Atd copies regular files (up to 50 MiB and 5,000 files), skipping `.git` and `node_modules` and dropping symlinks that point outside the folder.
- Plugins installed from a local folder show a **Development** card on their page in **Settings › Extensions**, with **Follow source folder** (reinstalls and reloads automatically after changes) and **Reinstall now**.

## Install review, updates and trust

Every install source goes through the same normalization and review pipeline.

### What the install review checks

Nothing runs during install, and newly installed plugins always start turned off. Before you choose **Install**, Atd displays:

- metadata and provenance: format, version, license, author, source, pinned commit or version, and SRI integrity hash;
- contents grouped by kind (skills, commands, rules, instructions, hooks, tools, views, surfaces, themes, MCP servers and more);
- runtime details: entry point, sandbox isolation, and whether the plugin asks to keep running in the background;
- capabilities with their stated purposes, grouped by consent tier;
- internet hosts declared for `net.fetch` (`*` is flagged as any website);
- hooks with their modes and scopes, local stdio MCP programs, remote MCP URLs, and scripts inside skills;
- any skipped parts or unsupported features under **Not imported**.

After installing, open the plugin in **Settings › Extensions** and choose **Turn on**. Each capability is asked for once when needed, and any local stdio MCP server requires your explicit approval before it starts.

### Updates and permission changes

Open an installed plugin in **Settings › Extensions** and choose **Update** to fetch the latest revision from its recorded source.

- Updates keep your saved settings, on/off state and prior approvals.
- If another plugin with the same `name` is already installed from a different source, Atd refuses the install instead of overwriting it.
- An update whose permissions stay within what you already reviewed applies right away, including runtime code changes that add no new capabilities, hosts, hooks or executables.
- An update that adds a capability, widens `net.fetch` hosts, adds a hook, adds a new executable or introduces a new kind of part enters **Needs review**: until you choose **Accept changes** on the plugin's page, Atd runs only what you previously approved.

### Trust and integrity

No plugin bundle format defines cryptographic signing. The pinned Git commit SHA or the npm or marketplace SRI integrity hash is the only proof that the installed files match what the source published, so install plugins only from sources you trust.

> [!NOTE]
> **Trust this plugin** (running a plugin outside the sandbox) is available only for plugins installed from a local folder or built by Atd's own agent. Plugins installed from Git, npm or the marketplace always run sandboxed and can never be trusted.

## Share a plugin you built

You do not need approval or a marketplace listing to share a plugin. Anyone can install your plugin from a public Git repository or the public npm registry right away.

### Why not to share a raw project root

A project created by `atd plugin init` keeps your TypeScript source under `plugin/` and writes the built bundle into `.atd/build`, which `.gitignore` excludes.

> [!WARNING]
> Do not tell users to install a raw `atd plugin init` repository root when your plugin has runtime code or custom surfaces. Atd installs built bundles only: it never compiles `runtime/index.ts`, never builds `surfaces/`, never runs `npm install`, and skips `node_modules`.

If a user installs `plugin/` directly when `plugin.json` points to `runtime/index.mjs` or built `surfaces/<name>/index.html`, those files are missing and the runtime or surface fails to load.

### Publish from .atd/build

Build and check your plugin first, and make sure `check` reports zero errors, zero type errors and zero manifest diagnostics:

```sh
atd plugin check
atd plugin build
```

`.atd/build` now holds a complete, installable bundle: `plugin.json`, declarative files, the bundled `runtime/index.mjs`, built `surfaces/`, and a `source/` snapshot that Atd's own agent uses when editing agent-built plugins. Publish the contents of `.atd/build` (you may omit `source/` when publishing cleanly):

- **Via Git (subfolder):** Copy the built files into a committed folder such as `dist/` or `plugins/my-plugin/`, commit and push, then share `https://github.com/owner/repo.git#main:dist` (or pin a tag such as `#v1.0.0:dist`).
- **Via Git (release branch or tag):** Publish the built files at the root of a dedicated release branch or tag so users install `https://github.com/owner/repo.git#v1.0.0`.
- **Via npm:** Copy the built files into a staging directory outside `plugin/`, add a `package.json` beside `plugin.json` with `name`, `version`, `license` and `files`, and run `npm publish`. Users then install `my-plugin` or `@scope/my-plugin@1.0.0`.

```json title="publish-dir/package.json"
{
  "name": "@scope/my-plugin",
  "version": "1.0.0",
  "description": "Short summary of what the plugin adds to Atd.",
  "license": "MIT",
  "files": [
    "plugin.json",
    "runtime/",
    "surfaces/",
    "locales/",
    "settings.schema.json"
  ]
}
```

Keep `package.json` outside `plugin/` in your source project, because `atd plugin build` refuses `package.json` inside `plugin/`. In the published npm package, placing `package.json` beside `plugin.json` works cleanly because Atd detects Agent Plugins 1.0 (`plugin.json`) before checking `package.json`.

### Pure declarative plugins

If your plugin has no `runtime/` and no `surfaces/` (for example, only instructions, rules, prompt commands, themes, skills, automations or MCP servers), there is nothing to compile. The `plugin/` folder is already a ready-to-install bundle, so users can install it directly with a URL such as `https://github.com/owner/repo.git#main:plugin`.

### Pre-publish checklist

Before sharing a link or publishing a release:

- Run `atd plugin check` and fix every error, type error and manifest diagnostic.
- Keep `name` stable once people install the plugin, and never use a reserved app id (`app-` followed by ten lowercase letters or digits).
- Set `extensions["best.atd"].engines.atd` (for Atd 0.13.0, `"^1.0.0"`), plus `version`, `description`, `license`, `author` and `repository`.
- Remove unused capabilities and tighten `net.fetch` `hosts` to the exact domains you call; avoid `*` unless the user supplies the URLs.
- Keep every token, key or password in a `writeOnly: true` setting, never hardcoded in source files.
- Never require **Trust this plugin** or the `context.rewrite` hook: plugins installed from Git, npm or the marketplace cannot be trusted.
- Test installing the published Git URL or npm package in Atd from **Settings › Extensions › Add › Install plugin** and read the install review as a user will.

## Compatible external formats

In addition to native Atd plugins, Atd's installer normalizes three external formats. Everything Atd cannot safely import is skipped and listed under **Not imported** during review and on the plugin's page; skipped code is never executed.

| Format             | Detected by                              | Imported into Atd                                      | Skipped and reported (never executed)                    |
| ------------------ | ---------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------- |
| Agent Plugins 1.0  | `plugin.json` with `agent-plugins.org`   | `skills/`, `mcp.json`, `extensions["best.atd"]`        | Other `extensions` namespaces and reverse-domain folders |
| Claude Code plugin | `.claude-plugin/plugin.json` or its dirs | `skills/`, `agents/`, `commands/`, `.mcp.json`, config | Claude `hooks`, `bin/`, LSP, output styles, `` !`cmd` `` |
| pi package         | `package.json` with `pi` or `pi-package` | Folder `skills` (`SKILL.md`), `prompts`                | pi `extensions`, `themes`, standalone markdown skills    |
| Bare Agent Skill   | Root `SKILL.md`                          | Single skill (keeps bare skill name)                   | Inline `` !`cmd` `` shell blocks (kept as text)          |

### Agent Plugins 1.0

Detected when `plugin.json` declares a `https://agent-plugins.org/schemas/1.x.y/plugin.schema.json` `$schema`. Atd imports `skills/`, `mcp.json` (substituting `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` in stdio `args`, `env` and `cwd`), and `extensions["best.atd"]`. Other `extensions` entries and reverse-domain directories (such as `com.example/`) are reported as diagnostics and ignored.

### Claude Code plugins

Detected by `.claude-plugin/plugin.json`, or by a manifest-less folder containing standard directories (`commands/`, `agents/`, `skills/` or `.mcp.json`).

- Imports `skills/`, `agents/` (as subagents), `commands/` (converting 0-based `$ARGUMENTS[0]` and `$0` placeholders to Atd's 1-based `$1`), `.mcp.json` (or inline `mcpServers`), and `userConfig` (substituting `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${user_config.KEY}` and `${VAR:-default}`).
- Reports as diagnostics and never runs: Claude `hooks`, `bin/`, `.lsp.json` and `lspServers`, `output-styles` and `outputStyles`, `workflows`, `channels`, `settings` and `settings.json`, `themes`, `monitors`, `dependencies`, `experimental`, and inline `` !`cmd` `` shell execution blocks inside skills or commands.

### pi packages

Detected by a `package.json` with a `pi` object or the `pi-package` keyword.

- Imports skill folders containing `SKILL.md` and prompt files listed under `prompts`, honoring `pi` array globs and `!` exclusions.
- Reports as diagnostics and never runs: pi `extensions`, `themes`, and standalone `.md` skill files outside a `SKILL.md` folder.

### Bare Agent Skills

Detected when a folder contains `SKILL.md` at its root without a plugin manifest. Atd imports the single skill and keeps its bare skill name (instead of qualifying it as `<plugin>:<skill>`). Inline `` !`cmd` `` shell command blocks are reported under **Not imported**, kept as plain text, and never executed.

## Submit to the official marketplace

The official catalog at [atd.best/plugins](/plugins) is curated in the [Atd repository on GitHub](https://github.com/JUNERDD/Atd) under `apps/website/plugins/<slug>/`. Submitting there is optional and reviewed through a pull request.

### What a marketplace entry holds

Each plugin lives in `apps/website/plugins/<slug>/`, where `<slug>` matches `plugin.json`'s `name` (lowercase letters, digits and single hyphens, no dots, and never an `app-` user-app id):

```text
apps/website/plugins/<slug>/
  bundle/
    plugin.json           built Agent Plugins 1.0 manifest with a non-empty version
    runtime/index.mjs     built runtime (if the plugin has code)
    surfaces/             built surfaces (if the plugin has surfaces)
    locales/              translations (if localized)
  market.yaml             marketplace metadata and bilingual listing copy
```

- `bundle/` must be a built Agent Plugins 1.0 bundle with a non-empty `version`, zero error or warning diagnostics, and valid theme definitions if it contributes themes.
- `market.yaml` sets `category` (`safety`, `productivity`, `integrations` or `appearance`), a unique positive integer `order`, an `updated` date (`YYYY-MM-DD`), and both `en` and `zh` sections (`title`, `tagline`, `summary`, `overview`, 3 to 4 `uses` objects with `title` and `text`, and a `demo` unless the plugin contributes a theme, whose palettes are previewed automatically).

```text title="apps/website/plugins/my-plugin/market.yaml (outline)"
category: productivity
order: 10
updated: '2026-12-05'

en:
  title: My Plugin
  tagline: One-line pitch for the card.
  summary: Short explanation shown in the hero.
  overview: Longer description of how it behaves in Atd.
  uses:
    - title: First workflow
      text: First concrete workflow it enables.
    - title: Second workflow
      text: Second concrete workflow it enables.
    - title: Third workflow
      text: Third concrete workflow it enables.
  demo:
    surface: panel
    caption: Short description of the preview.
    steps:
      - user: Example prompt or action.
      - agent: How Atd responds with the plugin on.

zh:
  title: 我的插件
  tagline: 卡片上的一句话介绍。
  summary: 详情页顶部的简短说明。
  overview: 插件在 Atd 中的详细行为说明。
  uses:
    - title: 第一个场景
      text: 第一个具体使用场景。
    - title: 第二个场景
      text: 第二个具体使用场景。
    - title: 第三个场景
      text: 第三个具体使用场景。
  demo:
    surface: panel
    caption: 预览场景的简短说明。
    steps:
      - user: 示例输入或操作。
      - agent: 开启插件后 Atd 的回应。
```

A `demo` sets `surface` to `panel`, `desktop` or `home`, with 1 to 7 single-key steps using `user`, `agent`, `tool`, `ask`, `blocked`, `command`, `notification`, `status` or `list`.

### Validate and open a pull request

Run the website build locally from the Atd repository to validate your entry before opening a pull request:

```sh
pnpm --filter @atd/website build
```

The build normalizes `bundle/`, checks `market.yaml` and any theme files against the marketplace schema, packs a deterministic `.tar.gz` archive, computes its SHA-512 SRI hash for `catalog.json`, and prerenders both the English and Chinese plugin pages. Once the build passes, open a pull request to `JUNERDD/Atd` with your `apps/website/plugins/<slug>/` folder and a short note explaining what the plugin does.
