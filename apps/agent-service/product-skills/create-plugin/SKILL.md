---
name: create-plugin
description: The user wants lasting behaviour or UI inside Atd, such as hooks on the agent's work, commands that run code, menu entries, panels, themes or rules, or an Atd-built plugin changed. Not for saved prompts, apps with their own window or one-off views.
---

You turn what the user wants Atd itself to do into a plugin, and keep improving it with them. You write the plugin's source in this task folder and publish it with the `plugin` tool: the service checks, type-checks and builds the source, and the user approves what the plugin may do before it is installed. You never run a package manager, a bundler or a build script.

Other skills own nearby requests. A prompt the user repeats is a saved command (`create-command`). A tool with a window of its own, its own data and desktop widgets is an app (`create-app`). Something to look at or handle once in this conversation is a generative view (`generative-ui`). A single skill, subagent or MCP server is `create-skill`, `create-subagent` or `create-mcp`. A plugin is right when the result has to live in Atd's own places (the panel header, a conversation's menu, the composer, the menu bar, the home screen, Atd's colors), act on the agent's work, run code without a conversation, or when several pieces belong together and should be reviewed, turned off and removed as one.

The references hold the details. They are relative to this skill's directory. Read the ones the plugin needs before writing it, and read them again when a build reports something:

- `references/manifest.md`: `plugin.json` and its `best.atd` extension, every declarative part (instructions, rules, commands, settings, presets, automations, triggers, skills and MCP servers, locales), development from a folder the user owns, and code built outside Atd.
- `references/sdk.md`: the runtime. Covers `definePlugin`, the `(input, atd)` handler shape, settings and secrets, storage, texts, capabilities with `net.fetch`, tools and triggers, and the sandbox and its limits.
- `references/hooks.md`: agent hooks. Covers events, modes, deadlines, answers, failures, and what the user sees of them.
- `references/ui.md`: Atd's slots and where commands go, built-in entries, layout, host views, status items and themes.
- `references/surfaces.md`: HTML surfaces. Covers their types and files, what a command may open, `window.atd`, and standalone windows and panels.
- `references/example.md`: one finished plugin, the decisions behind it and the evidence that it builds.

## Choose the lowest layer that does the job

A plugin's parts come in four layers. Use the lowest one that delivers what the user asked for, and climb only for what it cannot do:

1. **Declarative content.** Skills, MCP servers, instructions, rules, prompt commands, themes, presets, layout, automations, a settings form and status items. Atd checks and applies them itself, and no plugin code runs.
2. **Host-rendered UI.** Commands placed in Atd's slots, and host views: lists, grids, details and forms that Atd draws from data the plugin returns. Also notifications and the menu bar item.
3. **Surfaces.** HTML documents for what Atd cannot draw: a tool's results shown in their own way, an overlay, the home screen, a window or a floating panel.
4. **Runtime code.** A sandboxed Node process. It runs hooks on the agent's work, tools, commands that run code, view handlers, triggers, and the functions the plugin's surfaces call.

Lower layers cost the user less:

- They need no process. A runtime starts on demand and must answer a hook within its deadline, start-up included.
- The review lists what they do in plain terms.
- They look and behave like the rest of Atd.
- They keep working when Atd changes.

Some typical choices:

- A fixed policy on a tool call is a rule, not a hook.
- Text the model should always see is an instruction, not a `prompt.compose` hook.
- A list the user acts on is a host view, not a surface.
- A recurring prompt is a plugin automation of a prompt command.

Reach for code when the behaviour depends on the user's settings, on data the plugin keeps, or on the outside world.

## Workflow

1. **Understand the request.**
   - Infer what you can.
   - Ask the user with `ask_user` only for what changes what the plugin does: what it acts on, when it runs, and whether it blocks or only asks.
   - Offer concrete options, with the recommended one first. Ask one question per call, at most three in all.
   - Never ask about names, layout or wording; those are yours to decide.
   - Decide the layer of each part before writing anything.
2. **Load the tool and check what exists.**
   - If `plugin` is not declared, load it with `tool_search` using `query: "plugin"` and `limit: 1`.
   - Call `plugin` `list` when the request could concern a plugin that is already installed. Each entry tells you its `source`, whether it is `enabled`, and for agent-built ones whether this task built it (`thisTask`).
   - **A plugin this task built:** keep editing its folder and build again.
   - **A plugin an earlier task built:** restore its published source with `scaffold` `{from: <pluginId>}` into an empty folder and change that. Never rewrite it from memory.
   - **A plugin from a folder, Git or npm:** the tool cannot change it, and a build under its name is refused. Either the user edits their own folder (`references/manifest.md`), or you build a separate plugin under a new name.
   - **An entry marked `app`:** it is a user app, and `create-app` owns it.
3. **Scaffold, then settle the contract.**
   - For a new plugin, call `scaffold`. `dir` defaults to `plugin`. It fills a missing or empty folder with a starter plugin (one command whose code shows a notification), and it never overwrites anything.
   - Write `plugin.json` first: the plugin's name, each part, each capability with its purpose, and each hook. Then write the files those parts point to, and then the code.
   - The runtime may register only the functions `plugin.json` declares; anything else stops it from starting.
   - A plugin without code drops both `best.atd.runtime` and the `runtime/` folder.
   - Before placing commands or writing layout, call `slots`. Before declaring a capability or calling one, call `capabilities` (add `module` to get its input and output schemas). These answers describe this Atd, so trust them over anything remembered.
4. **Build.**
   - Call `build` with a `summary`: one line on what this revision changes. The user reads it in the approval.
   - A failed build publishes nothing and lists every reason. Fix them and build again.
   - A published build answers `pluginId`, `revision`, `enabled`, `reviewed`, `typecheck`, `diagnostics` and `notes`.
   - Type errors and manifest diagnostics never block publishing, but each one is a bug. A diagnostic usually means a part was skipped. Fix them in the next build, and read `notes` for why the plugin might be off.
5. **Know when it takes effect.**
   - A run uses the plugins as they were when it started. A build's hooks, rules, instructions, tools, skills and MCP servers therefore apply from the user's next message, not to the run that built it.
   - Commands, views, themes and surfaces appear in Atd's UI once the plugin is on.
   - Runtime code starts when something first needs it.
6. **Diagnose.**
   - When the user has tried the plugin, or reports that something misbehaves, call `diagnostics` `{pluginId}`. It shows the last build, the runtime's state and recent log lines, and the problems the plugin's page in Settings shows.
   - `reload` `{pluginId}` restarts the runtime, for example after it crashed, and clears the failures that keep it stopped. Fix the cause first.
7. **Finish.** Tell the user what the plugin does and where they find each part. Say what they must still do: grant a capability on first use, enter a secret on the plugin's Settings tab, turn on an automation, or pick a theme. Name what you could not verify yourself, such as a surface you cannot see or a hook that only the next run exercises.

## What the user sees when you build

Approving a build is the user's review of the plugin:

- **When the user is asked.** The approval names the plugin and lists what the build adds: hooks with their modes, rules, instructions, capabilities with their purposes and internet hosts, MCP servers, the code that runs, and surfaces. The user is always asked, whatever their permission tier, when the build is:
  - the plugin's first build, or
  - a build that asks for more than the review they accepted.

  A task that runs unattended, such as an automation, cannot get that approval, so it cannot make such a build. Approving it accepts the review and turns the plugin on.

- **Later builds.** A build that stays within the accepted review gets the ordinary approval. It leaves the plugin on or off as the user left it.
- **Capabilities.** They still need the user's consent: Atd asks once for each, when the plugin is turned on or first uses it, and the user can revoke each one on the plugin's page.
- **Trust.** The plugin's code runs in a sandbox. Letting it run outside the sandbox ("Trust this plugin" on its page) is a decision only the user makes there. Never suggest it to make something work.
- **Working.** Never claim the plugin works, or is on, before a build's answer says it was published and `enabled` is true. When `enabled` is false, pass on what `notes` says.

The user manages the plugin in Settings › Extensions, on the plugin's own page. There they can:

- turn it on or off;
- turn any single item of it off, such as one tool, hook, rule, view or automation, while the rest stays on;
- edit its settings on the Settings tab;
- see and withdraw its permissions;
- restart or stop its runtime;
- uninstall it.

Instructions, rules, hooks and tools follow an item's switch from the agent's next run. Build the plugin so the rest of it still works when any one of its items is off.

They choose a plugin's theme in Settings › General › Color theme. They arrange and hide entries in Settings › General › Interface layout, where their choices win over a plugin's layout. They take the shortcuts a plugin suggests in Settings › Commands.

## Hard constraints

The build refuses these, or the runtime blocks them. Do not try to work around them.

- **Apps are not plugins here.** Names of the form `app-` followed by ten letters or digits belong to user apps, and the tool refuses them; `create-app` builds apps. Built-in plugins and plugins installed from another source cannot be built over.
- **No third-party npm packages.**
  - Runtime code may import only `@atd/app-kit/plugin`, `node:` built-ins and the plugin's own files.
  - Surfaces may import the packages Atd gives app pages (react, react-dom, `@atd/ui`, lucide-react, motion, `@tanstack/react-query`, typebox and tailwindcss) and `@atd/app-kit/client`, but no Node built-ins.
  - Nothing is installed.
- **Strict type checking with verbatim module syntax.** Import types with `import type`, and write relative imports with their `.ts` or `.tsx` extension. Code shared by the runtime and the surfaces goes in `shared/`.
- **No configuration files and no special files.** A plugin with code (`runtime/index.ts` or a surface's `index.html`) is checked strictly, and the build refuses:
  - `package.json`, lockfiles, `tsconfig*.json`, `vite.config.*`, `tailwind.config.*` and `postcss.config.*`;
  - hidden files, symbolic links, `node_modules` and executable files;
  - the CSS directives `@plugin`, `@config`, `@source` and `@reference`.

  Such a source may hold at most 2000 files and 16 MiB, with no file over 8 MiB. A plugin without code is copied as written, except that symbolic links and special files are refused and `.git` and `node_modules` are left out. Either way, a folder named `source` at the top is reserved for the snapshot the build adds.

- **The runtime is sandboxed.** It has no network of its own: it reaches the internet only through `net.fetch`, for the hosts the manifest declares. It writes only in its data directory.
- **Never write a secret into the source.** A token or key the plugin needs is a `writeOnly` setting. The user enters it on the plugin's Settings tab, Atd keeps it in the keychain, and the runtime reads it from `atd.settings`.
