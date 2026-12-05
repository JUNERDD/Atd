---
title: Agent hooks
description: Let your plugin take part in the agent's work. Check tool calls before they run, change results, add to the system prompt and watch runs end.
section: plugins
order: 5
updated: 2026-12-05
---

A hook lets your plugin's runtime take part in the agent's work: decide on a tool call before it runs, change a result, add to the system prompt, rewrite the user's message, or watch a run end. This page shows how to declare and answer hooks, what each event receives and may answer, and what happens when a hook is slow or fails. It ends with a complete plugin built on two hooks.

Hooks are functions of your runtime, so read [Runtime code and capabilities](/docs/plugin-runtime) first. They are also the most sensitive part of a plugin:

- they run on every matching step of every run while the plugin is on;
- a slow hook slows the agent down;
- the install review lists each one.

## When to use a hook

Use a hook only when the decision needs code: your settings, your plugin's data, or logic a pattern cannot express. Two lighter parts often do the job ([The plugin.json manifest](/docs/plugin-manifest)):

- a **rule** decides a tool call from a fixed pattern on its input, such as asking before any `git push --force`, and runs no code;
- an **instruction** adds fixed text to what the agent knows.

## Declare a hook

Declare each hook under `best.atd.permissions.hooks`, and answer it in `hooks` under the same event name.

```json title="plugin/plugin.json"
"permissions": {
  "hooks": [
    { "event": "tool.before", "mode": "policy", "priority": 50 },
    { "event": "prompt.compose", "mode": "policy", "volatile": true }
  ]
}
```

```ts title="plugin/runtime/index.ts"
import { definePlugin } from '@atd/app-kit/plugin';

export default definePlugin({
  hooks: {
    'tool.before'(call) {
      if (call.tool !== 'write') return null;
      const file = String(call.input.path);
      // Decide from your settings or data; null means no objection.
      return { decision: 'ask', reason: `${file} is protected.` };
    },
    'prompt.compose'(_payload, atd) {
      const guide = atd.settings.get('styleGuide');
      if (typeof guide !== 'string' || guide === '') return null;
      return { section: `Follow the team's style guide: ${guide}` };
    },
  },
});
```

| Field      | Values                                                    | Default             |
| ---------- | --------------------------------------------------------- | ------------------- |
| `event`    | One of the ten events below                               | required            |
| `mode`     | `policy` or `observe`: the one mode its event runs in     | required            |
| `priority` | An integer from -100 to 100; higher runs first            | `0`                 |
| `scopes`   | 1 to 3 of `parent`, `subagent` and `codemode`             | the event's default |
| `volatile` | `true` to compute a `prompt.compose` section on every run | `false`             |

- **Modes.** Each event runs in exactly one mode. A policy hook may change or stop what the agent does; an observe hook only watches, and Atd ignores its answer. A declaration in the other mode never runs, and the plugin's page says so.
- **Order.** Hooks of one event run by priority, highest first, then by plugin id.
- **Scopes.** `parent` is the task's own run, `subagent` a subagent's run, and `codemode` the tool calls a code mode script makes, which only `tool.before` and `tool.after` see.
- **Limits.** A plugin declares at most 32 hooks, one per event and mode: a repeated one is skipped with a warning. A hook needs a runtime, and an event this Atd does not dispatch is listed as unsupported.
- **Names.** The review and the diagnostics name each hook by its event with dashes and its mode, such as `tool-before-policy`.
- **Answers.** A policy hook returns its event's result, or `null` (or nothing) for no change. A hook that is declared but missing from `hooks` fails every time it runs.

## Events

| Event             | Mode    | Deadline | Default scopes |
| ----------------- | ------- | -------- | -------------- |
| `prompt.compose`  | policy  | 1.5 s    | parent         |
| `input.transform` | policy  | 1 s      | all            |
| `context.inject`  | policy  | 1.5 s    | parent         |
| `context.rewrite` | policy  | 2 s      | all            |
| `tool.before`     | policy  | 2 s      | all            |
| `tool.after`      | policy  | 2 s      | all            |
| `compact.before`  | policy  | 3 s      | all            |
| `turn.end`        | observe | none     | all            |
| `run.end`         | observe | none     | parent         |
| `model.select`    | observe | none     | all            |

What each event receives besides `run`, and what a policy hook may answer:

| Event             | Payload beyond `run`                                     | Policy answer                                                                               |
| ----------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `prompt.compose`  | nothing                                                  | `{section}`, at most 8192 characters                                                        |
| `input.transform` | `{text, images: [{mimeType}]}`                           | `{text}`, or `{handled: true, reply}`                                                       |
| `context.inject`  | `{message}`, the run's prompt                            | `{messages: [{text}]}`, at most 8 messages and 16384 characters in all                      |
| `context.rewrite` | `{messages, truncated}`                                  | `{messages}`: `{keep, text?}` (referencing an input `index`) and new `{text}` user messages |
| `tool.before`     | `{tool, toolCallId, input, scope, parentToolCallId?}`    | `{decision, reason?, input?}`                                                               |
| `tool.after`      | `{tool, toolCallId, input, content, truncated, isError}` | `{content?, isError?, note?}`                                                               |
| `compact.before`  | `{messages, tokens}`                                     | `{instructions}`, at most 2000 characters                                                   |
| `turn.end`        | `{usage, toolCalls}`                                     | ignored                                                                                     |
| `run.end`         | `{status, durationMs, usage}`                            | ignored                                                                                     |
| `model.select`    | `{model, previous}`                                      | ignored                                                                                     |

The SDK types each payload and answer by event, so your editor shows these shapes as you write.

### The run field

Every payload carries `run`, the run the hook takes part in:

- `taskId` and `runId` identify the task and the run.
- `kind` says what started it: `task`, `command`, `automation` or `subagent`.
- `model` is `provider/model`, or empty when no model is selected.
- `tier` is the run's permission tier: `manual`, `auto` or `always`.
- `language` is the app's language, such as `en` or `zh-CN`.

## Event details

### `prompt.compose`

- The section joins the system prompt as your plugin's own named section, beside Atd's. It never replaces the prompt.
- Atd computes it once per session, or once per run when the hook is `volatile`. Declare it `volatile` when the section depends on settings or data that change.
- A failure adds nothing to that prompt, and Atd asks again on the next one.
- Use it so the agent knows your rules before it acts, instead of running into a block.

### `input.transform`

It runs on the user's message before it is sent. Each hook sees the text the one before it left.

- `{text}` replaces the user's text.
- `{handled: true, reply}` ends the message there: the agent never sees it, and the transcript shows your `reply` (at most 500 characters).
- A message over 65536 characters, and input that Atd itself sends, reach no hook.

```ts
'input.transform'(input, atd) {
  if (!input.text.startsWith('todo: ')) return null;
  const saved = atd.storage.kv.get('todos');
  const todos = Array.isArray(saved) ? saved : [];
  atd.storage.kv.set('todos', [...todos, input.text.slice(6)]);
  return { handled: true, reply: 'Added to your to-do list.' };
},
```

### `context.inject`

It runs before each prompt the user sends, with the prompt as `message`. Your messages reach the model as one hidden message per plugin, just before the prompt. Use it for context that depends on the prompt; context that never changes belongs in an instruction.

```ts
'context.inject'(payload, atd) {
  if (!/\bissues?\b/i.test(payload.message)) return null;
  const rows = atd.storage.db.prepare('SELECT title FROM filed LIMIT 5').all();
  const titles = rows.map((row) => String(row.title)).join('; ');
  return { messages: [{ text: `Recently filed issues: ${titles}` }] };
},
```

### `context.rewrite`

It runs before each model request and sees the latest messages, each with its `index`, `role`, `text` and, for an assistant message, the `toolCalls` it makes. It answers which of them the request keeps, in order, with new text for a user message or new user messages between them.

- It runs only in a runtime the user trusted, never in the sandbox ([Runtime code and capabilities](/docs/plugin-runtime#trust)). Because only local-folder and agent-built plugins can be trusted, plugins distributed over Git, npm or the marketplace cannot use `context.rewrite`.
- The answer must keep every system message and the last message, and keep each tool call together with its results. An answer that breaks this fails the hook and changes nothing.

### `tool.before`

It runs before each tool call, after the plugin rules. `tool` is the name the model sees (`bash`, `write`, `edit`, `read`, an MCP or plugin tool), and `input` the call's arguments. Hooks run in order and stop at the first `block`.

- **`block`** refuses the call. The model reads `Plugin "<name>" does not allow this call:` followed by your reason, and is told not to work around it. Write the reason as a full sentence.
- **`ask`** makes the user confirm the call, with your reason on the confirmation card. It blocks instead when nobody can be asked: in an unattended run such as an automation, or on a tool whose calls never reach a confirmation.
- **`allow`** only means no objection. It never approves a call the user's permissions would ask about.
- **`input`** replaces the call's arguments once the tool's own schema accepts them. Input the schema refuses fails the hook, which blocks the call.

Calls that reach a confirmation in the task's own run are those of `bash`, `read`, `write`, `edit`, `grep`, `find`, `ls`, web search and fetch, and MCP tools. In a subagent, only `bash`, web search and fetch, and MCP tools reach one, so `ask` on its file tools blocks.

### `tool.after`

It runs on each tool result before the model reads it. Each hook sees what the one before it left.

- `content` is the result's text, cut at 65536 characters; `truncated` says when it was cut. Returning `content` replaces the whole result with that text, images included.
- `isError` changes whether the model reads the result as a failure.
- `note` (at most 500 characters) shows beside the call in the transcript.

```ts
'tool.after'(result) {
  if (result.tool !== 'read' || result.truncated) return null;
  const hidden = result.content.replace(/sk-[A-Za-z0-9]{20,}/g, '[hidden]');
  if (hidden === result.content) return null;
  return { content: hidden, note: 'Hid an API key in the file.' };
},
```

### `compact.before`

It runs when the user compacts a conversation by hand, never for an automatic compaction. Its `instructions` follow the user's own in the summary request. `messages` and `tokens` describe the conversation; `tokens` may be `null`.

```ts
'compact.before'() {
  return { instructions: 'Keep every file path the user named.' };
},
```

### Observe events

The run never waits for observe hooks, and Atd ignores what they return.

- **`turn.end`** runs after each turn of the agent, with the turn's token `usage` (or `null`) and the number of tool calls it made.
- **`run.end`** runs once when a task's own run ends, however it ended, with its `status`, `durationMs` and the run's total token `usage`.
- **`model.select`** runs when a session's model is set or changed, with the new `model` and the `previous` one (or `null`).

```ts
'run.end'(end, atd) {
  const tokens = end.usage.input + end.usage.output;
  atd.log.info(`Run ${end.status} in ${end.durationMs} ms, ${tokens} tokens`);
},
```

## Deadlines and failures

- **Deadlines.** A policy hook must answer within its event's deadline, counted from the request. A runtime that still has to start spends its start-up from that time. A run warms the runtimes that have hooks or tools, but keep `onStart` short.
- **Failure defaults.** A throw, a late answer or an answer that does not fit the result's shape takes the event's failure default: `tool.before` blocks the call, and every other event changes nothing.
- **Observe hooks.** One still running after 10 seconds is cancelled.
- **The pause.** Three timeouts in a row of one plugin's hooks pause all of that plugin's hooks for the rest of the session. The user is told, and the transcript shows it. An answer, or a failure other than a timeout, resets the count.
- **What lifts the pause.** Nothing within the session: restarting the runtime does not. A new conversation starts without it, and `run.end` still runs while the hooks are paused.
- **Turning the plugin off.** A hook stops running at once when the user turns the plugin off or removes it, even in a run already going.
- **After Atd restarts.** A task's `compact.before` hooks are known only once a run of that task has run again.

## What the user sees

The transcript shows a line with your plugin's name whenever a hook acts:

| When a hook…                                       | The line reads                              |
| -------------------------------------------------- | ------------------------------------------- |
| blocks a call, or fails on `tool.before`           | blocked this call: your reason              |
| answers `ask`                                      | asked you to confirm this call: your reason |
| changes a call's input                             | changed the input: your reason              |
| changes a tool result                              | changed the result: your note               |
| adds context (`context.inject`, `context.rewrite`) | added context.                              |
| changes the user's message                         | changed your message.                       |
| handles the user's message                         | answered your message: your reply           |
| is paused                                          | is responding slowly. Its hooks are paused. |

`prompt.compose` sections and observe hooks show no line.

- **Reasons and notes.** Write them for the user, briefly, and say what they can do. They are at most 500 characters.
- **The review.** It groups each hook by what it can reach. Events that read the conversation or tool content (`input.transform`, `context.inject`, `context.rewrite`, `tool.before`, `tool.after` and `compact.before`) appear under **Sensitive access**; `prompt.compose`, `turn.end`, `run.end` and `model.select` under **Allowed once**. Each entry shows what its mode allows, and its event, mode and scopes.
- **The plugin's page.** Its **Hooks** list shows the declared hooks and the problems Atd found with them.
- **The audit.** Atd audits every effect and failure of a hook.

## Timing and testing

- **When hooks apply.** A run uses your plugin as it was when the run started, so a new or changed hook applies from the user's next message.
- **Where hooks run.** Only in Atd's own agent runs. A command that needs no tools, run as the first message of a new task, takes a lightweight session that runs no plugin hooks or tools.
- **Testing.** Push the plugin, install it and turn it on, then try the case your hook handles in a new message in Atd. `compact.before` needs a compaction you start by hand.
- **Reading back.** `atd plugin status` shows the runtime's state, and `atd plugin logs` its log, including what your hooks write with `atd.log` ([atd command reference](/docs/plugin-cli)).

## Example: protected paths

This plugin keeps the agent away from files the user protects, lets the user change the list, and asks before any force push. It uses a rule, two hooks, two settings and one command.

### Decisions

- **The force push is a rule.** A fixed pattern on `bash`'s `command` decides it, so no code runs for it.
- **The protected paths are a `tool.before` hook.** The list comes from the user's settings, which a rule cannot read. The hook guards the two tools that change files, `write` and `edit`, which both take the file as `path`. It declares no `scopes`, so it also covers subagents and code mode scripts.
- **The agent learns the list through `prompt.compose`.** That way it avoids the files instead of running into the block. The hook is `volatile`, so a changed setting reaches the next run instead of waiting for a new conversation. An instruction would not do: its text is fixed.
- **Settings decide the list and the strictness.** `paths` is a plain string with a default, and `onWrite` is a choice between asking and refusing.
- **A runtime command shows the list.** It opens no conversation, so it reports through a notification, which is declared with its purpose. It sits in the panel header so the user can check the list while working.
- **What is left out.** No view or surface, since a notification is enough; no `resident`, since hooks warm the runtime when a run starts; no `net.fetch`.

### The manifest

```json title="plugin/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "protected-paths",
  "version": "0.1.0",
  "description": "Guards files you protect and asks before a force push.",
  "extensions": {
    "best.atd": {
      "engines": { "atd": "^1.0.0" },
      "runtime": { "entry": "runtime/index.mjs" },
      "permissions": {
        "hooks": [
          { "event": "tool.before", "mode": "policy", "priority": 50 },
          { "event": "prompt.compose", "mode": "policy", "volatile": true }
        ],
        "capabilities": [
          {
            "op": "notifications.show",
            "purpose": "Lists your protected paths when you ask for them."
          }
        ]
      },
      "contributes": {
        "rules": [
          {
            "name": "force-push",
            "tool": "bash",
            "match": { "command": "\\bgit\\s+push\\b.*\\s(--force|-f)\\b" },
            "effect": "ask",
            "reason": "A force push rewrites history that others may share."
          }
        ],
        "settings": { "schema": "settings.schema.json" },
        "commands": [
          {
            "name": "show-protected",
            "title": "Show protected paths",
            "description": "Shows which paths the agent may not change.",
            "symbol": "lock.shield",
            "handler": { "kind": "runtime", "fn": "showProtected" },
            "placements": ["panelHeader"]
          }
        ]
      }
    }
  }
}
```

### The settings

```json title="plugin/settings.schema.json"
{
  "type": "object",
  "properties": {
    "paths": {
      "type": "string",
      "title": "Protected paths",
      "description": "Files or folders, comma-separated. A folder ends with /.",
      "default": ".env, secrets/"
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
  }
}
```

### The runtime

`runtime/paths.ts` turns the setting into a list and matches a file against it:

```ts title="plugin/runtime/paths.ts"
import path from 'node:path';

/** The entries of the `paths` setting, trimmed, without empty ones. */
export function parsePaths(setting: unknown): string[] {
  if (typeof setting !== 'string') return [];
  return setting
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * The entry that protects `file`: the same file name, or a folder entry
 * (ending in `/`) that holds it.
 */
export function protectedBy(
  file: string,
  entries: readonly string[],
): string | undefined {
  const target = `/${path.posix.normalize(file).replace(/^\/+/, '')}`;
  return entries.find((entry) =>
    entry.endsWith('/')
      ? target.includes(`/${entry}`)
      : target.endsWith(`/${entry}`),
  );
}
```

`runtime/index.ts` answers the two hooks and the command:

```ts title="plugin/runtime/index.ts"
import { definePlugin, type PluginAtd } from '@atd/app-kit/plugin';
import { parsePaths, protectedBy } from './paths.ts';

/** The tools that change files; both take the file as `path`. */
const WRITERS = new Set(['write', 'edit']);

const protectedPaths = (atd: PluginAtd): string[] =>
  parsePaths(atd.settings.get('paths'));

export default definePlugin({
  hooks: {
    'tool.before'(call, atd) {
      const file = call.input.path;
      if (!WRITERS.has(call.tool) || typeof file !== 'string') return null;
      const entry = protectedBy(file, protectedPaths(atd));
      if (entry === undefined) return null;
      return {
        decision: atd.settings.get('onWrite') === 'block' ? 'block' : 'ask',
        reason: `${file} is protected (${entry}).`,
      };
    },
    'prompt.compose'(_payload, atd) {
      const paths = protectedPaths(atd);
      if (paths.length === 0) return null;
      return {
        section:
          'The user protects these paths. Do not create, change or delete ' +
          'them, and say so when a task would need to: ' +
          `${paths.join(', ')}.`,
      };
    },
  },
  commands: {
    async showProtected(_input, atd) {
      const paths = protectedPaths(atd);
      await atd.notifications.show({
        title: 'Protected paths',
        body:
          paths.length > 0
            ? paths.join(', ')
            : 'None yet. Add some in the plugin’s Settings tab.',
      });
    },
  },
});
```

The runtime registers one command and two hooks, exactly what the manifest declares, so it starts without a registry mismatch.

### Try it

Run `atd plugin check`, then `atd plugin push`, and install and turn the plugin on in Atd. In a new message, ask the agent to change one of the protected files. With the default settings, the hook answers:

| Call                            | Hook answer                                                               |
| ------------------------------- | ------------------------------------------------------------------------- |
| `write` `/Users/x/project/.env` | `{decision: 'ask', reason: '/Users/x/project/.env is protected (.env).'}` |
| `edit` `secrets/key.pem`        | `{decision: 'ask', reason: 'secrets/key.pem is protected (secrets/).'}`   |
| `write` `src/app.ts`            | `null`                                                                    |
| `write` `.envrc`                | `null`, since only the exact name matches                                 |
| `prompt.compose`                | `{section: 'The user protects these paths. … .env, secrets/.'}`           |

With `paths` set to `.env` and `onWrite` to `block`, writing `.env` answers `{decision: 'block', …}`, and the transcript shows that the plugin blocked the call. **Show protected paths** in the panel header shows a notification that lists `.env`.

### Known limits

- **Shell commands.** The hook guards file tools, not shell commands: `bash` with `cat .env` or `rm secrets/key.pem` passes it. To cover them, add rules on `bash`'s `command` for the paths that matter, or check the command text in the same hook.
- **Subagents.** A subagent's `write` and `edit` never reach a confirmation, so there `ask` blocks the call instead.
- **Timing.** Changes apply from the user's next message.
- **Failure default.** If the runtime cannot answer in time, `tool.before` blocks the call. After three timeouts in a row, the plugin's hooks pause for the rest of that conversation.
