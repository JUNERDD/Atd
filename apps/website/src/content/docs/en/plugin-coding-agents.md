---
title: Build plugins with a coding agent
description: Give your coding agent the atd-plugin skill, learn what it does and never does, and sandbox it so that every approval stays with you.
section: plugins
order: 8
updated: 2026-12-03
---

A coding agent in your editor or terminal can write an Atd plugin in your project and check, push and debug it with `atd plugin`, while every decision about the plugin stays with you in Atd. This guide shows how to teach the agent that workflow, what it does and never does, what Atd enforces on its side, and how to sandbox the agent so the line between the two holds.

## What the skill teaches

Atd comes with a skill for agents outside Atd, `atd-plugin`. It tells the agent when a plugin is the right result, how to find and call `atd`, the workflow from your request to a plugin that is on, how to act on each exit code and each answer of `push`, and the rules it keeps. Beside it come the references Atd's own agent reads when it builds plugins, so both agents learn one contract:

| Reference     | What it covers                                               |
| ------------- | ------------------------------------------------------------ |
| `layers.md`   | The four layers, and how to choose the lowest one            |
| `manifest.md` | `plugin.json` and every declarative part                     |
| `sdk.md`      | The runtime, its capabilities and its sandbox                |
| `hooks.md`    | Agent hooks: events, modes, deadlines and answers            |
| `ui.md`       | Slots, built-in entries, host views, status items and themes |
| `surfaces.md` | HTML surfaces, `window.atd`, windows and panels              |
| `example.md`  | One finished plugin and what its build answered              |

The skill applies when you want Atd itself to gain something lasting, built in your project. It steps aside when Atd's own agent should build the plugin, when the result is not a plugin (a saved prompt, an automation, a single skill, subagent or MCP server, a memory, or an app), and when the plugin was installed from somewhere else, which this project cannot change.

## Export the skill

Write the skill into the folder your agent loads skills from, for example:

```sh
atd plugin skill export ~/.claude/skills
```

This creates `atd-plugin/` in that folder, with `SKILL.md` and a `references/` folder, copied from your Atd. It works while Atd is closed. `skill export` never overwrites: when `atd-plugin/` already exists and is not empty, it stops with exit code 2. After you update Atd, remove the old folder and export again, so the skill matches the `atd` it describes.

> [!WARNING]
> You can export into `~/.agents/skills`, the folder that several agents share, but `atd` warns you: Atd's own agent reads that folder too, so it sees the skill as well. The skill says it is meant for agents outside Atd. Use that folder only when your agent reads no other.

## How the agent works

With the skill, the agent follows one workflow:

1. It asks you only about what changes what the plugin does: what it acts on, when it runs, and whether it blocks or only asks. Names, layout and wording it decides itself.
2. It picks the lowest layer for each part, sets up the project with `atd plugin init` and writes `plugin.json` before any code.
3. Before it places commands or declares capabilities, it asks your Atd with `atd plugin slots` and `atd plugin capabilities`, and trusts those answers over anything it remembers.
4. It runs `atd plugin check`, fixes every error, type error and diagnostic, and reads the review summary as you will.
5. It runs `atd plugin push` and tells you what to do in Atd: install and turn on the plugin, turn it on, or accept a review.
6. Once you have tried the plugin, it reads `atd plugin status` and `atd plugin logs`, restarts the runtime with `atd plugin reload` after a fix, and uses `atd plugin dev` when it can leave a command running.
7. It finishes by telling you what the plugin does, where each part is, what you still have to do, such as granting a capability, entering a secret on the plugin's Settings tab or turning on an automation, and what it could not verify itself.

The agent passes `--json` and acts on the exit code:

| Code | Meaning                                                   | What the agent does                                     |
| ---- | --------------------------------------------------------- | ------------------------------------------------------- |
| `0`  | Done                                                      | Reads the answer and goes on.                           |
| `1`  | A check, build or reinstall failed, or a push was refused | Fixes every reason listed and runs the command again.   |
| `2`  | The command was used wrongly                              | Corrects the command.                                   |
| `3`  | Atd is not running, or must be restarted                  | Asks you to open Atd, or to quit and reopen it.         |
| `4`  | Atd waits for you                                         | Tells you what to do in Atd, and goes on once you have. |

The [quickstart](/docs/plugin-quickstart#push-it-to-atd) shows the same steps by hand, and the [atd command reference](/docs/plugin-cli) lists every command and answer.

## What the agent never does

The skill gives the agent rules. Atd enforces most of them; the agent keeps all of them and never looks for a way around one.

- **Approve for you.** Installing, turning on, accepting a review, granting a capability, trusting a plugin and letting an MCP server start happen only in Atd, and only you do them. The agent never does them in your place, by operating Atd's windows or in any other way.
- **Reach into Atd another way.** `atd plugin` is its only way in. It never runs `agent-service` or any other program of Atd's, never sends requests to Atd's service, never reads Atd's data directory or the tokens in it, and never copies anything from there into the project.
- **Open, quit or restart Atd.** When a command ends with exit code 3, it asks you.
- **Install anything in place of `atd`.** When it cannot find the command, it asks you where Atd is. It never downloads a copy, and never installs the plugin SDK from npm.
- **Put a secret in the project.** A token or key is a `writeOnly` setting that you enter on the plugin's Settings tab, where Atd keeps it in the keychain. It never goes into the source or onto a command line.
- **Rely on trust.** It never suggests Trust this plugin to make something work, and never writes code that needs it.
- **Claim success early.** It never says the plugin works, or is on, before `push` or `status` answers that the current revision is installed and enabled.

## What Atd enforces

These hold whatever the agent does:

- **Only you approve.** Every approval happens in Atd's windows or in its own system dialogs. Trusting a plugin and letting an MCP server start go through a native confirmation.
- **A token that builds and approves nothing.** `atd` reads only the plugin development token, `auth/plugin-dev-token` in Atd's data directory, never the app's main token. Atd writes a new one every time its service starts, readable only by your macOS user. It reaches only the routes for building, pushing and diagnosing plugins, and every other route refuses it. None of those routes installs, turns on, accepts a review, grants or trusts.
- **The same checks on every reinstall.** A push reinstalls through the same install path as any plugin, with its fingerprint and review checks, so a revision that asks for more waits for your review.
- **Builds without network.** Builds run in a sandbox without network access, in Atd or on your Mac, and Atd writes only the build folders in the project's `.atd/`.
- **Nothing but plugin commands.** `atd` offers only `plugin` commands. It never prints a token and never writes one into the project.

## The macOS user boundary

Atd cannot stop a program that runs as your macOS user. Any such program, a coding agent included, could read Atd's main token (`auth/token` in its data directory) or change the files there, and so act as the app. That boundary belongs to macOS, or to the agent's own sandbox.

Atd's data directory is one of these:

| Atd                 | Data directory                                   |
| ------------------- | ------------------------------------------------ |
| The installed app   | `~/Library/Application Support/AgentService`     |
| A development build | `~/Library/Application Support/AgentService Dev` |

The `AI_AGENT_DATA_DIR` environment variable overrides either.

## Sandbox the agent

When your agent runs in a sandbox, you can make that boundary firm. Of Atd's data, `atd plugin` needs only two files and the loopback address:

- Allow reading `endpoint.json` and `auth/plugin-dev-token` in Atd's data directory.
- Deny the rest of the data directory.
- Allow network connections to the loopback address, `127.0.0.1`, which `atd plugin` uses to reach Atd.

With that in place the agent holds only the development token: it can build, push and diagnose, and it can approve nothing. Running `atd` itself reads Atd's app bundle, which holds none of your data.

![Who can do what. The coding agent runs atd plugin init, check, build, push, dev, status, logs and reload with the plugin development token, which reaches only the developer routes for building, pushing and diagnosing, and approves nothing. The user, in Atd, installs, turns on, accepts changes, allows permissions, trusts the plugin and allows MCP servers. Around both lies the macOS user boundary, made firm by the agent's own sandbox, which reads only endpoint.json and auth/plugin-dev-token and allows loopback.](/media/docs/plugin-coding-agents/boundary.en.webp)

The skill lets the agent suggest this setup. It changes its sandbox's settings only when you ask, and never beyond those two files and loopback.

## Local builds in a sandbox

While Atd is closed, `check` and `build` run on your Mac, inside the agent's sandbox. A local build starts a macOS sandbox of its own, and that cannot start inside another sandbox. `atd` then ends with exit code 3 and says so. With Atd open, the same command succeeds, because Atd's service runs the build.

So when an agent in a sandbox gets exit code 3 from `check` or `build`, it asks you to open Atd and runs the command again. It never turns off or loosens its sandbox to make the local build work. Only the local build needs a sandbox of its own: `init`, `types` and `skill export` do not.
