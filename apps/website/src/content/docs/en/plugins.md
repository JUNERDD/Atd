---
title: Plugins overview
description: What an Atd plugin can add, the four layers its parts come in, when a plugin is the right tool, and the two ways to build one.
section: plugins
order: 1
updated: 2026-12-05
---

A plugin adds lasting behaviour and UI to Atd itself: hooks on its agent's work, rules, commands in Atd's own places, menu bar items, panels, themes and more. This page helps you decide whether a plugin is the right tool, which layer each of its parts belongs to, and how to start building one.

## What a plugin adds

A plugin is one folder with a `plugin.json` manifest. Its parts can be any of these:

| Part                          | What it does                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Instructions                  | Text that joins the agent's system prompt in every run while the plugin is on.                                       |
| Rules                         | A fixed policy on the agent's tool calls: block, ask or allow.                                                       |
| Skills and MCP servers        | Knowledge and tools the agent loads like any others.                                                                 |
| Commands                      | Entries that start a prompt, run code, or open a view or surface, offered in Atd's own places.                       |
| Settings                      | A form on the plugin's Settings tab. Secrets go to the keychain.                                                     |
| Automations                   | Scheduled or idle runs that the plugin proposes and you set up.                                                      |
| Themes and layout             | Color themes, and a proposed arrangement of Atd's entries.                                                           |
| Host views and menu bar items | Lists, grids, details and forms that Atd draws from the plugin's data, and a status item in the menu bar.            |
| Surfaces                      | The plugin's own HTML, for what Atd cannot draw.                                                                     |
| Hooks                         | Code that takes part in the agent's work: it decides on a tool call, adds to the system prompt or watches a run end. |
| Tools                         | Functions the agent can call.                                                                                        |
| Triggers                      | Code that runs on a schedule, on a shortcut or on files sent to the plugin, without a conversation.                  |

The parts arrive together. You review the plugin once, and you turn it off or remove it as one. You can also turn off any single item, such as one hook or one command, while the rest stays on.

## The four layers

A plugin's parts come in four layers. Use the lowest one that delivers what you want, and climb only for what it cannot do.

1. **Declarative content.** Skills, MCP servers, instructions, rules, prompt commands, themes, presets, layout, automations, a settings form and status items. Atd checks and applies them itself, and no plugin code runs.
2. **Host-rendered UI.** Commands placed in Atd's slots, and host views: lists, grids, details and forms that Atd draws from data the plugin returns. Notifications and the menu bar item belong here too.
3. **Surfaces.** HTML documents for what Atd cannot draw: a tool's results shown in their own way, an overlay, the home screen, a window or a floating panel. They run sandboxed, without network.
4. **Runtime code.** A sandboxed Node process that Atd starts on demand. It runs hooks, tools, commands that run code, view handlers, triggers, and the functions the plugin's surfaces call.

![Four layers stacked with the lowest at the bottom: 1 declarative content, which Atd applies with no plugin code running; 2 host-rendered UI, which Atd draws from data the plugin returns; 3 surfaces, the plugin's own sandboxed HTML without network; 4 runtime code, a sandboxed Node process started on demand. Each band lists a few example parts, and a note beside the stack says to use the lowest layer that does the job.](/media/docs/plugins/layers.en.webp)

Lower layers cost you less:

- They need no process. A runtime starts on demand, and a hook must answer within its deadline, start-up included.
- The review lists what they do in plain terms.
- They look and behave like the rest of Atd.
- They keep working when Atd changes.

### Typical choices

- A fixed policy on a tool call is a rule, not a hook.
- Text the agent should always see is an instruction, not a `prompt.compose` hook.
- A list you act on is a host view, not a surface.
- A recurring prompt is an automation of a prompt command.

Reach for runtime code when the behaviour depends on your settings, on data the plugin keeps, or on the outside world.

## When a plugin is the wrong tool

Much of what you might add to Atd is not a plugin. Atd makes these itself, and its agent has a skill for each:

| You want                                                 | Make instead                                                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A prompt you repeat                                      | A saved [command](/docs/commands)                                                                           |
| A prompt that runs on a schedule                         | An [automation](/docs/automations)                                                                          |
| One skill, subagent or MCP server                        | That item on its own: a [skill or subagent](/docs/skills-and-subagents), an [MCP server](/docs/mcp-servers) |
| Something the agent should remember                      | A [memory](/docs/memory)                                                                                    |
| A tool with its own window, data and desktop widgets     | An [app](/docs/apps)                                                                                        |
| Something to look at or handle once, in one conversation | A view the agent shows in that conversation                                                                 |

Settings › Extensions › Add lists most of these under Create. A plugin is the right tool when the result has to live in Atd's own places (the task panel header, a conversation's menu, the composer, the menu bar, the home screen, Atd's colors), act on the agent's work, run code without a conversation, or when several pieces belong together and should be reviewed, turned off and removed as one.

## Two ways to build a plugin

### Ask the agent in Atd

In Settings › Extensions › Add, choose Plugin under Create, or choose Create plugin while your plugin list is empty. Atd's agent asks what it needs to know, writes the plugin in its task folder and builds it. Approving the first build is your review of the plugin, and it turns the plugin on. To change the plugin later, ask in a task: the agent restores the source it published and builds again.

### Build it in your project

Keep the plugin's source in your own repository and build it with `atd`, the command that comes with Atd. It checks, type-checks and builds the plugin with the same pipeline as Atd's agent, then hands it to Atd, where you review, install and turn it on. Work by hand with [Build your first plugin](/docs/plugin-quickstart), or let a coding agent do it with [Build plugins with a coding agent](/docs/plugin-coding-agents). When you are ready to distribute your built bundle over Git, npm or the marketplace, see [Install, share and publish plugins](/docs/plugin-publishing).

A plugin stays with the way it was built. `atd plugin push` refuses a plugin whose name a plugin from another source already holds, and Atd's agent does not build a plugin from your folder: it can edit your files when you ask, but you build and push them. To move to the other way, build a separate plugin under a new name.

## What only you decide

Every decision about what a plugin may do is yours, and you make it in Atd. No agent and no `atd` command can make it for you.

- **Install.** Atd shows an install review: the plugin's contents, its runtime, the capabilities it asks for with their purposes, the internet hosts it may reach, and its hooks with their modes. Nothing runs during install, and plugins start turned off.
- **Turn on.** You turn the plugin on, on its page in Settings › Extensions, and you can turn single items off there.
- **Capabilities.** Atd asks once for each capability, when you turn the plugin on or when it first needs one. You can revoke each one on the plugin's page.
- **Changes.** A new revision that asks for more than you reviewed runs only what you approved until you accept the changes on the plugin's page.
- **Trust.** A plugin's runtime runs in a sandbox. For plugins installed from a local folder or built by Atd's agent, Trust this plugin on the plugin's page lets the runtime run outside the sandbox with your access until its code changes. Plugins from Git, npm or the marketplace always stay sandboxed, and no plugin should need trust.
- **MCP servers.** A local MCP server that a plugin brings starts only after you allow it.
- **Your preferences.** You fill in the plugin's Settings tab, pick its theme in Settings › General › Color theme, arrange its entries in Settings › General › Interface layout, and take or leave its suggested shortcuts in Settings › Commands.

## Requirements

- Atd 0.13.0 or later, the first release that comes with the `atd` command.
- Plugins run inside Atd. Use the installer for your supported Mac or Windows PC when available. [Install and set up](/docs/install) covers getting Atd.
- Nothing else to install for building in a project. `atd` runs on the Node.js inside Atd and builds with the SDK that comes with it, so the command, the SDK and the app always match. There is no SDK package to install from npm.

## Where to go next

- [Plugins marketplace](/plugins): browse official curated plugins, inspect their permissions, and install them in one click.
- [Build your first plugin](/docs/plugin-quickstart): create a project, push it to Atd and iterate.
- [The plugin.json manifest](/docs/plugin-manifest): every field and declarative part.
- [Runtime code and capabilities](/docs/plugin-runtime): `definePlugin`, storage, settings, capabilities and the sandbox.
- [Agent hooks](/docs/plugin-hooks): taking part in the agent's work.
- [Commands, views and surfaces](/docs/plugin-interface): where a plugin appears in Atd.
- [atd command reference](/docs/plugin-cli): every command, its answers and exit codes.
- [Build plugins with a coding agent](/docs/plugin-coding-agents): the skill, the rules and the sandbox.
- [Install, share and publish plugins](/docs/plugin-publishing): install from any source, publish built bundles, compatible formats and the marketplace.
