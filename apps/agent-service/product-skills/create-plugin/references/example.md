# A finished plugin: protected paths

The user asked: "Keep the agent away from my `.env` and my `secrets/` folder, let me change the list, and make it ask before any force push."

This source builds as it stands: it type-checks without errors, and the manifest gives no diagnostics.

## Decisions

- **The force push is a rule.** The policy is fixed and a pattern on `bash`'s `command` decides it, so no code runs for it (layer 1).
- **The protected paths are a `tool.before` hook.** The list comes from the user's settings, which a rule cannot read (layer 4).
  - The hook guards the two tools that change files, `write` and `edit`. Both take the file as `path`.
  - The hook declares no `scopes`, so it keeps its event's default and also covers subagents and codemode scripts.
- **The agent learns the list through a `prompt.compose` hook.** That way it avoids the files instead of running into the block.
  - The hook is `volatile`, so a changed setting reaches the next run instead of waiting for a new conversation.
  - An instruction would not do here: its text is fixed.
- **Settings decide the list and the strictness.** `paths` is a plain string with a default, and `onWrite` is a choice between asking and refusing.
- **A runtime command shows the list.** It opens no conversation, so it reports through a notification, which is declared with its purpose. It sits in the panel header because the user wants to check the list while working.
- **What was left out.**
  - No surface and no view, since a notification is enough.
  - No `resident`, since hooks warm the runtime when a run starts.
  - No `net.fetch`.

## Source

```
plugin/
  plugin.json
  settings.schema.json
  runtime/index.ts
  runtime/paths.ts
```

`plugin.json`:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "protected-paths",
  "version": "0.1.0",
  "description": "Keeps the agent away from files you protect, and asks before it force-pushes.",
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
            "purpose": "Lists your protected paths when you run Show protected paths."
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

`settings.schema.json`:

```json
{
  "type": "object",
  "properties": {
    "paths": {
      "type": "string",
      "title": "Protected paths",
      "description": "Files or folders, separated by commas. A folder ends with /.",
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

`runtime/paths.ts`:

```ts
import path from 'node:path';

/** The entries of the `paths` setting, trimmed, without empty ones. */
export function parsePaths(setting: unknown): string[] {
  if (typeof setting !== 'string') return [];
  return setting
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** The entry that protects `file`: the same file, or a folder entry (ending in `/`) holding it. */
export function protectedBy(file: string, entries: readonly string[]): string | undefined {
  const target = `/${path.posix.normalize(file).replace(/^\/+/, '')}`;
  return entries.find((entry) =>
    entry.endsWith('/') ? target.includes(`/${entry}`) : target.endsWith(`/${entry}`),
  );
}
```

`runtime/index.ts`:

```ts
import { definePlugin, type PluginAtd } from '@atd/app-kit/plugin';
import { parsePaths, protectedBy } from './paths.ts';

/** The tools that change files, by the names the model sees; both take the file as `path`. */
const WRITERS = new Set(['write', 'edit']);

const protectedPaths = (atd: PluginAtd): string[] => parsePaths(atd.settings.get('paths'));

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
        section: `The user protects these paths. Do not create, change or delete them, and say so when a task would need to: ${paths.join(', ')}.`,
      };
    },
  },
  commands: {
    async showProtected(_input, atd) {
      const paths = protectedPaths(atd);
      await atd.notifications.show({
        title: 'Protected paths',
        body:
          paths.length > 0 ? paths.join(', ') : 'None yet. Add some in the plugin’s Settings tab.',
      });
    },
  },
});
```

## What the build and the runtime answered

**The build.** Atd's agent built and published it with a clean type check and no diagnostics. The bundle held:

- `plugin.json`;
- `settings.schema.json`;
- the built `runtime/index.mjs`;
- the `source/` snapshot.

The parts it found:

- the hooks `tool-before-policy` and `prompt-compose-policy`;
- the rule `force-push`;
- the command `show-protected`.

**The approval.** Atd's agent asked for it with the title "Build and publish the plugin protected-paths", and its detail read:

```
plugin: First version.
Plugin: protected-paths 0.1.0
Review: first build; approving it reviews the plugin and turns it on.
Hooks:
- tool-before-policy: tool.before (policy)
- prompt-compose-policy: prompt.compose (policy)
Rules:
- force-push: ask bash when command ~ \bgit\s+push\b.*\s(--force|-f)\b
Capabilities:
- notifications.show: Lists your protected paths when you run Show protected paths.
Runs code:
- runtime runtime/index.mjs
- command:show-protected
- hook:prompt.compose/policy
- hook:tool.before/policy
Also: 1 command.
```

**The runtime.** It registered `commands: [showProtected]` and `hooks: [tool.before, prompt.compose]`, exactly what the manifest declares. With the default settings:

| Call                            | Hook answer                                                               |
| ------------------------------- | ------------------------------------------------------------------------- |
| `write` `/Users/x/project/.env` | `{decision: 'ask', reason: '/Users/x/project/.env is protected (.env).'}` |
| `edit` `secrets/key.pem`        | `{decision: 'ask', reason: 'secrets/key.pem is protected (secrets/).'}`   |
| `write` `src/app.ts`            | `null`                                                                    |
| `write` `.envrc`                | `null`, since only the exact name matches                                 |
| `prompt.compose`                | `{section: 'The user protects these paths. … .env, secrets/.'}`           |

After the user set `paths` to `.env` and `onWrite` to `block`, writing `.env` answered `{decision: 'block', …}`. Running `show-protected` called `notifications.show` with `{title: 'Protected paths', body: '.env'}`.

## Known limits to tell the user

- **Shell commands.** The hook guards file tools, not shell commands: `bash` with `cat .env` or `rm secrets/key.pem` passes it. To cover them, add rules on `bash`'s `command` for the paths that matter, or check the command text in the same hook.
- **Timing.** Changes apply from the user's next message. The run that built the plugin is not covered.
- **Failure default.** If the runtime cannot answer in time, `tool.before` blocks the call. After three timeouts in a row, the plugin's hooks pause for the rest of that conversation.
