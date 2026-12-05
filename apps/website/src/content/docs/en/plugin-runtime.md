---
title: Runtime code and capabilities
description: Write your plugin's code with definePlugin, and use its storage, settings, capabilities, network access, tools and triggers within the sandbox.
section: plugins
order: 4
updated: 2026-12-05
---

A plugin's runtime is the TypeScript that runs when Atd needs your plugin to do something: run a command, answer a tool call from the agent, decide in a hook, react to a trigger or serve your own surfaces. This page shows how to write it with `definePlugin`, what the `atd` object gives each function, and the limits of the sandbox it runs in.

Runtime code is the last layer to reach for. When a rule, an instruction or declarative content does the job, use that instead ([Plugins overview](/docs/plugins)). Every function you write here is also declared in `plugin.json`, which [The plugin.json manifest](/docs/plugin-manifest) covers.

## Define the runtime

Your runtime lives in `plugin/runtime/index.ts`. Its default export is the result of `definePlugin` from `@atd/app-kit/plugin`. The build bundles it with its imports into `runtime/index.mjs`, the file the manifest names as `runtime.entry`.

```ts title="plugin/runtime/index.ts"
import { definePlugin } from '@atd/app-kit/plugin';

export default definePlugin({
  onStart(atd) {
    atd.storage.db.exec(
      'CREATE TABLE IF NOT EXISTS filed (title TEXT NOT NULL, at TEXT)',
    );
  },
  commands: {
    async fileIssue(input, atd) {
      const title = (input.selection || input.text).trim().slice(0, 200);
      if (!title) return;
      atd.storage.db
        .prepare('INSERT INTO filed (title, at) VALUES (?, ?)')
        .run(title, new Date().toISOString());
      // A runtime command shows no result, so it reports what it did.
      await atd.notifications.show({ title: `Filed: ${title}` });
    },
  },
});
```

Every function has the same shape: `(input, atd) => result`, sync or async. Inputs and results are JSON. `atd` is your plugin's context, and for each request it also carries `atd.signal`, an `AbortSignal` that aborts when the caller stops waiting: the run stopped (a tool), the view closed (a view), or the deadline passed.

| Key                   | What it holds                                            | Declared in `plugin.json` as        |
| --------------------- | -------------------------------------------------------- | ----------------------------------- |
| `onStart(atd)`        | Set-up before the runtime reports ready                  | nothing                             |
| `onStop(atd, reason)` | Clean-up when Atd stops the runtime                      | nothing                             |
| `hooks`               | Agent hooks by event ([Agent hooks](/docs/plugin-hooks)) | `permissions.hooks` entries         |
| `tools`               | Tools the agent calls, by tool name                      | `contributes.tools[].name`          |
| `commands`            | `runtime` commands, by function name                     | `contributes.commands[].handler.fn` |
| `views`               | Host view handlers, by view name                         | `contributes.views[].name`          |
| `triggers`            | Trigger functions, by function name                      | `contributes.triggers[].fn`         |
| `api`                 | Functions your own surfaces call                         | nothing                             |

### Start and stop

- `onStart(atd)` runs once per process, before the runtime reports ready. Use it for set-up such as creating tables. A throw fails the start, and the runtime must report ready within 30 seconds of starting, `onStart` included.
- `onStop(atd, reason)` runs when Atd stops the runtime, and gets at most 5 seconds before the process exits. `reason` is one of `idle`, `revision`, `disabled`, `removed`, `trust`, `limits`, `restart`, `user` or `service`.
- Settings arrive after `onStart`, so never wait for them inside it ([Settings and secrets](#settings-and-secrets)).

### Declare every function

Atd compares what your runtime registers with what `plugin.json` declares. A runtime that registers a command, tool, hook, view or trigger the manifest does not declare fails to start with `runtime_registry_mismatch`, so the install review always covers what runs.

The opposite mistake fails later: a declared function the runtime lacks fails each call that reaches it. A declared `tool.before` hook without a function blocks every tool call it should check.

One process serves every caller of your plugin, and requests can overlap.

## Identity and storage

- `atd.pluginId` is your plugin's id, and `atd.dataDir` its only writable directory. Every revision of the plugin shares it.
- `atd.storage.db` is a `node:sqlite` `DatabaseSync` on `<dataDir>/app.db`, opened on first use. Create and migrate tables idempotently in `onStart`, because a new revision opens the same database.
- `atd.storage.kv` is a small key-value store: `get(key)`, `set(key, value)`, `delete(key)` and `keys(prefix?)`.
- `atd.storage.files` holds files under `<dataDir>/files` by relative path: `read`, `readText`, `write`, `delete`, `exists` and `list`. A path cannot leave that folder or be a symbolic link.

```ts
const runs = Number(atd.storage.kv.get('runs') ?? 0) + 1;
atd.storage.kv.set('runs', runs);
atd.storage.files.write('last-run.txt', new Date().toISOString());
```

Keep state in storage rather than in module variables: Atd stops a runtime that nothing uses after 5 minutes, and starts it again on demand.

## Settings and secrets

`atd.settings` holds the values of your plugin's settings schema: the stored value, else the schema's `default`. A secret field (`writeOnly: true`) arrives with its real value, read from the keychain.

```json title="plugin/settings.schema.json"
{
  "type": "object",
  "properties": {
    "token": { "type": "string", "title": "API token", "writeOnly": true },
    "project": { "type": "string", "title": "Project", "default": "main" }
  },
  "required": ["token"]
}
```

- `settings.get(key)` reads one value and `settings.current()` all of them.
- Atd pushes the values right after the runtime reports ready, before the first request reaches a handler, and again after every change. Handlers can read them directly.
- `onStart` runs before the first push. Code that `onStart` starts in the background awaits `settings.ready()` instead; awaiting it inside `onStart` itself would keep the runtime from ever reporting ready.
- `settings.onChange(listener)` follows later changes and returns a function that unsubscribes.

A required setting without a default has no value until the user fills it in. Check for it, and say where to fill it in: the **Settings** tab of your plugin's page in Settings › Extensions.

```ts
const token = atd.settings.get('token');
if (typeof token !== 'string' || token === '') {
  throw new Error('Add your API token in the plugin’s Settings tab.');
}
```

## Texts and language

- `atd.language` is the app's language, such as `en` or `zh-CN`. It is `en` until Atd first pushes it.
- `atd.t(key, params)` looks up `key` in your plugin's locale tables: first in that language, then in its base language (`zh` for `zh-CN`), then in `en`. It returns the key itself when no table has it. `{{name}}` placeholders take `params`.

The tables are flat JSON files in the folder that `best.atd.locales` names, one per language.

```json title="plugin/locales/en.json"
{ "notice.filed": "Filed issue {{id}}." }
```

```ts
await atd.notifications.show({ title: atd.t('notice.filed', { id: 142 }) });
```

## Logs and events

- `atd.log.info`, `atd.log.warn` and `atd.log.error` write the runtime's log. What the process prints to standard output and standard error lands there too. `atd plugin logs` reads the recent lines ([atd command reference](/docs/plugin-cli)).
- `atd.events.publish(channel, data)` sends `data` to your plugin's open surfaces on `channel`. A channel is 1–64 letters, digits and `_.:-`, and `data` is at most 4 MiB as JSON. Nothing is kept for a surface that is not open.
- `atd.onEvent(listener)` receives what Atd pushes: settings, the language, and `{kind: 'surface', surface, data}` for each `atd.send(data)` of an embedded surface. It returns a function that unsubscribes.

How surfaces follow a channel is in [Commands, views and surfaces](/docs/plugin-interface).

## Opening UI

- `atd.views.refresh(view)` asks the open copies of a host view to load again.
- `atd.views.open(view, { context })` opens one of your host views over the panel.
- `atd.surfaces.open(surface, { context })` opens an `overlay`, `window` or `panel` surface. Only an overlay receives `context`, which may hold a `text` and a `subject`.

Both `open` functions need `ui.open` declared under `permissions.capabilities`. They work only while a command of your plugin that the user started is still running, so call them from that command's function before it returns. A `hotkey` trigger counts as such a command. From any other trigger, a hook, a view or background work they fail with `capability_denied`: a plugin never opens UI on its own.

```json
{ "op": "ui.open", "purpose": "Opens your issues when you run Show issues." }
```

```ts
commands: {
  async showIssues(input, atd) {
    await atd.views.open('issues', { context: { text: input.selection } });
  },
},
```

## Capabilities

Everything beyond your plugin's own storage goes through Atd's capabilities. Each module has a typed facade on `atd`, and `atd.capabilities.call(op, input)` and `atd.capabilities.stream(op, input)` reach any op by its id.

| Facade                                | Ops                                                       | Shown in the review as     |
| ------------------------------------- | --------------------------------------------------------- | -------------------------- |
| `atd.ai`                              | `ai.generate`, `ai.stream`                                | Use AI                     |
| `atd.agent`                           | `agent.run`, `agent.tasks.create`, `agent.tasks.continue` | Run agent tasks            |
| `atd.memory`                          | `memory.search`, `memory.read`, `memory.write`            | Use your memory            |
| `atd.mcp`                             | `mcp.listTools`, `mcp.callTool`                           | Use MCP tools              |
| `atd.web`                             | `web.search`, `web.fetch`                                 | Search and read the web    |
| `atd.net`                             | `net.fetch`                                               | Fetch from the web         |
| `atd.notifications`                   | `notifications.show`                                      | Show notifications         |
| `atd.status`                          | `status.set`                                              | Update its menu bar item   |
| `atd.resources`                       | `resources.read`, `resources.write`                       | Store its own data         |
| `atd.files`                           | `files.pick`, `files.save`                                | Choose files               |
| `atd.clipboard`                       | `clipboard.read`, `clipboard.write`                       | Use your clipboard         |
| `atd.selection`                       | `selection.read`                                          | Read selected text         |
| `atd.links`                           | `links.open`                                              | Open links                 |
| `atd.views.open`, `atd.surfaces.open` | `ui.open`                                                 | Open its views and windows |

`atd.files` shows the system's open and save panels for the user's own files. It is not your plugin's `storage.files`.

### Declare every op

Every op your code calls must be declared under `permissions.capabilities`, with a purpose the user reads in the review, whatever its tier. Atd checks each call against that declaration, against what the user last reviewed, and against the user's consent.

```json title="plugin/plugin.json"
"permissions": {
  "capabilities": [
    {
      "op": "notifications.show",
      "purpose": "Tells you when an issue was filed."
    },
    {
      "op": "net.fetch",
      "hosts": ["api.example.com"],
      "purpose": "Files issues in your tracker."
    }
  ]
}
```

Each op has a tier, which decides what the user is asked:

| Tier in the review   | Ops                                                                  | What the user does                        |
| -------------------- | -------------------------------------------------------------------- | ----------------------------------------- |
| No permission needed | `status.set`, `ui.open`, `resources.read`, `resources.write`         | Nothing; the declaration is enough        |
| Only when you act    | `files.pick`, `files.save`, `links.open`, `agent.message` (surfaces) | Acts in the panel or prompt each time     |
| Allowed once         | Every other op                                                       | Allows the module once, and can revoke it |
| Sensitive access     | `clipboard.read`, `selection.read`                                   | Allows it explicitly, and can revoke it   |

When a call needs a consent the user has not given and no Atd window can ask, it fails at once with `capability_denied`, and the request waits in Atd for the user's answer.

### Ask what this Atd offers

Not every op serves plugins, and some are declared without being offered yet: in Atd 0.13.0, `memory.write` is one of them. Ask the running Atd before you build on an op. Given a module, it also prints each op's input and output schema.

```sh
atd plugin capabilities
atd plugin capabilities --module net
```

### When a call fails

A failed call rejects with an `Error` whose `code` says why:

- `capability_denied`: the op is not declared, was added in an update the user has not reviewed, or the user refused or could not be asked.
- `capability_unavailable`: the op is unknown, not offered by this Atd, or not available right now.
- `capability_gone`: the user revoked the consent, or turned off or removed the plugin, while the call ran.
- `payload_too_large`, `timeout` or `cancelled`: the call went over a limit, took too long, or its caller went away.
- An op's own code, such as `bad_request` for input the op refuses or `upstream_failed` for a network error.

```ts
try {
  await atd.clipboard.write({ text: summary });
} catch (error) {
  const code = error instanceof Error && 'code' in error ? error.code : '';
  atd.log.warn(`Copying failed (${String(code)}).`);
  throw error;
}
```

## The network

Your runtime has no network of its own: the global `fetch` fails with a message that points to `atd.net.fetch`. `atd.net.fetch` is the only way out, and it reaches only the hosts your `net.fetch` declaration lists.

```ts
const response = await atd.net.fetch({
  url: 'https://api.example.com/issues',
  method: 'POST', // GET when absent
  headers: {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  },
  body: { text: JSON.stringify({ title }) }, // or { base64 }
});
const text = Buffer.from(response.bodyBase64, 'base64').toString('utf8');
if (response.status >= 400) {
  throw new Error(`The tracker answered ${response.status}: ${text}`);
}
```

- **Hosts.** Each entry of `hosts` is a host name, `*.example.com` for its subdomains (not `example.com` itself), or `*` for any host, which the review lists as any website. Use `*` only when the user supplies the addresses.
- **The answer.** It is `{url, status, headers, bodyBase64}`, where `url` is the final URL. A status of 400 or more is an answer, not a throw.
- **Limits.** URLs are `http` or `https` and at most 2048 characters. Bodies are at most 2 MiB each way, and a request has at most 64 headers. GET and HEAD send no body.
- **What is sent.** Requests carry no cookies or stored credentials, only the headers you set. Transport headers such as `host` and `content-length` are refused, and so is a URL with a user name or password.
- **Redirects.** Atd follows at most 5, and each target must be a host you declared. A redirect to another origin drops `authorization` and `cookie`. Only public addresses are reached.

## Tools

A tool is a function the agent can call. Declare it under `contributes.tools`, and answer it under the same name in `tools`.

```json title="plugin/plugin.json"
"tools": [
  {
    "name": "find_issues",
    "title": "Find issues",
    "description": "Searches filed issues by title and answers their titles.",
    "parameters": {
      "type": "object",
      "properties": { "query": { "type": "string", "minLength": 1 } },
      "required": ["query"]
    }
  }
]
```

```ts
tools: {
  find_issues(input: { query: string }, atd) {
    const rows = atd.storage.db
      .prepare('SELECT title FROM filed WHERE title LIKE ? LIMIT 20')
      .all(`%${input.query}%`);
    return { content: [{ type: 'text', text: JSON.stringify(rows) }] };
  },
},
```

- **The name.** The model sees the tool as `plugin__<plugin>__<tool>`, at most 64 characters. A plugin id with characters such as `.` or `-` keeps a readable part and a short hash. The `description` (at most 4000 characters) is all the model knows about the tool, so say what it does and what it answers.
- **`parameters`.** A JSON Schema object, or the path of a schema file in the plugin. Atd checks each call's input against it before your function runs.
- **Approval.** Every call passes the user's approval under the task's permission tier before it reaches your function.
- **The answer.** Return `{content, isError?}`. `content` has at most 64 parts, each `{type: 'text', text}` or `{type: 'image', data, mimeType}` with base64 `data`. `isError: true` reports a failure the model reads as one. Anything else, or a throw, fails the call with an error that names your plugin.
- **`renderer`.** Optionally names a `toolRenderer` surface that draws the calls ([Commands, views and surfaces](/docs/plugin-interface)).
- **When tools apply.** A tool joins the runs that start after the plugin is on.

## Triggers

A trigger runs a function without a conversation. Every trigger is `{name, title?, fn, kind, …}`, and the user can turn each one off on your plugin's page.

| `kind`     | Its field                                                                         | The function receives                                                                        |
| ---------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `schedule` | `schedule`: an automation schedule, with an optional `timezone` beside its `kind` | `{on: 'schedule', scheduledFor}`                                                             |
| `hotkey`   | `shortcut`: an accelerator such as `CommandOrControl+Shift+K`                     | `{on: 'hotkey'}`                                                                             |
| `fileOpen` | `types`: 1 to 32 uniform type identifiers such as `public.image`                  | `{on: 'fileOpen', files}`                                                                    |
| `event`    | `event`                                                                           | Nothing: Atd offers plugins no events yet, so it never runs and the plugin's page reports it |

```json title="plugin/plugin.json"
"triggers": [
  {
    "name": "morning-sync",
    "title": "Morning sync",
    "fn": "sync",
    "kind": "schedule",
    "schedule": { "kind": "daily", "time": "09:00" }
  },
  {
    "name": "attach",
    "title": "Attach to an issue",
    "fn": "attachFiles",
    "kind": "fileOpen",
    "types": ["public.image", "com.adobe.pdf"]
  }
]
```

```ts
triggers: {
  async sync(input, atd) {
    if (input.on !== 'schedule') return;
    atd.log.info(`Sync scheduled for ${input.scheduledFor}`);
  },
  async attachFiles(input, atd) {
    if (input.on !== 'fileOpen') return;
    for (const file of input.files) {
      const { bytesBase64 } = await atd.resources.read({ resourceId: file.id });
      atd.log.info(`${file.name}: ${bytesBase64.length} base64 characters`);
    }
  },
},
```

- **`schedule`.** The schedule kinds are those of automations, such as `daily`, `weekly`, `interval` or `cron`. Without a `timezone` it follows this Mac's time zone, and an interval is at least 15 minutes. An occurrence the Mac slept through is skipped, not caught up, and one that comes while the previous run is still going is refused. A schedule trigger runs only while Atd runs.
- **`hotkey`.** Atd lists the trigger as a command. Its `shortcut` is a suggestion the user takes or leaves in Settings › Commands.
- **`fileOpen`.** The composer offers **Send to** followed by your plugin's name on attachments of the declared types. Your function gets copies of those files as resource references (`{id, name, size, mime, …}`) that only your plugin can read, with `resources.read`. Atd maps common type identifiers to media types and reports one it cannot map.

A command or trigger function may run for at most 10 minutes before its caller stops waiting.

## Commands and api

A `runtime` command's function receives `{text, args, selection, subject?}`:

- `text` is what the user typed after the command, and `args` its argument values.
- `selection` is the text the place handed it: text selected in another app or in an answer, text picked in a screenshot, a turn's answer or the user's message. It is empty elsewhere.
- `subject` names the conversation when the command ran from that conversation's menu (`itemMenu:session`).

The function's return value is shown nowhere. Report what happened through `notifications.show` (`{title, body?, tag?}`, where a notice with the same `tag` replaces your earlier one), your menu bar item with `status.set`, or a view refresh.

`api` functions serve your own surfaces. An embedded surface calls one with `atd.call(name, input)`, and a `window` or `panel` page through `api` of `@atd/app-kit/client`. Names are `[A-Za-z_][A-Za-z0-9_]*`, input and result are JSON, and one call carries at most 4 MiB.

```ts
commands: {
  async countWords(input, atd) {
    const words = input.selection.split(/\s+/).filter(Boolean).length;
    await atd.notifications.show({ title: `${words} words`, tag: 'count' });
  },
},
api: {
  recent(_input, atd) {
    return atd.storage.db.prepare('SELECT title FROM filed LIMIT 10').all();
  },
},
```

## The sandbox and its limits

### When the runtime runs

- Atd starts the runtime as a sandboxed Node process when something needs it: a command, a tool call or hook in a run, a view, a surface or a trigger. A run's start warms the runtimes that declare hooks or tools.
- A runtime that nothing uses stops after 5 minutes and starts again on demand.
- `"resident": true` under `best.atd.runtime` asks to keep the runtime running with Atd, so triggers and the menu bar item respond at once. It applies only when the user turns on **Keep running in the background** on the plugin's page, so ask for it only when a trigger or status item needs it.
- A run uses your plugin as it was when the run started, so an old and a new revision can run side by side for a while.

### What the sandbox allows

- **Network.** None of its own; it uses `atd.net.fetch` for the declared hosts.
- **Files.** It writes only in `atd.dataDir`. In your home folder, it reads only its own code and its data directory.
- **Processes.** It cannot start other programs.
- **Messages.** One request, answer or published event carries at most 4 MiB.

### Resource limits

- The V8 heap is capped at 256 MiB.
- Memory over 768 MB for about 30 seconds, or more than 80% of one core for about a minute, stops the runtime. The plugin's page warns first.
- Policy hooks have their own deadlines of 1 to 3 seconds ([Agent hooks](/docs/plugin-hooks)), and a host view's call gives up after 30 seconds.

### Failures

A crash, a failed start, a limit stop or a registry mismatch counts as a failure. Three within a minute keep the runtime stopped, and its tools and hooks with it, until one of these happens:

- the user chooses **Start again** on the plugin's page;
- a new revision is published;
- you run `atd plugin reload`;
- Atd restarts.

`atd plugin status` and `atd plugin logs` show the cause and the log's last lines.

### Trust

For plugins installed from a local folder or built by Atd's agent, the user can let the runtime run outside the sandbox with **Trust this plugin** on its page: it then runs with the user's own access until its code changes. Plugins installed from Git, npm or the marketplace can never be trusted. Never write code that needs trust. The one exception is the `context.rewrite` hook, which runs only in a trusted runtime.

## Imports and the build

The runtime may import:

- `@atd/app-kit/plugin`;
- `node:` built-ins;
- your plugin's own files by relative path with their `.ts` extension, including `shared/`.

Plugins take no npm packages: any other import fails the build with `import_not_allowed`. The build inlines everything but the `node:` built-ins into one ESM file, `runtime/index.mjs`.

```ts title="plugin/runtime/index.ts"
import path from 'node:path';
import { definePlugin, type PluginAtd } from '@atd/app-kit/plugin';
import { parsePaths } from './paths.ts';
```

Import types with `import type`, or `type` inside the braces. The type check is strict and covers `runtime/`, `surfaces/` and `shared/`. It reports errors without blocking the build; `atd plugin check` runs it with the build.
