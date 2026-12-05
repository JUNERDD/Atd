---
title: The plugin.json manifest
description: Reference for plugin.json and its best.atd extension, covering the top-level fields, every declarative part, permissions, limits and locales.
section: plugins
order: 3
updated: 2026-12-05
---

`plugin.json` says what your plugin is, what it adds to Atd and what it may do. Use this page when you write a manifest or want to know why a part was skipped.

Many parts need no code at all. Instructions, rules, prompt commands, settings, automations, presets, locales, skills and MCP servers are data that Atd applies itself, so a plugin made only of them needs no build tools and asks for no permissions. Parts that call code, such as a runtime command, a tool, a trigger or a hook, also need runtime code, which [Runtime code and capabilities](/docs/plugin-runtime) covers.

This page describes Atd 0.13.0, whose plugin API version is `1.0.0`.

## A complete example

This plugin keeps the agent to a team's conventions. It has no runtime code:

```text
plugin/
  plugin.json
  instructions/issue-ids.md
  prompts/triage.md
```

```json title="plugin/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "team-conventions",
  "version": "0.1.0",
  "description": "Keeps the agent to the team's Git and issue conventions.",
  "license": "MIT",
  "extensions": {
    "best.atd": {
      "engines": { "atd": "^1.0.0" },
      "contributes": {
        "instructions": [
          {
            "name": "issue-ids",
            "file": "instructions/issue-ids.md",
            "description": "How issue ids are written."
          }
        ],
        "rules": [
          {
            "name": "force-push",
            "tool": "bash",
            "match": { "command": "\\bgit\\s+push\\b.*\\s(--force|-f)\\b" },
            "effect": "ask",
            "reason": "A force push rewrites history that others may share."
          }
        ],
        "commands": [
          {
            "name": "triage",
            "title": "Triage issues",
            "description": "Sorts the issues opened since a time you give.",
            "argumentHint": "[since when]",
            "handler": { "kind": "prompt", "file": "prompts/triage.md" }
          }
        ],
        "automations": [
          {
            "name": "monday-triage",
            "title": "Monday triage",
            "trigger": {
              "kind": "schedule",
              "schedule": { "kind": "weekly", "days": [1], "time": "09:00" }
            },
            "action": {
              "kind": "command",
              "command": "triage",
              "input": "last week"
            }
          }
        ]
      }
    }
  }
}
```

```text title="plugin/instructions/issue-ids.md"
Write issue ids as the project key, a dash and the number, such as
ABC-123. Start the subject of every commit that closes an issue with
its id.
```

```text title="plugin/prompts/triage.md"
List the open issues of this repository created since $@ with
`gh issue list`. Sort them by urgency, most urgent first, and give
each one a line saying why. Do not change any issue.
```

Once installed and turned on, it adds an instruction to every run, a rule that asks you before a force push, a Triage issues command, and a Monday automation that waits for you to set it up. Check it with `atd plugin check` before you push it ([check and build](/docs/plugin-cli#check-and-build)).

## Where the files live

A plugin's source sits in one folder, `plugin/` in a project that `atd plugin init` laid out:

```text
plugin/
  plugin.json             the manifest
  runtime/index.ts        runtime code, built to runtime/index.mjs
  runtime/*.ts            more runtime modules
  surfaces/<name>/        a surface: index.html and its sources
  shared/                 code the runtime and the surfaces both import
  skills/<name>/SKILL.md  skills
  mcp.json                MCP servers
  locales/<lang>.json     translations
  best.atd/               larger files of the extension, such as themes
```

- Every path in `plugin.json` is relative to `plugin/` and cannot leave it. A file a part names must be a regular file inside the folder.
- The build replaces `runtime/` and `surfaces/` with what it builds and copies everything else as written.
- A top-level folder named `source` is reserved.
- Keep your own tooling, such as `package.json`, lint configuration or tests, outside `plugin/` ([the project](/docs/plugin-cli#the-project)).

## Top-level fields

| Field                    | Rule                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema`                | `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`. Another `1.x.y` version loads with a warning; any other value stops the plugin from loading. |
| `name`                   | The plugin's id: 1 to 64 characters of `a-z`, `0-9`, `.` and `-`, starting and ending with a letter or digit, with no `--` or `..`.                        |
| `version`                | A string of at most 256 characters.                                                                                                                        |
| `description`            | At most 4000 characters.                                                                                                                                   |
| `homepage`, `repository` | Strings of at most 2048 characters.                                                                                                                        |
| `license`                | At most 256 characters.                                                                                                                                    |
| `author`                 | An object with `name`, and optionally `email` and `url`.                                                                                                   |
| `keywords`               | Strings. Entries over 128 characters are dropped, and at most 64 are kept.                                                                                 |
| `extensions`             | Holds `best.atd`, everything specific to Atd.                                                                                                              |

Atd shows the metadata on the plugin's page. A metadata field of the wrong type or over its limit stops the plugin from loading. Any other top-level field, such as `displayName`, is reported and ignored.

### The plugin name

- It cannot be the name of a plugin installed from another source. Pushing such a plugin is refused ([refused pushes](/docs/plugin-cli#refused-pushes)).
- Names of the form `app-` followed by ten lowercase letters or digits belong to user apps.
- Keep the name once people use the plugin: a build under another name is a different plugin.

### What Atd reads

- From the Agent Plugins format, Atd reads the `best.atd` extension, `skills/` and `mcp.json`.
- Other entries of `extensions` are noted and ignored, and so are top-level folders named for another extension, such as `com.example/`.
- Subagents, hook scripts and command folders of other plugin formats are not part of this format. For what Atd imports from Claude Code plugins, pi packages and bare Agent Skills, see [compatible external formats](/docs/plugin-publishing#compatible-external-formats).

## The best.atd extension

```json
"best.atd": {
  "engines": { "atd": "^1.0.0" },
  "runtime": { "entry": "runtime/index.mjs" },
  "permissions": { "capabilities": [], "hooks": [] },
  "contributes": {},
  "locales": "locales"
}
```

Every section is optional. Atd checks each entry on its own: an entry with a problem is skipped with a diagnostic, and the rest of the plugin still loads. Unknown fields are reported and ignored.

### Engine range

`engines.atd` is a semver range checked against Atd's plugin API version, `1.0.0` in Atd 0.13.0. Write `^1.0.0`, as `atd plugin init` does. A range that does not match, or is not a valid range, keeps the plugin from being turned on. A plugin without `engines.atd` counts as compatible.

### Runtime

- `runtime` is present only when the plugin has runtime code. In a project built with `atd plugin`, `entry` must be `runtime/index.mjs`, the file the build makes from `runtime/index.ts`.
- Leave `activation` out. A runtime starts when something needs it, and a run warms runtimes that have tools or hooks so they answer in time. `"activation": ["onRun"]` also warms it whenever a run starts. Atd 0.13.0 accepts `onCommand`, `onView`, `onSurface` and `onTrigger` as well, but they change nothing.
- `"resident": true` asks to keep the runtime running with Atd, so its triggers and menu bar item respond at once. It takes effect only when the user turns on Keep running in the background on the plugin's page. Ask for it only when a trigger or status item needs it.

### Parts

`contributes` holds the parts. Each key is a list of entries, except `settings` and `layout`, which are single objects.

| Key            | What it adds                              | Code it needs                    | Details                                                |
| -------------- | ----------------------------------------- | -------------------------------- | ------------------------------------------------------ |
| `instructions` | Text in the agent's system prompt         | None                             | [Instructions](#instructions)                          |
| `rules`        | Fixed policies on the agent's tool calls  | None                             | [Rules](#rules)                                        |
| `commands`     | Commands the user runs                    | Runtime, for a `runtime` handler | [Commands](#commands)                                  |
| `settings`     | A settings form on the plugin's page      | None                             | [Settings](#settings)                                  |
| `automations`  | Automations the user sets up              | None                             | [Automations](#automations)                            |
| `presets`      | Presets shown on the plugin's page        | None                             | [Presets](#presets)                                    |
| `statusItems`  | Menu bar items                            | None                             | [Commands, views and surfaces](/docs/plugin-interface) |
| `layout`       | Hidden or reordered built-in entries      | None                             | [Commands, views and surfaces](/docs/plugin-interface) |
| `themes`       | Color themes                              | None                             | [Commands, views and surfaces](/docs/plugin-interface) |
| `views`        | Host views Atd draws from data            | Runtime                          | [Commands, views and surfaces](/docs/plugin-interface) |
| `surfaces`     | The plugin's own HTML pages               | Scripts in a sandboxed page      | [Commands, views and surfaces](/docs/plugin-interface) |
| `tools`        | Tools the agent can call                  | Runtime                          | [Runtime code and capabilities](/docs/plugin-runtime)  |
| `triggers`     | Hotkeys, schedules, events and file opens | Runtime                          | [Runtime code and capabilities](/docs/plugin-runtime)  |

Skills and MCP servers sit beside `plugin.json`, outside the extension ([Skills and MCP servers](#skills-and-mcp-servers)).

## Names and limits

- Every part has a `name` of 1 to 128 letters, digits, `_` or `-`, starting with a letter or digit and unique within its kind. Atd shows it as `<plugin>:<name>`, such as `team-conventions:triage`.
- A function name (`fn`) is a JavaScript identifier of at most 128 characters.
- Titles, descriptions, purposes and reasons hold 1 to 4000 characters, or a `%key%` reference ([Locales](#locales)).
- A plugin holds at most 1000 parts.
- A part that calls code (a hook, a tool, a trigger or a command with a `runtime` handler) is skipped when the plugin has no runtime.
- Each problem becomes a diagnostic in the build's report, and only that part is skipped.

## Instructions

```json
"instructions": [
  {
    "name": "issue-ids",
    "file": "instructions/issue-ids.md",
    "description": "How issue ids are written."
  }
]
```

- The file's text joins the agent's system prompt in every run while the plugin is on, under the plugin's name.
- It guides the agent but never grants a tool or an approval, and it does not override the user.
- A file holds at most 32768 characters. An empty file is skipped, and so is a longer one.
- A run keeps at most 8 KiB (8192 bytes of UTF-8) of one plugin's instructions and cuts the rest, with a note.
- Knowledge the agent needs only for some tasks belongs in a skill instead.

## Rules

```json
"rules": [
  {
    "name": "force-push",
    "tool": "bash",
    "match": { "command": "\\bgit\\s+push\\b.*\\s(--force|-f)\\b" },
    "effect": "ask",
    "reason": "A force push rewrites history that others may share."
  }
]
```

A rule is a fixed policy on the agent's tool calls. No code runs for it.

| Field    | Rule                                                                                                                                                                                    |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tool`   | The tool's name as the model sees it, such as `bash`, `write`, `edit`, `read` or an MCP tool's name.                                                                                    |
| `match`  | Maps input fields to JavaScript regular expressions without flags: at most 16 fields, keys of at most 128 characters, patterns of at most 1024. A dotted key reaches into nested input. |
| `effect` | `block`, `ask` or `allow`.                                                                                                                                                              |
| `reason` | What the user reads when the rule blocks or asks.                                                                                                                                       |

How Atd applies rules:

- Every pattern in `match` must match. A field that is missing or is not a string matches nothing, and an empty `match` matches every call of the tool.
- Across all plugins, the strictest matching rule decides: `block`, then `ask`, then `allow`. `allow` never approves a call that the user's permissions would ask about or refuse.
- `ask` asks the user before the call runs. In an unattended run the answer is no, and on a tool that never asks for confirmation, `ask` blocks the call.
- A pattern that is not a valid regular expression skips its rule.
- Each rule gets 50 ms per call, and each field is matched on its first 65536 characters. When a pattern runs out of time, a `block` or `ask` rule applies anyway and an `allow` rule does not. The plugin's page reports the timeout.

When the decision depends on settings or data, use a `tool.before` hook instead ([Agent hooks](/docs/plugin-hooks)).

## Commands

```json
"commands": [
  {
    "name": "file-issue",
    "title": "File an issue",
    "description": "Files an issue for what you describe.",
    "argumentHint": "<what is wrong>",
    "symbol": "exclamationmark.bubble",
    "handler": { "kind": "prompt", "file": "prompts/file-issue.md" },
    "placements": ["slash"],
    "suggestedShortcut": "CommandOrControl+Shift+I"
  }
]
```

Every enabled command is listed in Settings › Commands. `placements` offers it in more places ([Commands, views and surfaces](/docs/plugin-interface)).

### Handlers

The `handler` decides what running the command does:

| `kind`    | Fields                            | What running it does                                                                                                                                         |
| --------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `prompt`  | `template` or `file`, exactly one | Starts a run with the prompt.                                                                                                                                |
| `runtime` | `fn`                              | Calls `commands.<fn>` in the runtime. It opens no conversation and shows no result, so the function reports through a notification, a status item or a view. |
| `view`    | `view`                            | Opens one of the plugin's host views.                                                                                                                        |
| `surface` | `surface`                         | Opens one of the plugin's `window`, `panel` or `overlay` surfaces.                                                                                           |

A prompt is written inline in `template` or in a text file that `file` names:

- `$@` or `$ARGUMENTS` stands for the text the command runs with.
- `$1`, `$2`, … each become a separate text argument of the command, and `${1:-text}` gives one a default.
- Once converted, the prompt holds at most 20000 characters and cannot contain `{{`. Otherwise the command is skipped.
- The user cannot edit a plugin's prompt command, but can use Duplicate to Personal to change a copy.

### Other command fields

| Field               | Rule                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `title`             | The name the user sees.                                                                                                        |
| `description`       | At most 4000 characters.                                                                                                       |
| `argumentHint`      | At most 512 characters, such as `[since when]`.                                                                                |
| `symbol`            | An SF Symbol name for native places such as the menu bar. Atd drops a symbol macOS lacks, so pick one that exists on macOS 15. |
| `icon`              | A path to a small SVG file in the plugin. A path that does not end in `.svg` skips the command.                                |
| `placements`        | Where else the command is offered, at most 16.                                                                                 |
| `suggestedShortcut` | An accelerator such as `CommandOrControl+Shift+I`. The user takes it or not in Settings › Commands.                            |

A command whose full name, `<plugin>:<name>`, is longer than 120 characters is skipped.

## Settings

```json
"settings": { "schema": "settings.schema.json" }
```

The file is a JSON Schema object. The plugin's page shows its top-level `properties` as a form on its Settings tab:

```json title="plugin/settings.schema.json"
{
  "type": "object",
  "properties": {
    "token": { "type": "string", "title": "API token", "writeOnly": true },
    "project": {
      "type": "string",
      "title": "Project key",
      "pattern": "^[A-Z]{2,10}$",
      "examples": ["ABC"]
    },
    "limit": {
      "type": "integer",
      "title": "Issues per triage",
      "minimum": 1,
      "maximum": 50,
      "default": 20
    },
    "order": {
      "type": "string",
      "title": "Sort by",
      "oneOf": [
        { "const": "urgency", "title": "Urgency" },
        { "const": "updated", "title": "Last updated" }
      ],
      "default": "urgency"
    }
  },
  "required": ["token", "project"]
}
```

Atd edits these properties, whose keys match `^[A-Za-z_][A-Za-z0-9_]*$` and hold at most 128 characters:

- `boolean`, `string`, `number` and `integer` properties, with `title`, `description`, `default` and the type's own limits, such as `pattern` or `minimum`;
- a choice: an `enum`, or a `oneOf` of `{ "const": …, "title": … }`;
- a secret: a `string` with `"writeOnly": true`.

How the values behave:

- Atd checks each value against its property's schema (JSON Schema 2020-12). A string value holds at most 65536 characters.
- The first `examples` entry is the field's placeholder. A `default` that its own schema refuses is not offered.
- Any other property, including `writeOnly` on a choice or a non-string, is named as unsupported on the page, and the runtime gets its `default`.
- `required` lists the keys the plugin cannot work without. A required property with no value shows as a diagnostic until the user fills it, so the code must check for it.
- The runtime receives the stored value, or else the default ([Runtime code and capabilities](/docs/plugin-runtime)).

> [!WARNING]
> Mark every token, password or key `writeOnly`. Atd keeps a secret in the keychain, shows only whether it is set, and gives its value to the runtime. A `string` without `writeOnly` is kept and shown like any other setting.

## Automations

```json
"automations": [
  {
    "name": "monday-triage",
    "title": "Monday triage",
    "trigger": {
      "kind": "schedule",
      "schedule": { "kind": "weekly", "days": [1], "time": "09:00" },
      "timezone": "Europe/Berlin"
    },
    "action": { "kind": "command", "command": "triage", "input": "last week" }
  }
]
```

A plugin proposes automations, and the user decides whether they run:

- Each arrives as Needs configuration. The user chooses what its unattended runs may do, saves it and turns it on.
- The user cannot delete it, but can turn it off, or duplicate it to change it.
- At most 100 automations come from all plugins together.

For code that runs on a schedule without a conversation, use a schedule trigger in the runtime instead ([Runtime code and capabilities](/docs/plugin-runtime)).

### Triggers

`trigger` is a `schedule` or an `idle` trigger. Either may carry an IANA `timezone`, such as `Europe/Berlin`; without one it follows this Mac's time zone. A `schedule` has one of these kinds:

| `kind`     | Fields         | Rule                                                                          |
| ---------- | -------------- | ----------------------------------------------------------------------------- |
| `once`     | `at`           | An ISO 8601 time with an offset, such as `2026-12-24T09:00:00+01:00`.         |
| `interval` | `everyMinutes` | 15 to 10080, counted from the last run or from when it was turned on.         |
| `daily`    | `time`         | `HH:MM`, 24-hour.                                                             |
| `weekly`   | `days`, `time` | 1 to 7 different days, from `0` (Sunday) to `6`.                              |
| `monthly`  | `day`, `time`  | `1` to `28`, or `"last"`.                                                     |
| `cron`     | `expression`   | Five fields, 9 to 120 characters, firing no more often than every 15 minutes. |

An `idle` trigger, such as `{ "kind": "idle", "idleMinutes": 30 }`, takes `idleMinutes` from 5 to 120. It fires at most once a day, the first time the Mac has had no input for that long and none of the user's tasks is running. Folder triggers and triggers that follow another automation are not available to plugins.

### Actions

- `{ "kind": "prompt", "prompt": "…" }` starts a run with the prompt.
- `{ "kind": "command", "command": "…", "input": "…" }` runs one of the plugin's own prompt commands, with `input` as its text. Runtime, view and surface commands cannot be automated.
- Either holds at most 20000 characters of text.

## Presets

`presets` lists presets of the form `{name, title?, description?, model?: {role?, id?}, thinking?}`. Atd 0.13.0 shows them read-only on the plugin's page and runs nothing with them, so do not use a preset to deliver behavior.

## Locales

Any title, description, purpose or reason in `best.atd` may be a `%key%` reference instead of text. Atd resolves it in the app's language:

```json title="plugin/plugin.json (part)"
"best.atd": {
  "locales": "locales",
  "contributes": {
    "commands": [
      {
        "name": "triage",
        "title": "%triage.title%",
        "handler": { "kind": "prompt", "file": "prompts/triage.md" }
      }
    ]
  }
}
```

```json title="plugin/locales/en.json"
{ "triage.title": "Triage issues" }
```

```json title="plugin/locales/zh-CN.json"
{ "triage.title": "整理问题" }
```

- `locales` names the folder of flat JSON tables, one per language tag. It holds at most 64 languages and 2000 keys per table, with keys of at most 128 characters and values of at most 4000.
- Atd looks a key up in the app's language (`zh-CN`), then its base language (`zh`), then `en`. Put every key in `en.json`: a missing `en` table or key is a warning, and the reference is shown as written.
- You can localize command titles and descriptions, instruction descriptions, rule reasons, the titles of themes, surfaces, automations, triggers, status items and tools, the titles and descriptions of views and presets, capability purposes, and the titles and descriptions in the settings schema, `oneOf` titles included.
- The runtime reads the same tables with `atd.t(key, params)`.
- When your users work in one language, write plain text instead.

## Skills and MCP servers

These two belong to the Agent Plugins format itself and sit beside `plugin.json`.

Each `skills/<folder>/SKILL.md` becomes a skill named `<plugin>:<skill>`. Its frontmatter needs a `description`, and `name` defaults to the folder's name.

MCP servers go in `mcp.json`:

```json title="plugin/mcp.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "docs": {
      "type": "streamable-http",
      "url": "https://mcp.example.com/mcp"
    },
    "local": {
      "type": "stdio",
      "command": "uvx",
      "args": ["some-server"],
      "cwd": "${PLUGIN_DATA}"
    }
  }
}
```

- `type` is `stdio`, `streamable-http` or `sse`. Another `$schema` is a warning.
- A `stdio` server takes `command`, `args`, `env` and `cwd`. `command` is an executable's name or a `./` path in the plugin, never a shell line, and `cwd` starts with `./`, `${PLUGIN_ROOT}` or `${PLUGIN_DATA}`.
- Atd replaces `${PLUGIN_ROOT}` (the installed plugin's folder) and `${PLUGIN_DATA}` (its folder for lasting data) in `args`, `env` values and `cwd`. `env` cannot set either.
- A remote server takes `url` and `headers`. `url` is `https`, or `http` to this Mac, without credentials or a fragment.
- The install review lists every server, and a local server still needs the user's approval before it starts.

## Permissions

`permissions` declares what the plugin's code may do. The user reviews it before installing, and again when a new version asks for more.

```json
"permissions": {
  "capabilities": [
    {
      "op": "notifications.show",
      "purpose": "Shows the result when a triage finishes."
    },
    {
      "op": "net.fetch",
      "hosts": ["api.example.com"],
      "purpose": "Reads open issues from your tracker."
    }
  ],
  "hooks": [{ "event": "tool.before", "mode": "policy" }]
}
```

### Capabilities

- Declare one entry per capability op that the runtime or a surface calls, `{op, purpose}`, whatever its tier. A call to an op that is not declared is refused.
- `purpose` is a plain sentence the user reads in the review and in the consent.
- An op declared twice keeps the first entry.
- Ask your Atd which ops it offers, with their tiers and limits: `atd plugin capabilities` ([slots and capabilities](/docs/plugin-cli#slots-and-capabilities)).

The tier decides when the user is asked:

| Tier        | When the user is asked                                         |
| ----------- | -------------------------------------------------------------- |
| `open`      | Never.                                                         |
| `grant`     | Once per plugin and module.                                    |
| `gesture`   | The op runs on the user's own action in Atd's panel or prompt. |
| `sensitive` | Explicit consent, with a visible indicator.                    |

### Internet hosts

- The sandboxed runtime has no direct network. `atd.net.fetch` reaches only the hosts that `net.fetch` declares, and the global `fetch` fails.
- `net.fetch` needs `hosts`, and no other op takes it. It lists 1 to 64 entries.
- Each entry is a lowercase host name such as `api.example.com`, `*.example.com` for its subdomains, or `*` for any host. The review shows `*` as any host, so use it only when the user supplies the addresses.

### Hooks

`permissions.hooks` lists the agent hooks the runtime answers, each `{event, mode}`:

- `mode` is `policy` or `observe`.
- `priority` (optional, from -100 to 100, default 0) orders hooks on the same event: higher runs first.
- `scopes` (optional) names the kinds of run it applies to: `parent`, `subagent` and `codemode`.
- `volatile` applies to `prompt.compose` only.
- A plugin hooks each event and mode once, and hooks need a runtime.

[Agent hooks](/docs/plugin-hooks) covers the events and what a hook answers.

## Developing in your own folder

Atd installs a plugin from a folder of built files. You produce that folder with `atd plugin`, or with your own tools.

### Built with atd plugin

- `atd plugin init` lays out a project: the source in `plugin/` and the command's state in `.atd/`, which you do not commit.
- `atd plugin check` and `atd plugin build` report refused files, type errors, manifest diagnostics and what the review will list.
- `atd plugin push` builds into `.atd/build` and hands that folder to Atd. The first time, Atd opens its install review, where the user installs the plugin and turns it on. Later pushes reinstall it.

The [atd command reference](/docs/plugin-cli) covers every command, and [Build your first plugin](/docs/plugin-quickstart) walks through them once.

### A folder of built files

Install the folder from Settings › Extensions › Add › Install plugin, review it and turn it on. The plugin's page then shows a Development card with Follow source folder and Reinstall now:

- With Follow source folder on, Atd reinstalls the plugin when files in the folder change, then reloads its runtime and views.
- A reinstall that fails keeps the running revision.
- A change that asks for more permissions waits for the user's review.

Atd does not build such a folder: the runtime entry and the surfaces' built files must already be in it. Atd copies the folder without `node_modules` and never installs npm dependencies. To distribute your built bundle over Git, npm or the official marketplace, see [Install, share and publish plugins](/docs/plugin-publishing).

### Code built with your own tools

No public package of the plugin SDK exists yet: `atd plugin` builds with the SDK that comes with Atd. Runtime code you build with your own tools must follow these rules:

- The file that `runtime.entry` names is one ES module with every dependency bundled in. Only `node:` built-ins stay external.
- Its default export is the plugin definition, carrying the mark that `definePlugin` sets. Without the mark the runtime refuses to start.
- Every function it serves must be declared in `plugin.json`.

```js title="plugin/runtime/index.mjs"
const plugin = {
  commands: {
    async sayHello(input, atd) {
      /* … */
    },
  },
};
Object.defineProperty(plugin, Symbol.for('atd.definePlugin'), {
  value: true,
});
export default plugin;
```

Handler shapes, the sandbox and its limits are in [Runtime code and capabilities](/docs/plugin-runtime).
