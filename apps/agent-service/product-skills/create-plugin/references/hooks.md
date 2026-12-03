# Agent hooks

A hook lets the plugin's runtime take part in the agent's work: decide on a tool call, change a result, add to the system prompt, or watch a run end. Hooks are the most sensitive part of a plugin.

- They run on every matching step of every run while the plugin is on.
- A slow hook slows the agent down.
- The review lists each one.

Prefer a rule when a fixed pattern decides (`manifest.md` › Rules), and an instruction when fixed text is enough.

## Declaring a hook

A hook is declared in `best.atd.permissions.hooks` and answered by the runtime under the same event name:

```json
"permissions": {
  "hooks": [
    { "event": "tool.before", "mode": "policy", "priority": 50 },
    { "event": "prompt.compose", "mode": "policy", "volatile": true }
  ]
}
```

```ts
export default definePlugin({
  hooks: {
    'tool.before'(call, atd) {
      if (call.tool !== 'write') return null;
      // …
      return { decision: 'ask', reason: `${String(call.input.path)} is protected.` };
    },
  },
});
```

- **`event` and `mode`.** Each event has exactly one mode, given in the table below. A declaration in the other mode never runs, and the plugin's page says so.
- **`priority`.** From -100 to 100, default 0. Higher runs first, and ties run in plugin id order.
- **`scopes`.** Some of `parent`, `subagent` and `codemode`; each event has its own default. `codemode` covers the tool calls a codemode script makes.
- **`volatile`.** For `prompt.compose` only: compute the section on every run instead of once per session. Use it when the section depends on settings or data that change.
- **The answer.** A policy hook answers its event's result, or `null` for no change. An observe hook's answer is ignored.
- **The review.** It lists each hook as `<event-with-dashes>-<mode>`, for example `tool-before-policy`.

## Events

Every payload carries `run`: `{taskId, runId, kind, model, tier, language}`, where `kind` is `task`, `command`, `automation` or `subagent`.

| Event             | Mode    | Deadline | Default scopes | Payload beyond `run`                                     | Policy answer                                                                                    |
| ----------------- | ------- | -------- | -------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `prompt.compose`  | policy  | 1.5 s    | parent         | none                                                     | `{section}`, at most 8192 characters                                                             |
| `input.transform` | policy  | 1 s      | all            | `{text, images: [{mimeType}]}`                           | `{text}` to replace the user's text, or `{handled: true, reply}` to answer it without the agent  |
| `context.inject`  | policy  | 1.5 s    | parent         | `{message}`, the run's prompt                            | `{messages: [{text}]}`, at most 8 and 16384 characters in all                                    |
| `context.rewrite` | policy  | 2 s      | all            | `{messages, truncated}`                                  | the messages to keep by `index`, optionally with new text, plus new ones (trusted runtimes only) |
| `tool.before`     | policy  | 2 s      | all            | `{tool, toolCallId, input, scope, parentToolCallId?}`    | `{decision: 'block' \| 'ask' \| 'allow', reason?, input?}`                                       |
| `tool.after`      | policy  | 2 s      | all            | `{tool, toolCallId, input, content, truncated, isError}` | `{content?, isError?, note?}`                                                                    |
| `compact.before`  | policy  | 3 s      | all            | `{messages, tokens}`                                     | `{instructions}`, at most 2000 characters                                                        |
| `turn.end`        | observe | none     | all            | `{usage, toolCalls}`                                     | ignored                                                                                          |
| `run.end`         | observe | none     | parent         | `{status, durationMs, usage}`                            | ignored                                                                                          |
| `model.select`    | observe | none     | all            | `{model, previous}`                                      | ignored                                                                                          |

### Details by event

- **`prompt.compose`.**
  - The section joins the system prompt as the plugin's own named section, beside Atd's; it never replaces the prompt.
  - It is computed once per session, or once per run when `volatile`.
  - A failure adds nothing to that prompt, and the hook is asked again on the next.
- **`input.transform`.** Each hook sees the text the one before it left. `handled` ends the input there and shows the reply.
- **`context.inject`.** The messages reach the model as one hidden message per plugin, just before the prompt. Use this for context that depends on the prompt; fixed context is an instruction.
- **`context.rewrite`.**
  - It runs only in a runtime the user trusted, and never in the sandbox. Do not build on it unless the user has trusted the plugin.
  - The answer must keep the last message and the result of every tool call it keeps.
- **`tool.before`.**
  - `tool` is the name the model sees (`bash`, `write`, `edit`, `read`, an MCP or plugin tool), and `input` is the call's arguments.
  - Hooks run in order and stop at the first `block`.
  - `ask` makes the user confirm the call, with the reason on the card. In an unattended run, such as an automation, or on a call that cannot reach a confirm, `ask` blocks.
  - `allow` only means no objection: it never approves a call that the user's permissions would ask about.
  - `input` replaces the call's input once the tool's own schema accepts it. An input the schema refuses fails the hook.
- **`tool.after`.** Each hook sees what the one before it left.
  - `content` replaces the result's whole text. The payload's `content` is cut at 65536 characters and `truncated` says so.
  - `note` (at most 500 characters) shows beside the call.
- **`compact.before`.** It runs only for a compaction the user starts, never for an automatic one.

## Deadlines and failures

- **Deadlines.** A policy hook must answer within its event's deadline, counted from the request. A runtime that still has to start spends its start-up from that time too; a run warms the runtimes that have hooks or tools, but keep `onStart` short.
- **Failure defaults.** A throw, a late answer or an answer that does not fit the result's schema takes the event's failure default: `tool.before` blocks the call, and every other event changes nothing.
- **The pause.** Three timeouts in a row of one plugin's hooks pause all of that plugin's hooks for the rest of the session.
  - The user is told, and the transcript shows it.
  - `run.end` still runs while the hooks are paused.
  - Restarting the runtime does not lift the pause. It lasts as long as the agent session it happened in, and a new conversation starts without it.
- **Observe hooks.** The run never waits for them, and one still running after 10 seconds is cancelled.
- **After a service restart.** A task's `compact.before` hooks are known only once a run of that task has run again.

## What the user sees

- **Effect lines.** The transcript shows an effect line, with the plugin's name and its reason or note, whenever a hook:
  - blocked or asked about a call;
  - changed a call's input or result;
  - added context;
  - changed or answered the user's message;
  - was paused.

  `prompt.compose` sections and observe hooks show none.

- **The plugin's page.** It lists the hooks and the problems Atd found with them.
- **The audit.** Every effect and failure is audited.
- **Wording.** Write reasons and notes for the user, briefly, and say what they can do.

## Timing and testing

- **When hooks start applying.** A run uses the plugin as it was when the run started, so a newly built hook applies from the user's next message.
- **Testing.** A hook runs only in Atd's own runs, and only from the run after the build, so you cannot exercise it while you build it. Say so when you hand over. Ask the user to try the case it handles in Atd, then read the plugin's diagnostics for the runtime's state and log: `plugin` `diagnostics` inside Atd, `atd plugin status` and `atd plugin logs` outside it.
