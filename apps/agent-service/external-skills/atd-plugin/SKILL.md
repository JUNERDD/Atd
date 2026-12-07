---
name: atd-plugin
description: The user wants a plugin for Atd, the desktop agent app, made or changed in the project you work in, for lasting behaviour or UI inside Atd such as hooks on its agent's work, commands that run code, menu entries, panels, themes or rules. Covers writing it and checking, installing and debugging it with the `atd plugin` command. Not for what Atd's own agent makes inside Atd.
---

# Atd plugins from the user's project

You write an Atd plugin's source in the user's project and use `atd plugin`, the command that comes with Atd, to check, build, install and debug it. The command builds with the same pipeline as Atd's own agent, so the plugin is type-checked, built and reviewed exactly like one made inside Atd. Every decision about what the plugin may do stays with the user: they review it, install it and turn it on in Atd, and you never approve anything for them.

The references hold the plugin contract. They are in `references/` beside this file, and Atd's own agent reads the same ones. Where they name a `plugin` tool op, that tool belongs to Atd's agent: use the `atd plugin` command named beside it. Read `references/layers.md` before deciding anything, read the others the plugin needs before writing it, and read them again when a check reports something:

- `references/layers.md`: the four layers a plugin's parts come in, and how to choose the lowest one that does the job.
- `references/manifest.md`: `plugin.json` and its `best.atd` extension, every declarative part (instructions, rules, commands, settings, presets, automations, triggers, skills and MCP servers, locales), and how a folder the user owns is developed.
- `references/sdk.md`: the runtime. Covers `definePlugin`, the `(input, atd)` handler shape, settings and secrets, storage, texts, capabilities with `net.fetch`, tools and triggers, and the sandbox and its limits.
- `references/hooks.md`: agent hooks. Covers events, modes, deadlines, answers, failures, and what the user sees of them.
- `references/ui.md`: Atd's slots and where commands go, built-in entries, layout, host views, status items and themes.
- `references/surfaces.md`: HTML surfaces. Covers their types and files, what a command may open, `window.atd`, and standalone windows and panels.
- `references/example.md`: one finished plugin, the decisions behind it and what its build and runtime answered.

## When this applies

The user wants Atd itself to gain something lasting, developed here with you: behaviour that acts on the work of Atd's agent (hooks, rules, instructions), commands that run code, entries in Atd's own places (the panel header, a conversation's menu, the composer, the menu bar, the home screen), host views, panels, windows, themes, or several such pieces that the user should review, turn off and remove as one. It also covers a plugin whose source is already in this project: a `plugin/plugin.json` with a `.atd/` folder beside it.

It does not apply when:

- **You are Atd's own agent.** Inside Atd, plugins are built with the `plugin` tool and the `create-plugin` skill, never with `atd plugin`.
- **Atd's agent should build it.** The user wants the plugin made inside Atd rather than in this project. Atd's agent has its own tool for that; the user starts it in Settings › Extensions, from Plugin under Create in the Add menu, or from Create plugin while the plugin list is empty.
- **The result is not a plugin.** A saved prompt, an automation, a single skill, subagent or MCP server, a memory, or an app with its own window and data is made in Atd, whose agent has a skill for each.
- **The plugin came from elsewhere.** Atd's agent built it, or it was installed from Git, npm or the catalog. It cannot be changed from here: build a separate plugin under a new name, or leave the change to where the plugin came from.
- **There is no Atd.** Plugins run only in the Atd desktop app.

## Find and call `atd`

Use `atd` when it is on `PATH`. On Windows, use `bin\atd.exe` beside the installed `Atd.exe` (normally under `%LOCALAPPDATA%\Atd\current`). On macOS, use the app bundle’s `/Applications/Atd.app/Contents/Resources/bin/atd`, or the same path inside the copy of Atd the user names. When there is none, ask the user where Atd is; never download or install anything in its place, and never install the plugin SDK from npm. The command and its SDK always match the Atd they came with.

Run each command at the project's root, or pass the project folder. Pass `--json` and read the answer, and act on the exit code:

| Code | Meaning                                      | What you do                                                                                                                                    |
| ---- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Done                                         | Read the answer and go on.                                                                                                                     |
| `1`  | The check, the build or the reinstall failed | Fix every reason the answer lists, then run the command again.                                                                                 |
| `2`  | The command was used wrongly                 | Correct the command as the message says.                                                                                                       |
| `3`  | Atd is not available, or must be restarted   | Ask the user to open Atd, or to quit and reopen it, as the message says, then run the command again. Never open, quit or restart Atd yourself. |
| `4`  | Atd waits for the user                       | Tell the user what to do in Atd ("What `push` answers" below), and go on once they have done it.                                               |

`init`, `types`, `check`, `build` and `skill export` also work while Atd is closed. Every other command needs Atd running.

## Workflow

1. **Understand the request.**
   - Infer what you can. Ask the user only about what changes what the plugin does: what it acts on, when it runs, and whether it blocks or only asks.
   - Never ask about names, layout or wording; those are yours to decide.
   - Decide the layer of each part (`references/layers.md`) before writing anything.
2. **Set up the project.** The plugin's project is the repository's root when the repository is the plugin, or a folder of its own in a repository that holds other work, such as one with its own `tsconfig.json`. In a project without a plugin, run `atd plugin init`. It never overwrites a file, and it writes:
   - `plugin/`: the plugin's source, starting as a small working plugin.
   - `tsconfig.json`: for the editor only; `check` decides what is correct.
   - `.gitignore` with a line for `.atd/`.
   - `.atd/`: the command's own state, such as the SDK's types and the build. Never edit or commit it.

   Keep the project's own files, such as `package.json`, lint configuration and tests, outside `plugin/`: the build refuses configuration files there and copies everything else in it into the plugin.

3. **Write `plugin.json` first.**
   - Name the plugin, each part, each capability with its purpose, and each hook (`references/manifest.md`). Then write the files the parts point to, and then the code.
   - The runtime may register only the functions `plugin.json` declares; anything else stops it from starting. A plugin without code drops both `best.atd.runtime` and the `runtime/` folder.
   - Before placing commands or writing layout, run `atd plugin slots`. Before declaring or calling a capability, run `atd plugin capabilities`; `--module <module>` adds its ops' input and output schemas. Both answer for the Atd the user runs, so trust them over anything remembered.
4. **Check.** Run `atd plugin check`.
   - It reports the files the build refuses, type errors, manifest diagnostics, and what the user's review will list: capabilities with their purposes and internet hosts, hooks with their modes, the code that runs, and the parts.
   - Fix every error. A type error or a diagnostic that does not stop the build is still a bug, and a diagnostic usually means a part is skipped.
   - Read the review as the user will. It should ask for nothing the request does not need.
   - When `check` says the types in `.atd/sdk` come from another Atd build, run `atd plugin types`.
5. **Push.** Run `atd plugin push`. It builds the plugin into `.atd/build`, then installs or reinstalls it. A failed build installs nothing and lists every reason. Act on its `state` as "What `push` answers" says.
6. **Watch it work.**
   - Once the plugin is on, ask the user to try it in Atd. A run in Atd uses the plugins as they were when it started, so hooks, rules, instructions, tools, skills and MCP servers apply from the user's next message there. Commands, views, themes and surfaces appear once the plugin is on, and its runtime starts when something first needs it.
   - `atd plugin status` shows the plugin's install, revision, review, runtime, last failed reinstall, and the problems its page in Atd shows. A project whose plugin is not installed yet answers `state: 'not-installed'`: push it. `atd plugin logs` shows the runtime's log, and `--follow` keeps reading it.
   - After fixing what stopped the runtime, `atd plugin reload` restarts it and clears the failures that keep it stopped.
7. **Iterate.** Edit, check and push again. `atd plugin dev` watches `plugin/`, pushes every change and streams the log until it is stopped. Use it only when you can leave a command running and still read its output; otherwise push by hand.
8. **Finish.** Tell the user what the plugin does and where they find each part in Atd. Say what they must still do: turn it on, grant a capability on first use, enter a secret on the plugin's Settings tab, turn on an automation, or pick a theme. Name what you could not verify yourself, such as a surface you cannot see or a hook that only Atd's runs exercise. When the user plans to share the plugin over Git or npm, remind them to publish the built bundle from `.atd/build` (or `plugin/` when the plugin has no runtime code or surfaces) rather than raw `.ts` source, since Atd never compiles TypeScript on install.

## What `push` answers

`state` says where the plugin stands:

| `state`              | What happened                                                                                                                                              | What you do                                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review-requested`   | Atd never installed this folder. It opened its install review, and `shown` says whether that reached Atd's window.                                         | Ask the user to review the plugin in Atd, install it and turn it on. When `shown` is false, ask them to open Settings › Extensions › Add › Install plugin and choose the project's `.atd/build` folder. |
| `installed-disabled` | The plugin is installed, but the user has not turned it on.                                                                                                | Ask the user to turn it on, on its page in Settings › Extensions.                                                                                                                                       |
| `updated`            | The new revision is installed, and `enabled` keeps the user's choice.                                                                                      | When `enabled` is false, tell the user the plugin is off and where to turn it on.                                                                                                                       |
| `needs-review`       | The new revision asks for more than the review the user accepted. Atd opened the plugin's page, and until the user accepts, only what they reviewed works. | Tell the user what the revision adds and why, and ask them to review it on that page.                                                                                                                   |
| `reinstall-failed`   | The reinstall failed, and `failure` says why. The running revision is unchanged.                                                                           | Fix the cause and push again.                                                                                                                                                                           |

- **Another copy.** `push` refuses a plugin whose name another source holds (`reason: 'name-conflict'`), and one that was installed from another folder (`reason: 'other-folder'`); its message names the other copy. Rename the plugin, or ask the user to uninstall the other copy in Settings › Extensions.
- **Waiting.** `push --wait <seconds>` waits for the user to turn the plugin on and ends with exit `4` when the time runs out. Otherwise, once the user says they acted, `atd plugin status` shows whether the plugin is installed and on; `state: 'not-installed'` means they have not installed it yet.

## Rules you keep

Atd enforces most of these. Keep all of them, and never look for a way around one.

- **The user decides.** Installing a plugin, turning it on, accepting its review, granting a capability, trusting it and letting an MCP server start happen only in Atd, and only the user does them. Never do them in the user's place, whether by operating Atd's windows or in any other way.
- **`atd plugin` is your only way into Atd.** Never run `agent-service`, including `agent-service approve`, or any other program of Atd's. Never send requests to Atd's service yourself, never read Atd's data directory or the tokens in it yourself (`atd plugin` reads what it needs), and never copy anything from it into the project. What `atd plugin` cannot do, the user does in Atd.
- **No secrets in the source.** A token or key the plugin needs is a `writeOnly` setting (`references/manifest.md` › Settings). The user enters it on the plugin's Settings tab, Atd keeps it in the platform credential store, and the runtime reads it from `atd.settings`. Never write one into the project or onto a command line.
- **No "Trust this plugin".** The runtime runs in a sandbox. Letting it run outside the sandbox is a decision only the user makes on the plugin's page. Never suggest it to make something work, and never write code that needs it.
- **Working means `enabled`.** Never say the plugin works, or is on, before `push` or `status` answers that its current revision is installed and `enabled` is true. Until then, say what the user still has to do.
- **The build's limits.** They are those of Atd's own agent:
  - No third-party npm packages, and nothing is installed. Runtime code imports only `@atd/app-kit/plugin`, `node:` built-ins and the plugin's own files (`references/sdk.md`); surfaces import only what `references/surfaces.md` lists.
  - Strict type checking with verbatim module syntax: import types with `import type`, and write relative imports with their `.ts` or `.tsx` extension. Code that the runtime and the surfaces share goes in `shared/`.
  - No configuration files, hidden files, symbolic links or executables in `plugin/`. `check` names each file it refuses.

## What Atd enforces, and what it cannot

When the user sets up a project here, or asks what this access means, explain it:

- **What Atd enforces.** Only the user approves anything, in Atd's windows and its own system dialogs. `atd plugin` holds a development token that reaches only the routes for building, pushing and diagnosing plugins, and none of them approves anything; a reinstall goes through the same checks and review as any install. Builds run in a sandbox without network, and Atd writes only the build folders in the project's `.atd/`. `atd` offers only `plugin` commands, and it never prints a token or writes one into the project.
- **What belongs to the operating system.** Any program running as the same operating-system user, an agent like you included, could read Atd's main token or change its data directory. Atd cannot prevent that; the boundary belongs to the operating system or to the agent's own sandbox.
- **What to suggest.** When you run in a sandbox, the user can make that boundary firm: let the sandbox read only `endpoint.json` and `auth/plugin-dev-token` in Atd's data directory (`~/Library/Application Support/AgentService` on macOS or `%LOCALAPPDATA%\AgentService` on Windows, `AgentService Dev` beside it for a development build), and allow connections to the loopback address, which `atd plugin` uses to reach Atd. Suggest it; change the sandbox's settings only when the user asks you to, and never beyond those two files and loopback.
- **A local build in a sandbox.** While Atd is closed, `check` and `build` run on this machine inside your sandbox. The OS may refuse to create the build sandbox. The command then ends with exit `3` and says why. Ask the user to open Atd and run the command again, so that Atd builds the plugin. Never turn off or loosen your sandbox to make the local build work.
