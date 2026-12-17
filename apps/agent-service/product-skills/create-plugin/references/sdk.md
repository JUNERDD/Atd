# The runtime

A plugin's code lives in `runtime/index.ts`. Its default export is `definePlugin({...})` from `@atd/app-kit/plugin`. The build bundles it with its imports into `runtime/index.mjs`, the file `best.atd.runtime.entry` names. The runtime may import:

- `@atd/app-kit/plugin`;
- `node:` built-ins;
- the plugin's own modules, with their `.ts` extension, including `shared/`.

Atd starts the runtime as a sandboxed Node process when something needs it. One runtime serves every caller of the plugin.

## The definition

Every function the runtime registers must be declared in `plugin.json`. A runtime that registers anything else fails to start (`runtime_registry_mismatch`), so the review always covers what runs.

| Key                   | What it holds                                                                                  | Declared in `plugin.json` as        |
| --------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------- |
| `onStart(atd)`        | Set-up before the runtime reports ready, such as database migrations. A throw fails the start. | nothing                             |
| `onStop(atd, reason)` | Clean-up when Atd stops the runtime, under a short timeout.                                    | nothing                             |
| `hooks`               | Agent hooks by event, such as `'tool.before'` (`hooks.md`).                                    | `permissions.hooks` entries         |
| `tools`               | Tools the agent calls, by tool name.                                                           | `contributes.tools[].name`          |
| `commands`            | `runtime` commands, by function name.                                                          | `contributes.commands[].handler.fn` |
| `views`               | Host view handlers, by view name (`ui.md`).                                                    | `contributes.views[].name`          |
| `triggers`            | Trigger functions, by function name.                                                           | `contributes.triggers[].fn`         |
| `api`                 | Functions the plugin's own surfaces call (`surfaces.md`).                                      | nothing                             |

Every handler is `(input, atd) => result`, sync or async. Inputs and results are JSON. `atd.signal` is the request's `AbortSignal`: it aborts when the run stops (a tool), when the view closes (a view), or when the caller stops waiting.

```ts
import { definePlugin } from '@atd/app-kit/plugin';

export default definePlugin({
  onStart(atd) {
    atd.storage.db.exec('CREATE TABLE IF NOT EXISTS filed (id TEXT PRIMARY KEY, at TEXT NOT NULL)');
  },
  commands: {
    async newIssue(input, atd) {
      const title = (input.selection || input.text).trim().slice(0, 200);
      if (!title) return;
      // … file the issue, then report it, because a direct command has no result card.
      await atd.notifications.show({ title: atd.t('notice.filed', { id: '…' }) });
    },
  },
});
```

## What `atd` offers

### Identity and storage

- **`pluginId` and `dataDir`.** `dataDir` is the plugin's only writable directory. Every revision of the plugin shares it.
- **`storage.db`.** A `node:sqlite` `DatabaseSync` on `<dataDir>/app.db`, opened on first use. Create and migrate tables idempotently in `onStart`, because a new revision opens the same database.
- **`storage.kv`.** A small key-value store: `get(key)`, `set(key, value)`, `delete(key)` and `keys(prefix?)`.
- **`storage.files`.** Files under `<dataDir>/files`, by relative path: `read`, `readText`, `write`, `delete`, `exists` and `list`.

### Settings

- **Reading.** `settings.get(key)` and `settings.current()` give the values of the plugin's settings schema (`manifest.md`): the stored value, else the schema's `default`. A secret (`writeOnly`) arrives with its real value from the keychain.
- **When they arrive.** Atd pushes the values right after the runtime reports ready, before the first request reaches a handler, and again after every change.
  - Handlers can read them directly.
  - `onStart` runs before the first push, so never wait for settings inside `onStart`: the runtime would never report ready. Code that `onStart` starts in the background awaits `settings.ready()` instead.
  - `settings.onChange(listener)` follows later changes and answers an unsubscribe function.
- **Required values.** A required setting without a default has no value until the user fills it. Check for it and say where to fill it:

```ts
const { token } = await atd.settings.ready();
if (typeof token !== 'string' || token === '')
  throw new Error('Add your API token in the plugin’s Settings tab.');
```

### Texts and language

- **`atd.language`.** The app's language, such as `en` or `zh-CN`.
- **`atd.t(key, params)`.** Looks up `key` in the plugin's locale tables, first in that language, then in its base language, then in `en`. It answers the key itself when no table has it. `{{name}}` placeholders take `params`.

### Logs and events

- **`atd.log.info`, `warn` and `error`.** They write the runtime's log. Its recent lines are in the plugin's diagnostics: `plugin` `diagnostics` inside Atd, `atd plugin logs` outside it.
- **`atd.events.publish(channel, data)`.** Sends `data` to the plugin's open surfaces on `channel`. A channel is 1–64 characters of letters, digits and `_.:-`, and `data` is at most 4 MiB as JSON. Nothing is kept for a surface that is not open.
- **`atd.onEvent(listener)`.** Receives what the service pushes: settings, language, and `{kind: 'surface', surface, data}` for each `atd.send(data)` of an embedded surface.

### Opening UI

- **`atd.views.refresh(view)`.** Asks open copies of a host view to load again.
- **`atd.views.open(view, {context?})`.** Opens one of the plugin's host views over the panel.
- **`atd.surfaces.open(surface, {context?})`.** Opens an `overlay`, `window` or `panel` surface. Only an overlay receives `context`.

Both `open` functions need `ui.open` in `permissions.capabilities`. They work only while a command of this plugin that the user started is still running, so call them from that command's function before it returns. From a trigger, a hook, a view or background work they fail with `capability_denied`. A plugin cannot open UI on its own.

### Capabilities

Each capability module has a typed facade on `atd`: `ai`, `agent`, `memory`, `mcp`, `web`, `net`, `notifications`, `status`, `resources`, `files`, `clipboard`, `selection` and `links`. `atd.capabilities.call(op, input)` and `atd.capabilities.stream(op, input)` reach any op by id.

- **Declaration.** Every op the code calls must be declared in `permissions.capabilities` with its purpose, whatever its tier. Atd checks each call against that declaration and against the user's consent.
- **Which ops exist.** Not every op serves plugins, and not every one is available in this Atd. Ask the running Atd first: `plugin` `capabilities` inside Atd, `atd plugin capabilities` outside it. Given a module (`module`, or `--module`), it also answers each op's input and output schema.
- **Command results in calls.** When the user approves running a command as part of a voice task, a returned string or an object containing only `text` (a string) becomes task content. The next approved command or the original task agent can use it as data. The user reviews the exact input and destination before the host shares runtime output with a model. Returning text never authorizes another action. Keep it within 100,000 characters. Omit credentials and private implementation data. Return nothing for actions without text. Throw to signal failure. A window can confirm display only. A returned value never verifies an external change.
- **Ops that report.** A direct runtime command reports through `notifications.show` (`{title, body?, tag?}`), `status.set` (`ui.md`) or a view refresh.
- **The user's files.** `files.pick` and `files.save` show the system's panels. They are not the plugin's own `storage.files`.

### The network

The runtime has no network of its own. `atd.net.fetch` is the only way out, and it reaches only the hosts the `net.fetch` declaration lists.

```ts
const response = await atd.net.fetch({
  url: 'https://api.example.com/issues',
  method: 'POST', // GET when absent
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: { text: JSON.stringify({ title }) }, // or { base64 }; GET and HEAD send none
});
const text = Buffer.from(response.bodyBase64, 'base64').toString('utf8');
if (response.status >= 400) throw new Error(`The tracker answered ${response.status}: ${text}`);
```

- **The answer.** It is `{url, status, headers, bodyBase64}`, and a status of 400 or more is an answer, not a throw.
- **Limits.** Bodies are at most 2 MiB each way and a request has at most 64 headers.
- **What is not sent.** Requests carry no cookies or stored credentials, only the headers the plugin sets. Transport headers such as `host` and `content-length` are refused.
- **Redirects.** A redirect to another origin drops `authorization` and `cookie`. Only public addresses are reached.

## Tools

```json
"tools": [
  {
    "name": "find_issues",
    "title": "Find issues",
    "description": "Searches the user's issue tracker and answers matching issues with their ids, titles and states.",
    "parameters": {
      "type": "object",
      "properties": { "query": { "type": "string", "minLength": 1 } },
      "required": ["query"]
    },
    "renderer": "issue-card"
  }
]
```

- **Naming.** The model sees the tool as `plugin__<plugin>__<tool>`. The `description` (at most 4000 characters) is all the model knows about it, so say what it does and what it answers.
- **`parameters`.** A JSON Schema object, or the path of a schema file in the plugin. Atd checks each call's input against it before the function runs.
- **Approval.** Every call passes the user's approval under the task's permission tier.
- **The answer.** The function returns `{content, isError?}`:
  - `content` has at most 64 parts, each `{type: 'text', text}` or `{type: 'image', data, mimeType}` with base64 `data`;
  - `isError: true` reports a failure the model reads as one;
  - anything else, or a throw, fails the call with an error that names the plugin.
- **`renderer`.** Optionally names a `toolRenderer` surface that draws the calls (`surfaces.md`).
- **When they apply.** Tools join the runs that start after the plugin is on.

```ts
tools: {
  async find_issues(input: { query: string }, atd) {
    const issues = await searchIssues(atd, input.query);
    return { content: [{ type: 'text', text: JSON.stringify(issues) }] };
  },
},
```

## Triggers

A trigger runs a function without a conversation. Every trigger is `{name, title?, fn, kind, …}`. The user can turn each one off on the plugin's page.

| `kind`     | Field                                                                                                              | The function receives                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `schedule` | `schedule`: an automation schedule (`manifest.md` › Automations) with an optional `timezone` key beside its `kind` | `{on: 'schedule', scheduledFor}`                                                               |
| `hotkey`   | `shortcut`: an accelerator such as `CommandOrControl+Shift+K`                                                      | `{on: 'hotkey'}`                                                                               |
| `fileOpen` | `types`: 1 to 32 uniform type identifiers such as `public.image` or `com.adobe.pdf`                                | `{on: 'fileOpen', files}`                                                                      |
| `event`    | `event`                                                                                                            | Atd offers plugins no events yet. Such a trigger never runs, and the plugin's page reports it. |

- **`schedule`.**
  - Without a `timezone` it follows this Mac's time zone. An interval is at least 15 minutes.
  - An occurrence the Mac slept through is skipped, not caught up.
  - An occurrence that comes while the previous run is still going is refused.
  - A schedule trigger runs only while Atd runs. A plugin that must react at once to its triggers or keep its menu bar item fresh can ask for `resident` (`manifest.md`).
- **`hotkey`.** The trigger is listed as a command, and its `shortcut` is a suggestion the user takes or not in Settings › Commands.
- **`fileOpen`.**
  - The composer offers "Send to <plugin>" on attachments whose types the trigger declares.
  - The function gets copies of those files as resource references (`{id, name, size, mime, …}`), which only this plugin can read, with `resources.read({resourceId})`. That answers `{resource, bytesBase64}` and needs `resources.read` declared.
  - Atd maps common type identifiers to media types. One it cannot map is left out, with a diagnostic.

```ts
triggers: {
  async attachFiles(input, atd) {
    if (input.on !== 'fileOpen') return;
    for (const file of input.files) {
      const { bytesBase64 } = await atd.resources.read({ resourceId: file.id });
      atd.log.info(`Received ${file.name} (${file.mime}, ${bytesBase64.length} base64 characters).`);
    }
  },
},
```

A command or trigger function may run for at most 10 minutes before its caller stops waiting.

## Commands and `api`

- **A `runtime` command's input.** `{text, args, selection, subject?}`:
  - `text` is what the user typed after the command, and `args` its argument values;
  - `selection` is the text the place handed it (text selected in another app or in an answer, text picked in a screenshot, a turn's answer, the user's message), and is empty elsewhere;
  - `subject` names the conversation when the command ran from that conversation's menu (`itemMenu:session`).

  The function's return value is shown nowhere.

- **`api` functions.** Surfaces call them by name (`[A-Za-z_][A-Za-z0-9_]*`) with JSON input, and get JSON back. One call carries at most 4 MiB.

## The sandbox and its limits

- **Network.** The runtime has none of its own; it uses `net.fetch` for the declared hosts.
- **Writing.** It writes only in `dataDir`.
- **Resources.**
  - The V8 heap is capped at 256 MiB.
  - Memory over 768 MB for about 30 seconds, or more than 80% of one core for about a minute, stops the runtime.
- **Idling.** A runtime that nothing uses stops after 5 minutes and starts again on demand. Keep state in storage, not in module variables you cannot lose.
- **Failures.** A crash, a failed start, a limit stop or a registry mismatch counts as a failure. Three within a minute keep the runtime stopped until:
  - the user restarts it on the plugin's page;
  - a new revision is published;
  - the plugin is reloaded (`plugin` `reload` inside Atd, `atd plugin reload` outside it);
  - or Atd restarts.

  The plugin's diagnostics show the cause and the log's last lines: `plugin` `diagnostics` inside Atd, `atd plugin status` and `atd plugin logs` outside it.

- **Trust.** The user may let a plugin run outside the sandbox ("Trust this plugin" on its page). Never write code that needs it.
