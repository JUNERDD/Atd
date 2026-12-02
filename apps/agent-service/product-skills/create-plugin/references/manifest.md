# The manifest and declarative parts

A plugin's source sits in one folder of the task, `plugin/` by default:

```
plugin/
  plugin.json             the manifest: Agent Plugins format with the best.atd extension
  runtime/index.ts        optional runtime code, built to runtime/index.mjs (sdk.md)
  runtime/*.ts            more runtime modules, imported with their .ts extension
  surfaces/<name>/        optional surfaces: index.html and its sources (surfaces.md)
  shared/                 code that the runtime and the surfaces both import
  skills/<name>/SKILL.md  optional skills
  mcp.json                optional MCP servers
  locales/<lng>.json      optional translations of the manifest's texts and of atd.t
  best.atd/               optional home for the extension's larger files, such as themes
  ...                     any other file plugin.json names: instructions, prompts, schemas
```

Paths in `plugin.json` are relative to the folder and cannot leave it. The build replaces `runtime/` and `surfaces/` with what it builds and copies everything else as written.

## plugin.json

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "protected-paths",
  "version": "0.1.0",
  "description": "Keeps the agent away from files you protect.",
  "extensions": { "best.atd": {} }
}
```

### Top-level fields

- **`$schema`.** Exactly the URL above.
- **`name`.** The plugin's id. It is 1 to 64 characters of `a-z`, `0-9`, `.` and `-`, starts and ends with a letter or digit, and contains no `--` or `..`.
  - It cannot be the name of a plugin installed from another source.
  - Names of the form `app-` followed by ten letters or digits belong to user apps.
  - Keep the name once the plugin is published: a build under another name is a different plugin.
- **Metadata.** `version`, `description`, `homepage`, `repository` (a string), `license`, `author` (an object with `name` and optionally `email` and `url`) and `keywords` (strings). Atd shows them on the plugin's page.
- **Unknown fields.** Other top-level fields are reported and ignored.

### What Atd reads

- Atd reads only the `best.atd` extension.
- In the format itself it reads `skills/` and `mcp.json`.
- Subagents, hook scripts and command folders of other plugin formats are not part of this format.

### Skills and MCP servers

**Skills.** Each folder under `skills/` with a `SKILL.md` becomes a skill named `<plugin>:<skill>`, written like any skill (frontmatter `name` and `description`).

**MCP servers** go in `mcp.json`:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "docs": { "type": "streamable-http", "url": "https://mcp.example.com/mcp" },
    "local": { "type": "stdio", "command": "uvx", "args": ["some-server"], "env": {} }
  }
}
```

- `type` is `stdio`, `streamable-http` or `sse`.
- A stdio server takes `command`, `args`, `env` and `cwd`. A remote server takes `url` and `headers`.
- The approval lists every server, and local servers still need the user's approval before they start.

## The best.atd extension

```json
"best.atd": {
  "engines": { "atd": "^1.0.0" },
  "runtime": { "entry": "runtime/index.mjs" },
  "permissions": { "capabilities": [], "hooks": [] },
  "contributes": { },
  "locales": "locales"
}
```

- **`engines.atd`.** A semver range checked against Atd's plugin API version, which is `1.0.0`. A plugin whose range does not match, or is not a range, cannot be turned on. Write `^1.0.0`.
- **`runtime`.** Present only when the plugin has `runtime/index.ts`.
  - `entry` must be `runtime/index.mjs`, the file the build makes.
  - Leave `activation` out. A runtime starts when something needs it, and a run warms runtimes that have tools or hooks so they answer in time. `"activation": ["onRun"]` also warms it when any run starts.
  - `"resident": true` asks to keep the runtime running with Atd, so its triggers and menu bar item respond at once. It takes effect only when the user turns on "Keep running in the background" on the plugin's page. Ask for it only when a trigger or status item really needs it.
- **`permissions.capabilities`.** One entry per capability op the runtime or a surface calls, `{op, purpose}`, whatever its tier.
  - `purpose` is a plain sentence the user reads in the approval and in the consent.
  - `net.fetch` also lists `hosts`: host names such as `api.example.com`, or `*.example.com` for its subdomains. `"*"` reaches any host; use it only when the user supplies the addresses.
  - A call to an op that is not declared is refused.
  - Run `plugin` `capabilities` for the ops, their tiers and limits, and whether this Atd offers them.
- **`permissions.hooks`.** The agent hooks the runtime answers; see `hooks.md`.
- **`contributes`.** The parts. The declarative ones are below. Commands, settings and status items are here too, while their placement is in `ui.md`. Tools and triggers are in `sdk.md`, views and themes in `ui.md`, and surfaces in `surfaces.md`.
- **`locales`.** See "Locales" below.

### Names and limits

- Every part has a `name`: 1 to 128 letters, digits, `_` or `-`, starting with a letter or digit. It is unique within its kind. Atd shows it as `<plugin>:<name>`.
- A function name (`fn`) is a JavaScript identifier.
- A part that refers to code (a hook, a tool, a trigger or a `runtime` command) is skipped when the plugin has no runtime.
- Every problem is reported as a diagnostic in the build's answer, and the part is skipped.

## Instructions

```json
"instructions": [{ "name": "ids", "file": "instructions/ids.md", "description": "How issue ids are written." }]
```

- The file's text joins the agent's system prompt in every run while the plugin is on, under the plugin's name.
- It guides the agent, but never grants a tool or an approval, and it does not override the user.
- Each file holds at most 32768 characters. The run keeps at most 8 KiB of one plugin's instructions together and cuts the rest.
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

A rule is a fixed policy on the agent's tool calls, and no code runs for it.

- **`tool`.** The tool's name as the model sees it, such as `bash`, `write`, `edit`, `read` or an MCP tool's name.
- **`match`.** Maps an input field to a JavaScript regular expression without flags (at most 16 fields). A dotted key reaches into nested input.
  - Every pattern must match.
  - A field that is missing, or is not a string, matches nothing.
- **`effect`.** `block`, `ask` or `allow`.
  - Across all plugins the strictest matching rule decides.
  - `allow` never approves a call the user's permissions would ask about or refuse.
- **`reason`.** The user reads it when the rule blocks or asks.
- **Time limit.** A pattern that runs out of time applies its rule anyway when the effect is `block` or `ask`.
- **When to use code instead.** Use a `tool.before` hook only when the decision depends on settings or data (`hooks.md`).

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

Every enabled command appears in the command list, the launcher and Settings › Commands.

### `handler`

The handler decides what the command does:

| `kind`    | Field                              | What running it does                                                                                                                                                                                              |
| --------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`  | `template` or `file` (exactly one) | Starts a run with the prompt. `$1`, `$2`, … are the arguments, and `$@` or `$ARGUMENTS` is all of them.                                                                                                           |
| `runtime` | `fn`                               | Calls the runtime's `commands.<fn>` with `{text, args, selection, subject?}`. It opens no conversation and shows no result, so the function reports through a notification, its status item or a view (`sdk.md`). |
| `view`    | `view`                             | Opens the plugin's host view (`ui.md`).                                                                                                                                                                           |
| `surface` | `surface`                          | Opens an `overlay`, `window` or `panel` surface (`surfaces.md`).                                                                                                                                                  |

### Other fields

- **`symbol`.** An SF Symbol name that exists on macOS 15.0. `icon` is instead a path to a small SVG file in the plugin.
- **`placements`.** Where else the command is offered; see `ui.md`. At most 16.
- **`suggestedShortcut`.** An accelerator such as `CommandOrControl+Shift+I`. It is only a suggestion: the user takes it or not in Settings › Commands.
- **Saved commands.** A plugin's prompt command is read-only to the user, who can duplicate it to Personal to change it. A prompt the user only wants saved for themselves is a saved command (`create-command`), not a plugin.

## Settings

```json
"settings": { "schema": "settings.schema.json" }
```

The schema file is a JSON Schema object. The plugin's page shows its top-level `properties` as a form on the Settings tab.

Atd edits these properties (keys match `^[A-Za-z_][A-Za-z0-9_]*$`):

- a `boolean`, `string`, `number` or `integer`, with `title`, `description`, `default` and the type's own limits;
- a choice: an `enum`, or `oneOf` of `{ "const": …, "title": … }`;
- a secret: a `string` with `"writeOnly": true`.

How the values behave:

- **Secrets.** Atd keeps a secret in the keychain and only shows whether it is set. The runtime receives its value.
- **Unsupported properties.** The page names any other property as unsupported, and the runtime gets its `default`.
- **Required properties.** `required` lists the keys the plugin cannot work without. The user cannot clear a required property that has no default, but it stays empty until they fill it, so the code must check for it (`sdk.md`).
- **What the runtime receives.** The stored value, or else the default (`sdk.md`).

```json
{
  "type": "object",
  "properties": {
    "token": { "type": "string", "title": "API token", "writeOnly": true },
    "onWrite": {
      "type": "string",
      "title": "When the agent would change one",
      "oneOf": [
        { "const": "ask", "title": "Ask me first" },
        { "const": "block", "title": "Refuse" }
      ],
      "default": "ask"
    }
  },
  "required": ["token"]
}
```

## Automations

```json
"automations": [
  {
    "name": "monday-triage",
    "title": "Monday triage",
    "trigger": { "kind": "schedule", "schedule": { "kind": "weekly", "days": [1], "time": "09:00" } },
    "action": { "kind": "command", "command": "triage", "input": "last Monday" }
  }
]
```

A plugin proposes automations, and the user decides whether they run:

- **They start unset.** Each arrives as "needs configuration". The user sets up what its unattended runs may do, then turns it on. They cannot delete it, but can turn it off or duplicate it to change it.
- **`trigger`.** Either kind of trigger may carry an IANA `timezone`; without one it runs in this Mac's time zone.
  - `schedule`, with a `schedule` of one of these kinds:
    - `once {at}`
    - `interval {everyMinutes}`, from 15 to 10080
    - `daily {time: "HH:MM"}`
    - `weekly {days: [0-6], time}`
    - `monthly {day: 1-28 | "last", time}`
    - `cron {expression}`
  - `idle`, with `idleMinutes` from 5 to 120.
  - Folder triggers and triggers that follow another automation are not available to plugins.
- **`action`.** Either kind holds at most 20000 characters of text.
  - `{kind: "prompt", prompt}`.
  - `{kind: "command", command, input?}` naming one of the plugin's own prompt commands. Runtime, view and surface commands cannot be automated.
- **Limit.** At most 100 automations come from plugins.

For code that runs on a schedule without a conversation, use a schedule trigger instead (`sdk.md`).

## Presets

`presets` (`{name, title?, description?, model?: {role?, id?}, thinking?}`) appear read-only on the plugin's page. Nothing runs with a preset yet, so do not use one to deliver behaviour.

## Locales

Any title, description, purpose or reason in `best.atd` may be a reference `%key%` instead of text. Atd resolves it in the app's language.

- **Where the tables are.** `"locales": "locales"` names the folder of flat JSON tables, one per language: `en.json`, `zh-CN.json`, ….
- **The fallback.** Every referenced key must be in `en.json`, which is the fallback.
- **In code.** The runtime reads the same tables with `atd.t(key, params)` (`sdk.md`).
- **When to bother.** Write plain English text unless the user works in more than one language.

## Development from a folder the user owns

The `plugin` tool builds only from this task's folder. A user who keeps a plugin in a folder of their own installs it there and develops it in place:

1. They install it from Settings › Extensions › Install plugin, choosing the folder. They review it and turn it on.
2. On the plugin's page, the Development card offers "Follow source folder" and "Reinstall now".
   - With "Follow source folder" on, Atd reinstalls the plugin when files in the folder change, then reloads its runtime and views.
   - A reinstall that fails keeps the running revision.
   - A change that asks for more permissions waits for the user's review.

Atd does not build a folder installed this way. Its `runtime/index.mjs` and its surfaces' built files must already be in the folder. You may edit files there when the user asks, with the ordinary file tools; the `plugin` tool does not build them.

### Code built outside Atd

There is no public package of the plugin SDK yet. Runtime code built with the user's own tools must still follow these rules:

- **The entry.** The entry named in `runtime.entry` is one ES module, with every dependency bundled into it. Only `node:` built-ins stay external.
- **The default export.** It is the plugin definition with the plugin mark that `definePlugin` sets:

  ```js
  const plugin = {
    commands: {
      async sayHello(input, atd) {
        /* … */
      },
    },
  };
  Object.defineProperty(plugin, Symbol.for('atd.definePlugin'), { value: true });
  export default plugin;
  ```

  Without the mark the runtime refuses to start.

- **The rest.** The handler shapes, sandbox and limits are those in `sdk.md`.
