---
title: Build your first plugin
description: Create a plugin project with the atd command, check it, push it to Atd, install and turn it on, then iterate with live pushes and logs.
section: plugins
order: 2
updated: 2026-12-05
---

This guide takes you from an empty folder to a plugin running in Atd. You set up a project with `atd`, the command that comes with Atd, turn its starter into a small plugin of your own, hand it to Atd, and learn the loop you use for every change after that.

## Before you start

- Atd 0.13.0 or later, on macOS 15 or later. The command line comes with it.
- An editor with TypeScript support. The project points it at the plugin SDK's types.
- An idea of what your plugin should be. If you have not decided which layer each part belongs to, read [the four layers](/docs/plugins#the-four-layers) first.

`atd` runs on the Node.js inside Atd and builds with the SDK that comes with it, so you need no Node.js, npm package or SDK of your own.

## Put atd on your PATH

Atd keeps the command inside its app bundle. Link it into a folder on your `PATH`:

```sh
mkdir -p ~/.local/bin
ln -s "/Applications/Atd.app/Contents/Resources/bin/atd" ~/.local/bin/atd
atd --version
```

`atd --version` prints the Atd build the command belongs to and its plugin API version, `1.0.0`. If your shell does not find `atd`, add `~/.local/bin` to your `PATH`, or call the command by its full path.

> [!NOTE]
> The command always works with the Atd it came with, so link the copy of Atd you run. The [atd command reference](/docs/plugin-cli) covers other copies and data directories.

## Create a project

```sh
atd plugin init hello-plugin
cd hello-plugin
```

`init` creates the folder when it is missing and lays out the project. It never overwrites a file.

| Path            | What it holds                                                                         | Commit it |
| --------------- | ------------------------------------------------------------------------------------- | --------- |
| `plugin/`       | The plugin's source, starting as a small working plugin                               | Yes       |
| `tsconfig.json` | Editor settings that point at the SDK types; `check` decides what is correct          | Yes       |
| `.gitignore`    | A line that ignores `.atd/`                                                           | Yes       |
| `.atd/`         | The command's own state: the SDK types in `.atd/sdk`, later the build in `.atd/build` | No        |

Keep everything else the project needs, such as `package.json`, lint configuration, a README or tests, outside `plugin/`. The build refuses configuration files there and copies every other file in it into the plugin. Never edit or commit `.atd/`.

In a repository that holds other work, give the plugin a folder of its own, such as `atd plugin init atd-plugin`. When `init` finds an existing `tsconfig.json`, it leaves it alone and says so; your editor may then not see the SDK types.

## Read the starter plugin

The starter is a working plugin named `hello`:

- `plugin/plugin.json` declares one command, Say hello, whose handler is the runtime function `sayHello`. It also declares the one capability the code uses, `notifications.show`, with the purpose you will read in the review.
- `plugin/runtime/index.ts` default-exports `definePlugin({ … })`. Its `sayHello` counts greetings in the plugin's key-value storage and shows a notification.

A runtime command opens no conversation and shows no result, so it reports through a capability, here a notification.

## Make the plugin yours

Every change starts in `plugin.json`: name each part and each capability there, then write the code. The runtime may register only the functions the manifest declares; anything else stops it from starting.

### Start with the manifest

Rename the plugin to `greeter` and add a second command that resets the count:

```json title="plugin/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "greeter",
  "version": "0.1.0",
  "description": "Greets you and counts the greetings.",
  "extensions": {
    "best.atd": {
      "engines": { "atd": "^1.0.0" },
      "runtime": { "entry": "runtime/index.mjs" },
      "permissions": {
        "capabilities": [
          {
            "op": "notifications.show",
            "purpose": "Shows greetings and confirms a reset."
          }
        ]
      },
      "contributes": {
        "commands": [
          {
            "name": "say-hello",
            "title": "Say hello",
            "description": "Greets you and counts the greetings.",
            "argumentHint": "[name]",
            "handler": { "kind": "runtime", "fn": "sayHello" }
          },
          {
            "name": "reset-greetings",
            "title": "Reset greetings",
            "description": "Starts the count again.",
            "handler": { "kind": "runtime", "fn": "resetGreetings" }
          }
        ]
      }
    }
  }
}
```

- `name` is the plugin's id: 1 to 64 characters of `a-z`, `0-9`, `.` and `-`, starting and ending with a letter or digit. Keep it once the plugin is installed: a build under another name is another plugin.
- `engines.atd` is the range of plugin API versions the plugin works with. `init` writes `^1.0.0` for this Atd.
- `runtime.entry` is always `runtime/index.mjs`, the file the build makes from `runtime/index.ts`.
- `permissions.capabilities` lists every capability the code calls, each with a purpose the user reads in the review and when Atd asks for consent.
- Each command's `handler` decides what it does. A `runtime` handler names its function in `fn`.

The [manifest guide](/docs/plugin-manifest) covers every field.

### Then write the code

```ts title="plugin/runtime/index.ts"
import { definePlugin } from '@atd/app-kit/plugin';

export default definePlugin({
  commands: {
    async sayHello(input, atd) {
      const count = Number(atd.storage.kv.get('greetings') ?? 0) + 1;
      atd.storage.kv.set('greetings', count);
      const name = input.text.trim() || 'there';
      await atd.notifications.show({
        title: `Hello, ${name}!`,
        body:
          count === 1
            ? 'This is the first greeting.'
            : `Greeting number ${count}.`,
      });
    },
    async resetGreetings(_input, atd) {
      atd.storage.kv.delete('greetings');
      atd.log.info('The greeting count was reset.');
      await atd.notifications.show({ title: 'The count starts again.' });
    },
  },
});
```

Each handler takes `(input, atd)`. For a runtime command, `input.text` is what the user typed after the command. Runtime code may import only `@atd/app-kit/plugin`, `node:` built-ins and the plugin's own files, written with their `.ts` extension; there are no npm packages. The [runtime guide](/docs/plugin-runtime) covers everything `atd` offers.

## Check the plugin

```sh
atd plugin check
```

`check` runs the whole build and keeps nothing. It reports:

- files the build refuses, and build errors;
- type errors, with paths relative to `plugin/`;
- manifest diagnostics, such as a part that is skipped;
- what the install review will list: the kinds of parts, the runtime, the capabilities with their purposes, the internet hosts, the hooks with their modes, and the code that runs.

It ends with exit code 0 when the build succeeds and 1 when it fails. Type errors and diagnostics never fail it, but treat each one as a bug: a diagnostic usually means a part is skipped. Read the review summary as the user will. For `greeter` it should list the runtime and `notifications.show`, with no internet hosts and no hooks.

`check` runs in Atd when Atd is open, and on your Mac otherwise. When it says the types in `.atd/sdk` come from another Atd build, run `atd plugin types`. `atd plugin build` does what `check` does and also writes the bundle to `.atd/build`.

## Push it to Atd

Open Atd, then push:

```sh
atd plugin push
```

`push` has Atd build the plugin into `.atd/build`, then hands it over. The first time, Atd opens its install review; later pushes reinstall the plugin. A failed build installs nothing and lists every reason.

![The loop from a project to Atd. The project holds plugin, with plugin.json and runtime/index.ts, and .atd, with sdk and build. atd plugin check leads to atd plugin push, which hands the plugin to Atd, where the user reviews, installs and turns it on, and the plugin runs. atd plugin status and atd plugin logs read back from Atd, and an edit loop labelled atd plugin dev pushes every change.](/media/docs/plugin-quickstart/workflow.en.webp)

`push` never installs or turns on anything by itself. Its answer says where the plugin stands, and its exit code tells a script whether it waits for you:

| State                | Exit | What you do                                                 |
| -------------------- | ---- | ----------------------------------------------------------- |
| `review-requested`   | 4    | Install and turn on the plugin in the review Atd opened.    |
| `installed-disabled` | 4    | Turn the plugin on, on its page in Settings › Extensions.   |
| `updated`            | 0    | Nothing, unless it says the plugin is off: then turn it on. |
| `needs-review`       | 4    | Accept the changes on the plugin's page.                    |
| `reinstall-failed`   | 1    | Fix the cause and push again. The running revision stays.   |

`atd plugin push --wait 300` keeps waiting until the plugin is installed, reviewed and on, then exits 0, or exits 4 after 300 seconds. A push ends with exit 1 when a plugin from another source, or one installed from another folder, already has the name. The [atd command reference](/docs/plugin-cli) lists every answer.

## Install and turn it on

The first push opens Atd's settings on the install review. It lists what the plugin contains and what it asks for: its runtime, each capability with its purpose, the internet hosts it may reach, its hooks with their modes, and the code that runs. The review below belongs to a larger plugin with hooks, so yours lists less.

![Atd's Settings at Extensions › Install plugin, showing the permissions of the protected-paths plugin. Under Sensitive access is the tool.before hook in policy mode; under Allowed once are the notification capability with its purpose and the prompt.compose hook in policy mode. The footer says nothing runs during install and plugins start turned off, beside Cancel and Install.](/media/docs/plugin-quickstart/install-review.en.webp 'The permissions in the install review of protected-paths, the plugin that the hooks guide builds.')

1. Read the review and choose Install. Nothing runs during install, and the plugin starts turned off.
2. Open the plugin in Settings › Extensions and choose Turn on.
3. Atd asks once for the capabilities the plugin declares. Choose Allow and turn on.

If `push` says Atd could not open the review, open Settings › Extensions › Add › Install plugin, enter the project's `.atd/build` folder as the source, choose Fetch, then Install. [Agent hooks](/docs/plugin-hooks) builds the plugin shown above.

## Try it

In Settings › Commands, the plugin's commands are listed under Commands from greeter. Choose Run on Say hello: Atd shows the greeting as a notification, and every later run counts one more. Run Reset greetings to start the count again.

To offer a command in Atd's other places, such as the task panel header or a conversation's menu, give it `placements`; see [Commands, views and surfaces](/docs/plugin-interface).

Each kind of part reaches Atd at its own moment:

- Commands, views, themes and surfaces appear as soon as the plugin is on.
- Hooks, rules, instructions, tools, skills and MCP servers apply from your next message, because a run uses the plugins as they were when it started.
- The runtime starts when something first needs it, and stops after 5 idle minutes.

## Read its status and logs

```sh
atd plugin status
atd plugin logs
```

- `status` shows the installed revision, whether the plugin is on and reviewed, the folder Atd installed it from, the last failed reinstall, the runtime's state, its newest log lines, and the problems the plugin's page in Atd shows. For a project that is not installed yet, it answers `not-installed`.
- `logs` prints the runtime's log, such as the line `resetGreetings` writes with `atd.log.info`. `atd plugin logs --follow` keeps reading until you press Control-C.
- `atd plugin reload` restarts the runtime. After three failures within a minute the runtime stays stopped: fix the cause, then reload to clear them.

Add `--json` to any command to get one JSON value per line, which scripts can parse.

## Iterate with dev

```sh
atd plugin dev
```

`dev` pushes the plugin now and again after every change under `plugin/`, and prints the runtime's log meanwhile, until you press Control-C. A failed build is printed, and the next change tries again. If Atd quits, `dev` ends with exit code 3.

Code that changes within what you declared needs no new review. A change that asks for more, such as a new capability, internet host or hook, or new code that runs, makes `push` answer `needs-review`: Atd opens the plugin's page, and only what you already reviewed runs until you choose Accept changes there.

## Checklist

Before you call the plugin done:

- `atd plugin check` passes with no type errors and no manifest diagnostics.
- The review summary asks for nothing the plugin does not need.
- `atd plugin status` shows the current revision on and reviewed.
- No token or key is in the source: a secret is a `writeOnly` setting that you enter on the plugin's Settings tab.
- The plugin works with its runtime in the sandbox, without Trust this plugin.
- `.atd/` is not committed, and the project's own tooling sits outside `plugin/`.

Ready to share your plugin with others? See [Install, share and publish plugins](/docs/plugin-publishing) to publish the built bundle from `.atd/build` over Git or npm, or submit it to the official marketplace.
