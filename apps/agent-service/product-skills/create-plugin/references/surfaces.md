# Surfaces

A surface is an HTML document the plugin ships for what Atd cannot draw from data. Reach for one only when a host view (`ui.md`) cannot show it: a tool's results drawn in their own way, a custom overlay, the home screen, or a window of its own.

## Types

| Type           | Where it shows                                      | How it opens                                | What it is for                                                                                                               |
| -------------- | --------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `toolRenderer` | In the transcript, in place of a tool call's result | When the agent calls a tool it draws        | The plugin's runtime tools that name it as `renderer`, and its own MCP tools it lists under `tools` as `<mcp server>/<tool>` |
| `overlay`      | Over the task panel                                 | A `surface` command, or `atd.surfaces.open` | A focused task on what the user is doing; it receives the context it was opened with                                         |
| `homeEmpty`    | The empty home screen                               | When the user picks it there                | A starting point for new conversations                                                                                       |
| `settings`     | The plugin's page in Settings                       | When the user opens it                      | Settings that a schema form cannot express; one per plugin                                                                   |
| `window`       | A window of its own                                 | A `surface` command, or `atd.surfaces.open` | A tool the user keeps open                                                                                                   |
| `panel`        | A floating panel that does not take focus           | A `surface` command, or `atd.surfaces.open` | Something to glance at while working elsewhere                                                                               |

- **Opening by command.** A `surface` command (`handler: {kind: 'surface', surface}`) opens only an `overlay`, `window` or `panel`. Atd places the other types itself.
- **Opening from the runtime.** `atd.surfaces.open` needs `ui.open` declared and works only while a command the user started is still running (`sdk.md`).
- **The home screen.** A host view with `"home": true` offers the same choice there, and is the better pick when a list or form is enough.

## Files and build

```json
"surfaces": [
  { "name": "issue-card", "kind": "toolRenderer", "document": "surfaces/issue-card/index.html" },
  {
    "name": "board",
    "kind": "window",
    "document": "surfaces/board/index.html",
    "title": "Board",
    "window": { "width": 720, "height": 520, "minWidth": 480, "minHeight": 360 },
    "material": "glass"
  }
]
```

- **The folder.** Each surface is a folder `surfaces/<name>/` with an `index.html` and its sources: `.ts`, `.tsx` and `.css`. Name the folder like the surface: letters, digits, `_` and `-`, starting with a letter or digit.
- **The build.** It builds every such folder and replaces `surfaces/` with the output. `document` must name that `index.html`.
- **Unused folders.** A built folder that no surface uses is reported when the plugin is built.
- **Imports.** A surface may import:
  - react and react-dom;
  - `@atd/ui` components and `@atd/ui/styles.css`;
  - lucide-react, motion, `@tanstack/react-query`, typebox and tailwindcss;
  - `@atd/app-kit/client`, and types from `@atd/app-kit/plugin`;
  - the plugin's own files, including `shared/`.

  It may not import Node built-ins or any other package.

- **Styling with Atd's components.** A stylesheet with `@import 'tailwindcss';` and `@import '@atd/ui/styles.css';` gives the page Atd's components and tokens.
- **`window`.** It sets the size of a `window` or `panel` in points (200 to 4000), and `material` sets its fill: `glass` or `opaque`.

## Embedded surfaces

`toolRenderer`, `overlay`, `homeEmpty` and `settings` are framed inside Atd in a sandbox.

- **One file, no network.** Atd inlines the built document's scripts and stylesheets into one file of at most 2 MiB. It refuses remote URLs, `<base>`, frames and meta refresh. The page can load nothing at run time, so images and fonts must be `data:` URLs.
- **The theme.** Atd sets its theme tokens as `--<token>` CSS properties on the root element (`var(--foreground)`, `var(--primary)`, …) and keeps `data-theme` and `lang` in step. An `atd:context` event fires when they change.
- **`window.atd`.** The page talks to Atd only through it. Declare its type once:

```ts
import type { PluginSurfaceAtd } from '@atd/app-kit/plugin';

declare global {
  interface Window {
    atd: PluginSurfaceAtd;
  }
}

await window.atd.ready;
```

| Member                                    | What it does                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ready`                                   | Settles once Atd has answered; identity and context are set from then.                                                                                                                                                                                                                                                                                                   |
| `pluginId`, `surface`, `type`, `revision` | Where the page runs.                                                                                                                                                                                                                                                                                                                                                     |
| `context`                                 | For a `toolRenderer`, the call it draws: `{toolCallId, tool, input, status, isError, content}`. For an `overlay`, the context it was opened with (`{subject?, text?}`). Otherwise empty.                                                                                                                                                                                 |
| `theme`, `locale`, `tokens`               | The appearance (`light` or `dark`), the app's language and the theme's colors.                                                                                                                                                                                                                                                                                           |
| `call(name, input?)`                      | Calls the runtime's `api` function `name`, with at most 4 MiB each way.                                                                                                                                                                                                                                                                                                  |
| `invoke(op, input)`                       | Calls a capability op as the plugin. The op must be declared in `permissions.capabilities`.                                                                                                                                                                                                                                                                              |
| `subscribe(channel, callback)`            | Follows `atd.events.publish(channel, …)` of the runtime. It gets the last value, then each newer one, on up to 16 channels.                                                                                                                                                                                                                                              |
| `send(data)`                              | Delivers `data` to the runtime's `onEvent` as `{kind: 'surface', surface, data}`.                                                                                                                                                                                                                                                                                        |
| `message(text)`                           | Sends `text` (at most 10,000 characters) to the agent as the user's message. It goes to the transcript's task from a tool renderer, to the panel's task or a new one from an overlay, and to a new task from the home screen. It works only on the user's click or key press, needs `agent.message` declared, and is unavailable on a `settings` surface (`canMessage`). |
| `openLink(url)`                           | Opens an `http(s)` link in the browser; the page's own links open the same way.                                                                                                                                                                                                                                                                                          |
| `close()`                                 | Closes an overlay.                                                                                                                                                                                                                                                                                                                                                       |

A refused call rejects with an error whose `code` says why, such as `capability_denied`.

A tool renderer that draws the result of a runtime tool:

```ts
const call = window.atd.context;
const text =
  call && 'content' in call ? call.content.find((part) => part.type === 'text') : undefined;
const issues = text?.type === 'text' ? (JSON.parse(text.text) as Issue[]) : [];
// … render the issues; a button can ask the agent about one:
button.addEventListener('click', () => void window.atd.message(`Summarize ${issue.id}.`));
```

## Windows and panels

A `window` or `panel` surface is loaded in a native window from the plugin's built files, like an app's page.

- **No open context.** It receives none, so it asks its runtime through `api` instead.
- **What it imports.** It uses `@atd/app-kit/client`:
  - `api.call(name, input?)` calls the runtime's `api` functions;
  - `events.subscribe(channel, listener)` follows `atd.events.publish`;
  - `native` offers `clipboard.write(text)`, `openLink(url)`, `files.pick(options)` and `files.save(name, data)`. These are capability ops too, so declare the ones the page uses.

  Each call carries at most 4 MiB.

```tsx
import { api } from '@atd/app-kit/client';
import { Button } from '@atd/ui/components/button';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Issue } from '../../shared/issue.ts';
import './styles.css';

function Board() {
  const [issues, setIssues] = useState<Issue[]>([]);
  const load = () => void api.call('board').then((value) => setIssues(value as Issue[]));
  useEffect(load, []);
  return (
    <main className="flex flex-col gap-2 p-4">
      {issues.map((issue) => (
        <p key={issue.id} className="text-sm">
          {issue.id} {issue.title}
        </p>
      ))}
      <Button onClick={load}>Refresh</Button>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('No #root.');
createRoot(root).render(
  <StrictMode>
    <Board />
  </StrictMode>,
);
```

The runtime answers with an `api` function:

```ts
api: {
  board: (_input: unknown, atd) => searchIssues(atd, 'state:open'),
},
```

## Permissions and verification

- **Permissions.** A surface acts as its plugin: its capability calls are checked against the plugin's declarations and the user's consents, exactly like the runtime's. Atd, not the surface, picks the task a message goes to.
- **Verification.** You cannot see a surface yourself. After building, say which surface to open and what it should show, and ask the user to check it.
