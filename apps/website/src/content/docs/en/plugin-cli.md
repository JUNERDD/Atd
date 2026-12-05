---
title: atd command reference
description: Every atd plugin command with its arguments, JSON output and exit codes, and how atd finds the Atd it works with.
section: plugins
order: 7
updated: 2026-12-05
---

`atd` is the command line for building Atd plugins outside Atd, in your editor, terminal or coding agent. It runs the same staging, type check, build and review summary that Atd's own agent uses, then hands the result to Atd. It never installs, turns on, reviews, grants or trusts anything: those stay with the user in Atd.

Every Atd app from 0.13.0 ships `atd`. To walk through it once, start with [Build your first plugin](/docs/plugin-quickstart).

## Find atd

`atd` sits inside the app bundle:

```sh
/Applications/Atd.app/Contents/Resources/bin/atd --version
```

To put it on your `PATH`, link it. `atd` follows the link back to the app it came from:

```sh
ln -s "/Applications/Atd.app/Contents/Resources/bin/atd" ~/.local/bin/atd
```

`--version` prints the build and the host API this copy belongs to, or `{"build": …, "hostApi": "1.0.0"}` with `--json`:

```text
atd (build <build id>, host API 1.0.0)
```

> [!WARNING]
> Use the `atd` that came with your Atd. Never install a copy from elsewhere, or the plugin SDK from npm, in its place: the command and its SDK always match the Atd they came with.

### Which Atd it works with

Each copy of `atd` works with the Atd it came from, through that Atd's data folder:

| App                                 | Runs on                   | Data folder                                      |
| ----------------------------------- | ------------------------- | ------------------------------------------------ |
| Atd                                 | The app's own Node        | `~/Library/Application Support/AgentService`     |
| Atd Dev, a development build of Atd | The `node` on your `PATH` | `~/Library/Application Support/AgentService Dev` |

- `AI_AGENT_DATA_DIR` overrides the data folder of either.
- Commands that need Atd read two files there: `endpoint.json`, where Atd's service listens, and `auth/plugin-dev-token`, the plugin development token, which Atd replaces each time its service starts.
- The token reaches only the developer routes. They build, push and report, and approve nothing.
- When `atd` cannot find its Node or its command line, it exits with code 3.

## The project

A project is a folder with the plugin in `plugin/` and the command's own state in `.atd/`:

```text
my-plugin/
  plugin/          the plugin source
  tsconfig.json    points your editor at .atd/sdk
  .gitignore       ignores .atd/
  .atd/
    sdk/           type snapshot of this Atd's plugin SDK
    build/         the built bundle Atd installs from
    project.json   the plugin id and data folder of the last push
```

- `plugin/` holds what the manifest reference describes ([where the files live](/docs/plugin-manifest#where-the-files-live)).
- Keep your own tooling, such as `package.json`, lint configuration, tests or a README, beside `plugin/`. The build never sees it.
- Never commit `.atd/`.
- The project's root need not be the repository's. In a repository that holds other work, give the plugin project a folder of its own.

How a command finds the project:

- A command that takes `[dir]` uses that folder, which must be a project: it holds `plugin/plugin.json` or `.atd/project.json`. Without `[dir]`, it looks for a project from the working directory upward. Finding none exits 2.
- A command that takes `[id|dir]` uses a folder of that name when one exists, and otherwise a plugin id. Without either, it uses the project around the working directory.

### What the plugin folder may hold

When the plugin has code, a runtime or surfaces, the build refuses these in `plugin/`:

- package and build files: `package.json`, `package-lock.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `yarn.lock`, `vite.config.*`, `vitest.config.*`, `tailwind.config.*`, `postcss.config.*`, `tsconfig*.json` and `jsconfig.json`;
- hidden files, symbolic links, `node_modules`, executable files and special files;
- the CSS directives `@plugin`, `@config`, `@source` and `@reference`;
- more than 2000 files, a file over 8 MiB, or more than 16 MiB in all.

Surface folders are named like plugin parts. A plugin without code is copied as written, except that symbolic links and special files are refused and `.git` and `node_modules` are skipped.

## Commands at a glance

```text
atd plugin init [dir]
atd plugin types [dir]
atd plugin check [dir]
atd plugin build [dir]
atd plugin push [dir] [--wait <seconds>]
atd plugin dev [dir]
atd plugin status [id|dir]
atd plugin logs [id|dir] [--follow]
atd plugin reload [id|dir]
atd plugin slots [--slot <slot>]
atd plugin capabilities [--module <id>]
atd plugin skill export <skills-dir>
```

| Command        | Needs Atd running | What it does                                                           |
| -------------- | ----------------- | ---------------------------------------------------------------------- |
| `init`         | No                | Lays out a project with the starter plugin, never overwriting a file.  |
| `types`        | No                | Rewrites `.atd/sdk` from this Atd's SDK.                               |
| `check`        | No                | Builds and checks the plugin, keeping nothing.                         |
| `build`        | No                | Checks the plugin, then replaces `.atd/build`.                         |
| `push`         | Yes               | Builds in Atd, then opens the install review or reinstalls the plugin. |
| `dev`          | Yes               | Pushes after every change and prints the runtime log.                  |
| `status`       | Yes               | Install state, revision, review, runtime and diagnostics.              |
| `logs`         | Yes               | The plugin's runtime log.                                              |
| `reload`       | Yes               | Restarts the plugin's runtime.                                         |
| `slots`        | Yes               | The slots this Atd offers plugins.                                     |
| `capabilities` | Yes               | The capability modules and ops this Atd offers plugins.                |
| `skill export` | No                | Writes the `atd-plugin` skill for a coding agent.                      |

- Every command also takes `--json`.
- Each command takes only its own flags. A flag of another command, the wrong number of arguments or an unknown option exits 2.
- `atd --help` prints the usage and exits 0. `atd` with no command prints it and exits 2.

## Output and exit codes

### JSON output

- Without `--json`, `atd` prints text for people. Results go to stdout. Progress, such as `Building in Atd…`, and errors, as `atd: <message>`, go to stderr.
- With `--json`, it prints one JSON value per line on stdout and no progress. `logs --follow` and `dev` print a stream of them. An error prints `{"error": "<message>"}` on stdout.
- The JSON examples on this page are formatted across lines for reading.

### Exit codes

Branch on the exit code, then read the output for the details:

| Code | Meaning                                                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Done.                                                                                                                       |
| `1`  | A check, build or reinstall failed, a push was refused, or Atd answered an error.                                           |
| `2`  | Usage: an unknown command, flag or slot, a wrong argument, or no project.                                                   |
| `3`  | Atd is not running for that data folder, must be reopened, or refused the token; or a local build cannot start its sandbox. |
| `4`  | Waiting for the user in Atd: a review, an install or turning the plugin on.                                                 |

The causes of exit 3, with what to do:

- Atd is not running for the data folder: open Atd and retry.
- The running Atd is another build than this `atd`, because it was updated or rebuilt: quit and reopen Atd, then retry.
- Atd refused the plugin development token, usually because it just restarted: retry.
- A local `check` or `build` ran inside another sandbox: open Atd and retry ([where the build runs](#where-the-build-runs)).

## init

```sh
atd plugin init my-plugin
```

`init` creates the folder when it is missing, then lays out a project in it without overwriting anything:

- `plugin/` with the starter plugin, only when `plugin/` is missing or empty. Otherwise it keeps `plugin/` as it is.
- `tsconfig.json`, which points your editor at the SDK types. If one exists, `init` keeps it and notes that your editor may not see the SDK types: give the plugin project a folder of its own, such as `atd plugin init atd-plugin`.
- A `.atd/` line in `.gitignore`, unless a line already ignores it.
- `.atd/sdk/`, the type snapshot.

The starter is a plugin named `hello`, version 0.1.0, with `engines.atd` set to `^1.0.0`. Its one command, Say hello, runs a runtime function that shows a notification, so it declares the `notifications.show` capability. `init` prints:

```text
Plugin project: /Users/me/my-plugin
Wrote:
  plugin/plugin.json
  plugin/runtime/index.ts
  tsconfig.json
  .gitignore
  .atd/sdk/
Next: edit plugin/, then `atd plugin check` and `atd plugin push`.
```

With `--json`:

```json
{
  "project": "/Users/me/my-plugin",
  "written": [
    "plugin/plugin.json",
    "plugin/runtime/index.ts",
    "tsconfig.json",
    ".gitignore",
    ".atd/sdk/"
  ],
  "kept": [],
  "notes": []
}
```

## types

```sh
atd plugin types
```

`types` rewrites `.atd/sdk` from the SDK of the Atd this `atd` came with and prints `Wrote <folder> (<size> MB).`, or `{"dir": …, "bytes": …}` with `--json`. The snapshot gives your editor the types of the plugin SDK and the packages it uses, so there is nothing to install. Run `types` after Atd updates: `check` notes when the snapshot is missing or belongs to another build.

## check and build

```sh
atd plugin check
atd plugin build
```

`check` stages `plugin/`, builds it, type-checks the code and validates the manifest, then keeps nothing. `build` does the same and replaces `.atd/build` with the new bundle in one step; a failed build keeps the previous one. Both exit 0 when the report's `ok` is true, and 1 otherwise. When you share a plugin that has runtime code or surfaces, publish the built bundle from `.atd/build` rather than the raw project root ([Install, share and publish plugins](/docs/plugin-publishing#publish-from-atd-build)).

### Where the build runs

- While Atd is open, `check` and `build` run in its service, and the report says `ran in Atd` (`"ran": "service"`).
- Otherwise they run in `atd` itself, in a macOS sandbox, and the report says `ran locally` (`"ran": "local"`).
- A local build cannot start inside another sandbox, such as a coding agent's. It exits 3, and the same command succeeds once Atd is open.

### The report

For the starter plugin, `check` prints:

```text
check passed: hello 0.1.0 (ran in Atd)
Type check: no errors.
Installing it asks the user to review:
  kinds: command
  runtime: runtime/index.mjs (activation: none; resident: no)
  capabilities: notifications.show (Shows the greeting when you run Say hello.)
  internet hosts: none
  hooks: none
  executables: command:say-hello, runtime:runtime/index.mjs
```

A failed check starts with `check failed:` and lists `Errors:`. Other sections appear when they have something to say: `Builder output (end):`, type errors, `Manifest diagnostics:`, `Notes:`, and for `build`, a last `Built:` line with the bundle's folder.

With `--json`, the report is one object:

| Field                 | Meaning                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `ok`                  | False only when the source is refused, the build fails, or the bundle disagrees with its manifest.                              |
| `ran`                 | `service` or `local`.                                                                                                           |
| `project`             | The project folder.                                                                                                             |
| `pluginId`, `version` | From `plugin.json`, once it reads as a manifest.                                                                                |
| `errors`              | Why `ok` is false.                                                                                                              |
| `log`                 | The end of the builder's output when the build failed.                                                                          |
| `typecheck`           | `{ok, errorCount, errors, failure?}`: at most 50 errors, as `file:line:column TSxxxx message` with paths relative to `plugin/`. |
| `diagnostics`         | Problems in the bundle, such as skipped parts, as `<level> <code> <path>: <message>`.                                           |
| `notes`               | Hints, such as built surfaces nothing uses or a type snapshot from another build.                                               |
| `review`              | What installing asks the user to accept: `kinds`, `capabilities`, `netHosts`, `anyHost`, `hooks`, `runtime` and `executables`.  |
| `output`              | For `build`, the bundle's folder, `<project>/.atd/build`.                                                                       |

> [!NOTE]
> Type errors and manifest diagnostics never make `ok` false, but a skipped part is missing from the plugin you install. Read both before you push.

Two errors come from the bundle disagreeing with its manifest: `runtime/index.ts` exists but `runtime.entry` is not `runtime/index.mjs`, or the manifest declares `runtime` without `runtime/index.ts`.

## push

```sh
atd plugin push
atd plugin push --wait 300
```

`push` needs Atd. Atd builds the project, then hands the bundle in `.atd/build` to the user: the first push opens the install review, and later pushes reinstall the plugin. `push` records the plugin id and the data folder in `.atd/project.json`. It prints the build report, then a line about what happened.

### What push answers

Each answer has a `state`, the `pluginId` and `build`, the build report:

| `state`              | Exit | What happened                                                                                                                                 | What comes next                                       |
| -------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `review-requested`   | 4    | The plugin is not installed from this folder yet. Atd opened its install review, and `shown` says whether it could.                           | The user installs and turns it on in the review.      |
| `installed-disabled` | 4    | It is installed from this folder and off, and the push brought no new revision.                                                               | The user turns it on in Settings › Extensions.        |
| `updated`            | 0    | The new revision is installed. `enabled` keeps the user's choice.                                                                             | Nothing, if `enabled` is true.                        |
| `needs-review`       | 4    | The new revision asks for more than the user reviewed. Atd opened the plugin's page, and only the reviewed scope runs until the user accepts. | The user reviews it on the plugin's page.             |
| `reinstall-failed`   | 1    | The reinstall failed, and the running revision stays.                                                                                         | Read `failure.message`, fix the cause and push again. |

The other fields, by state:

- `review-requested`: `previewId` and `shown`.
- `installed-disabled`: `revision`, and `enabled`, which is false.
- `updated`: `revision` and `enabled`.
- `needs-review`: `revision`, `enabled` and `shown`.
- `reinstall-failed`: `failure`, with `message`, `at` and `keptRevision`.

When `shown` is false, Atd could not open the review. Install the plugin from Settings › Extensions › Add › Install plugin, with the project's `.atd/build` folder as the source.

When the build itself fails, `push` prints only the build report and exits 1.

### Refused pushes

A push is refused with exit 1 and nothing is installed. The answer is `{reason, pluginId, message, build}`, and `reason` is one of:

- `name-conflict`: a plugin with the same `name` is installed from another source.
- `other-folder`: the plugin is installed from a different folder.

### Waiting for the user

With `--wait` and a whole number of seconds above 0, a push that would exit 4 keeps checking once a second until the plugin is installed, reviewed and on. It then prints the plugin's status and exits 0. When the time runs out, it exits 4.

## dev

```sh
atd plugin dev
```

`dev` pushes the plugin, then pushes again after every change under `plugin/`, printing the runtime log until you stop it:

- It pushes once at the start, then 300 ms after the last change. Changes in `.git` and to `.DS_Store` files are ignored.
- Pushes run one at a time. A change during a push brings one more push after it.
- It prints the runtime log lines that arrive after it started.
- A failed build or a refused push is printed, and the next change tries again.
- Ctrl-C ends it with exit 0. If Atd goes away, it ends with exit 3.
- With `--json`, each push answer prints as `{"push": …}` and each log line as `{"log": …}`.

## status

```sh
atd plugin status
atd plugin status hello
```

`status` reports what Atd knows about a plugin installed from a local folder. For a plugin that is not installed yet, it answers this and exits 0:

```json
{ "pluginId": "hello", "installed": false, "state": "not-installed" }
```

For an installed plugin, the answer has `"installed": true` and `"state": "installed"`, plus:

| Field                  | Meaning                                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pluginId`, `revision` | The plugin and its installed revision.                                                                                                                                                      |
| `enabled`              | Whether it is on.                                                                                                                                                                           |
| `review`               | `reviewed`, or `needs-review` when the revision asks for more than the user accepted.                                                                                                       |
| `development`          | `sourcePath`, the folder it is installed from; `follow`, whether Atd follows that folder; `state`, which is `idle`, `watching` or `reinstalling`; and `failure`, the last failed reinstall. |
| `runtime`              | The runtime's status, when the plugin has one.                                                                                                                                              |
| `runtimeLog`           | The latest runtime log lines, at most 200.                                                                                                                                                  |
| `diagnostics`          | Problems in the installed plugin.                                                                                                                                                           |

The runtime's status includes `state` (`stopped`, `starting`, `running`, `stopping` or `failed`), `tier` (`sandboxed` or `trusted`), `trust` (`notEligible`, `untrusted`, `trusted` or `changed`), `resident`, and `failure` with a `code` and `message` when it last failed.

`status`, `logs` and `reload` work only on plugins installed from a local folder; for any other plugin they exit 1.

## logs and reload

```sh
atd plugin logs
atd plugin logs --follow
atd plugin reload
```

- `logs` prints the runtime log Atd keeps, one line each as `<time> <level> <revision>: <message>`, with the revision cut to 12 characters.
- With `--json`, `logs` prints `{lines, next}`: at most 200 lines, each `{seq, at, revision, level, message}`, where `level` is `info`, `warn` or `error`.
- `--follow` checks once a second and prints each new line as it arrives, as one JSON object per line with `--json`. It waits quietly while the plugin is not installed, and Ctrl-C ends it with exit 0.
- `reload` restarts the plugin's runtime and prints its status, `Restarted the runtime of hello.` and a `Runtime:` line, or the runtime status object with `--json`.
- `logs` and `reload` on a plugin that is not installed exit 1.

## slots and capabilities

```sh
atd plugin slots
atd plugin slots --slot panelHeader
atd plugin capabilities
atd plugin capabilities --module net
```

These ask the running Atd what it offers plugins. Both print JSON with or without `--json`: indented without it, on one line with it. An unknown slot or module exits 2.

- `slots` lists `slots`, each with its id (`slot`), what it `accepts`, its built-in entries (`builtins`, each `{id, hideable}`), `pluginIndex`, `replaceable`, `source` and `layoutPage`, plus `commandPlacements` and `layoutIds`. `--slot` answers one slot, `toolResult:<tool>` included. [Commands, views and surfaces](/docs/plugin-interface) explains them.
- `capabilities` starts with `declare`, a short summary of how to declare ops and what each tier asks. Then `modules` lists each module, such as `net` or `notifications`, with `module`, `host`, `available`, `ops` and `events`.
- Each op lists its `tier`, `effect`, `consumers`, `timeoutMs`, `maxInputBytes` and `maxOutputBytes`, and says when it is unavailable. `--module` adds each op's input and output schemas.

Declare every op your plugin calls in `plugin.json` ([capabilities](/docs/plugin-manifest#capabilities)).

## skill export

```sh
atd plugin skill export ~/agent-skills
```

`skill export` writes the `atd-plugin` skill, which teaches a coding agent this workflow, into `<skills-dir>/atd-plugin/`: `SKILL.md`, and `references/` with `example.md`, `hooks.md`, `layers.md`, `manifest.md`, `sdk.md`, `surfaces.md` and `ui.md`.

- It works while Atd is closed.
- It refuses a target folder that exists and is not empty, with exit 2.
- Exporting into `~/.agents/skills` works but warns that Atd's own agent reads that folder too.
- With `--json`, it prints `{skill, files, warnings}`.

[Build plugins with a coding agent](/docs/plugin-coding-agents) covers what the skill teaches and how to sandbox the agent.
