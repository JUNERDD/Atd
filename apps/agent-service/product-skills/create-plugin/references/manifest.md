# The manifest and declarative parts

A plugin's source sits in one folder, `plugin/` by default: in the task's folder when Atd's agent writes it, and at the top of the project that `atd plugin init` set up when an agent outside Atd writes it.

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
  ...                     any other file plugin.json names: instructions, agents, prompts, schemas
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
- Hook scripts and command or agent folders of other plugin formats are not part of the base format; declare subagents, commands and hooks under `best.atd` instead.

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
- `${settings.KEY}` expands a setting declared in `contributes.settings` (`settings.schema.json`) in a single non-recursive pass:
  - Allowed in HTTP `headers` values, HTTP `url` templates (non-secret settings only, paired with `mcpPolicies`), `mcpAuth` `clientId`, and stdio `args` and `env` values.
  - Forbidden in stdio `command` or `cwd`, in HTTP `url` when the setting is `writeOnly: true`, and in `SKILL.md` or any model-visible text.
  - While a referenced setting has no value, Atd holds the MCP server back (`needs-config`) instead of sending an empty header or credential, and duplicating the server to Personal strips any secret-backed entries.
- The review lists every server, and local servers still need the user's approval before they start.

## The best.atd extension

```json
"best.atd": {
  "engines": { "atd": "^1.1.0" },
  "runtime": { "entry": "runtime/index.mjs" },
  "permissions": { "capabilities": [], "hooks": [] },
  "mcpAuth": {},
  "mcpPolicies": {},
  "prerequisites": [],
  "contributes": { },
  "locales": "locales"
}
```

- **`engines.atd`.** A semver range checked against Atd's plugin API version, which is `1.1.0`. A plugin whose range does not match, or is not a range, cannot be turned on. Write `^1.1.0` when the plugin relies on `1.1.0` capabilities (`contributes.agents`, `${settings.KEY}` in `mcp.json`, `mcpAuth`, `mcpPolicies`, `prerequisites` or `helpUrl` in `settings.schema.json`), or `^1.0.0` when `1.0.0` suffices.
- **`runtime`.** Present only when the plugin has `runtime/index.ts`.
  - `entry` must be `runtime/index.mjs`, the file the build makes.
  - Leave `activation` out. A runtime starts when something needs it, and a run warms runtimes that have tools or hooks so they answer in time. `"activation": ["onRun"]` also warms it when any run starts.
  - `"resident": true` asks to keep the runtime running with Atd, so its triggers and menu bar item respond at once. It takes effect only when the user turns on "Keep running in the background" on the plugin's page. Ask for it only when a trigger or status item really needs it.
- **`permissions.capabilities`.** One entry per capability op the runtime or a surface calls, `{op, purpose}`, whatever its tier.
  - `purpose` is a plain sentence the user reads in the review and in the consent.
  - `net.fetch` also lists `hosts`: host names such as `api.example.com`, or `*.example.com` for its subdomains. `"*"` reaches any host; use it only when the user supplies the addresses.
  - A call to an op that is not declared is refused.
  - Ask the running Atd for the ops, their tiers and limits, and whether it offers them: `plugin` `capabilities` inside Atd, `atd plugin capabilities` outside it.
- **`permissions.hooks`.** The agent hooks the runtime answers; see `hooks.md`.
- **`contributes`.** The parts. The declarative ones are below. Commands, settings and status items are here too, while their placement is in `ui.md`. Tools and triggers are in `sdk.md`, views and themes in `ui.md`, and surfaces in `surfaces.md`.
- **`mcpAuth`.** Pre-registered OAuth 2.1 client metadata keyed by HTTP MCP server name, for remote servers without dynamic client registration or where the user brings their own OAuth app:
  - Takes `clientId` (which may expand `${settings.KEY}`), `callbackPort` (`1..65535`), `authServerMetadataUrl` (`https://`, or loopback `http://`, without credentials or a fragment), and `clientSecretSetting` (naming a `"type": "string", "writeOnly": true` property in `settings.schema.json` whose secret Atd reads from the keychain at runtime).
  - Never put a literal `clientSecret` in the bundle; `mcpAuth` rejects unknown fields, and an HTTP server that uses OAuth must omit a static `Authorization` header in `mcp.json`.
- **`mcpPolicies`.** Host allowlist policies keyed by HTTP MCP server name, required whenever an HTTP `url` in `mcp.json` interpolates `${settings.KEY}`:
  - `allowedHostSuffixes`: leading-dot lowercase DNS suffixes such as `[".cloud.databricks.com", ".azuredatabricks.net"]`; the resolved ASCII hostname must match a suffix with at least one non-empty label before the leading dot.
  - `allowCustomHttpsHost`: allows user-supplied self-hosted `https://` domains while still refusing credentials, fragments, and private, loopback, link-local, CGNAT or ULA IP literals.
  - `allowLoopback`: permits `localhost`, `127.0.0.1` and `::1` (including `http://` on those three loopback hosts) for local development servers.
- **`prerequisites`.** External local CLI binaries a stdio plugin expects on `PATH` (`[{ "kind": "binary", "command": "uvx", "label"?: …, "installUrl"?: "https://…", "installCommand"?: "…" }]`). Atd checks `PATH` read-only without executing the binary and shows `installUrl` / `installCommand` for the user to run themselves. Leave `npx` out: Atd falls back to its bundled Node runtime automatically when `npx` is not on `PATH`.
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

## Agents

```json
"agents": [
  {
    "name": "diff-auditor",
    "description": "Audits git diffs for regressions and edge cases.",
    "file": "agents/diff-auditor.md",
    "tools": ["read", "grep", "find", "ls"],
    "model": "inherit"
  }
]
```

A plugin may declare read-only subagents that the parent agent delegates to by `<plugin>:<name>`.

- **`name`.** Item name, unique among the plugin's agents.
- **`description`.** Non-empty plain text (1 to 4000 characters) telling the parent agent when to delegate to this subagent.
- **`file`.** Plugin-relative path to a non-empty UTF-8 file of at most 200,000 characters; its trimmed contents become the subagent's system prompt.
- **`tools`.** Optional list of up to 256 non-empty tool names (each at most 256 characters). Supported Atd subagent tool names are `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `web_search`, and `fetch_content` (plus `command` for saved commands); unknown names are silently dropped at run time. Omit it or leave it empty to inherit the run's default subagent tool ceiling.
- **`model`.** Optional model hint (1 to 256 characters, such as `inherit`). Atd runs subagents on the parent run's model, so the hint is kept in the normalized bundle and ignored at run time.
- **Standalone subagents.** A plugin's subagent is read-only to the user, who can toggle it or duplicate it to Personal to edit it. A standalone subagent belongs in Personal agents (`create-subagent`), not a plugin.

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

| `kind`    | Field                              | What running it does                                                                                                                                                                                                              |
| --------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`  | `template` or `file` (exactly one) | Starts a run with the prompt. `$1`, `$2`, … are the arguments, and `$@` or `$ARGUMENTS` is all of them.                                                                                                                           |
| `runtime` | `fn`                               | Calls the runtime's `commands.<fn>` with `{text, args, selection, subject?}`. A direct invocation reports through a notification, status item or view. For approved steps during calls, see the text result contract in `sdk.md`. |
| `view`    | `view`                             | Opens the plugin's host view (`ui.md`).                                                                                                                                                                                           |
| `surface` | `surface`                          | Opens an `overlay`, `window` or `panel` surface (`surfaces.md`).                                                                                                                                                                  |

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

- a `boolean`, `string`, `number` or `integer`, with `title`, `description`, `default`, optional `examples` (the first string becomes the text field's placeholder), optional `helpUrl` (a credential-free `https://` link where the user obtains the key or workspace domain) and the type's own limits;
- a choice: an `enum`, or `oneOf` of `{ "const": …, "title": … }`;
- a secret: a `string` with `"writeOnly": true`.

How the values behave:

- **Secrets.** Atd keeps a secret in the keychain and only shows whether it is set. The runtime receives its value, and `mcp.json` / `mcpAuth` can reference it via `${settings.KEY}` or `clientSecretSetting`.
- **Unsupported properties.** The page names any other property as unsupported, and the runtime gets its `default`.
- **Required properties.** `required` lists the keys the plugin cannot work without. The user cannot clear a required property that has no default, but it stays empty until they fill it, so the code must check for it (`sdk.md`).
- **What the runtime receives.** The stored value, or else the default (`sdk.md`).

```json
{
  "type": "object",
  "properties": {
    "token": {
      "type": "string",
      "title": "API token",
      "writeOnly": true,
      "examples": ["tok_live_..."],
      "helpUrl": "https://console.example.com/settings/tokens"
    },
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

## Details page

Use `contributes.detail` to give the plugin's details page an Overview with the plugin's own text and images. It is visible when someone previews the plugin before installation and when they open its installed details, including while the plugin is off. Atd supplies the install, configuration and permission controls.

Write up to eight sections in display order. Each section can be text or a gallery:

```json
"detail": [
  { "kind": "text", "title": "%overview.title%", "body": "%overview.body%" },
  {
    "kind": "gallery",
    "title": "%theme.title%",
    "description": "%theme.description%",
    "images": [
      { "file": "best.atd/detail/light.png", "alt": "%preview.light.alt%", "caption": "%appearance.light%" },
      { "file": "best.atd/detail/dark.png", "alt": "%preview.dark.alt%", "caption": "%appearance.dark%" }
    ]
  }
]
```

- Text uses plain copy and line breaks. A text title and a gallery description are optional.
- Each gallery takes one or two PNGs from the bundle. Provide descriptive alt text for each. Captions are optional, and two images sit side by side when the page is wide enough.
- Keep images within 2400 × 1800 pixels and 128 KiB each, and within 512 KiB combined. The overview uses these bundled PNGs and text, so it needs no network access, runtime or permissions.
- Write literal text or use `%key%` for titles, body, descriptions, alt text and captions. Theme gallery images should show the actual palette applied to a realistic example, with both appearances where the theme supports them.

## Locales

Any title, description, purpose or reason in `best.atd` may be a reference `%key%` instead of text. Atd resolves it in the app's language.

- **Where the tables are.** `"locales": "locales"` names the folder of flat JSON tables, one per language: `en.json`, `zh-CN.json`, ….
- **The fallback.** Every referenced key must be in `en.json`, which is the fallback.
- **In code.** The runtime reads the same tables with `atd.t(key, params)` (`sdk.md`).
- **When to bother.** Write plain English text unless the user works in more than one language.

## Development from a folder the user owns

Atd's agent builds with the `plugin` tool only from its task's folder. A plugin the user keeps in a folder of their own is developed in place, in one of two ways.

**With `atd plugin`.** Atd comes with the `atd` command (`Contents/Resources/bin/atd` in its app bundle), which builds a project's plugin the way the `plugin` tool does:

- `atd plugin init` sets up a project: the source in `plugin/`, and the command's own state in `.atd/`, which is not committed. The project's other files, such as `package.json`, lint configuration or tests, stay outside `plugin/`, where the build never sees them.
- `atd plugin check` and `atd plugin build` report what a build reports: refused files, type errors, manifest diagnostics, and what the review will list. They run in Atd when it is open, and locally otherwise.
- `atd plugin push` builds the plugin into `.atd/build` and installs that folder. The first time, Atd opens its install review, and the user installs the plugin and turns it on there. Later pushes reinstall it, and a change that asks for more permissions waits for the user's review.
- `atd plugin status`, `logs` and `reload` diagnose and restart it.

When the user develops the plugin with another agent, such as a coding agent in their editor or terminal, that agent follows the `atd-plugin` skill. Given the folder that agent loads its skills from, `atd plugin skill export <skills folder>` writes the skill and these references into `<skills folder>/atd-plugin`.

**From a folder of built files.** The user installs the folder from Settings › Extensions › Add › Install plugin, reviews it and turns it on. On the plugin's page, the Development card offers "Follow source folder" and "Reinstall now":

- With "Follow source folder" on, Atd reinstalls the plugin when files in the folder change, then reloads its runtime and views.
- A reinstall that fails keeps the running revision.
- A change that asks for more permissions waits for the user's review.

Atd does not build a folder installed this way. Its `runtime/index.mjs` and its surfaces' built files must already be in the folder.

Either way, Atd's agent may edit the user's files when they ask, with the ordinary file tools, but the `plugin` tool does not build them: the user builds and pushes with `atd plugin`, or builds with their own tools.

### Code built outside Atd

There is no public package of the plugin SDK yet; `atd plugin` builds with the SDK that comes with Atd. Runtime code built with the user's own tools instead must still follow these rules:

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
