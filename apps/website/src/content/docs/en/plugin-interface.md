---
title: Commands, views and surfaces
description: Choose where your plugin's commands appear in Atd, and draw its UI with host views, menu bar items, themes and sandboxed HTML surfaces.
section: plugins
order: 6
updated: 2026-12-05
---

Use this page to decide where your plugin shows up in Atd and how it draws there: which places offer its commands, how its entries sit next to Atd's own, and which parts of its UI come from data, from colors or from its own HTML.

You declare everything here in `plugin.json`, under `contributes` of the `best.atd` extension ([The plugin.json manifest](/docs/plugin-manifest)). The functions that answer views and surfaces live in the runtime ([Runtime code and capabilities](/docs/plugin-runtime)).

## Choose how your plugin draws

Atd draws most of a plugin's UI itself, so it looks and behaves like the rest of Atd. Pick the lowest option that does the job:

- **Placements.** A command you declare already appears in Atd's command lists. Its `placements` add it to the panel header, a menu or a toolbar, with no UI code.
- **Host views, status items and themes.** Your runtime returns data, such as a list, a form or a menu bar text, or your plugin ships a few colors, and Atd draws them with its own components.
- **Surfaces.** Your own HTML page, sandboxed, for what Atd cannot draw from data: a tool's results drawn your way, a custom overlay, a window of its own.

Try a host view before a surface. A view needs no HTML, looks like the rest of Atd, and can also open inside the composer's menus. Reach for a surface only when a list, grid, detail or form cannot show what you need. [Plugins overview](/docs/plugins) explains all four layers.

The examples on this page build one plugin, `snippets`, which saves text you select and lists it in Atd.

## Where commands appear

Every enabled command is listed in Settings › Commands, in the launch row on the home screen and in the mini panel. A command's `placements` (at most 16) offer it in more places. Each place hands the command what it acts on:

| Place              | Where it shows                                            | What it hands the command                 |
| ------------------ | --------------------------------------------------------- | ----------------------------------------- |
| `slash`            | The composer's quick commands, the list that opens on `/` | Nothing                                   |
| `selectionToolbar` | The toolbar over text selected in other apps              | The selected text                         |
| `screenshotText`   | Text recognized in a screenshot                           | The picked paragraphs, or all of them     |
| `turnActions`      | A finished turn's actions                                 | The turn's answer                         |
| `turnSelection`    | The toolbar over text selected in an answer               | The selected text                         |
| `userMessage`      | The actions on the user's own message                     | The message                               |
| `panelHeader`      | The task panel's header                                   | Nothing                                   |
| `itemMenu:session` | A conversation's menu                                     | The conversation, as `subject`            |
| `composerAttach`   | The composer's attach menu                                | Nothing                                   |
| `mention`          | The composer's `@` menu, for a command that opens a view  | What the user types after `@`, as `query` |
| `statusItems`      | The menu bar, as the plugin's default status item         | Nothing                                   |

![Line schematic of the macOS menu bar and two task panels, a new task and a conversation, labelled with the slot ids where plugin entries appear: statusItems in the menu bar; panelHeader on the panel header, homeEmpty on the empty home screen, and composerAttach, slash and mention on the composer; itemMenu:session on the conversation's menu, userMessage beside your message, turnSelection on the selection toolbar and turnActions at the end of the agent's turn.](/media/docs/plugin-interface/slots.en.webp 'Where plugin commands and entries appear, by slot id')

- **What the command receives.** A `runtime` command gets the handed text as `selection` and the conversation as `subject`. A view gets them in its `load` event, along with `query`.
- **Selected text.** `selectionToolbar` and `screenshotText` make the command read the selection as its input. A `prompt` command placed there must use `$ARGUMENTS` or `$@` in its prompt, or Atd skips that place.
- **Views in `mention`.** Only a command whose handler opens a view can sit in `mention`. Atd lists up to 20 of that view's items in the `@` menu.
- **Icons.** The menu bar and the selection toolbar draw the command's `symbol`, an SF Symbol name. The places Atd draws in its own pages use the SVG `icon` when there is one.
- **Unknown places.** A place this Atd does not have is reported in the plugin's diagnostics and ignored.

Choose a place for what the command acts on: text the user selects, an answer, a conversation, or nothing at all. The panel header is crowded and moves plugin entries into a menu as the panel narrows, so put a command there only when the user needs it at every moment. A command may sit in several places when each one fits:

```json title="A command in contributes.commands"
{
  "name": "save-snippet",
  "title": "Save snippet",
  "symbol": "text.badge.plus",
  "handler": { "kind": "runtime", "fn": "saveSnippet" },
  "placements": ["selectionToolbar", "turnSelection", "turnActions"]
}
```

### Ask Atd for its slots

The places above are Atd 0.13.0's. The running Atd answers its live slot catalog, with each slot's built-in entries, and that answer is the source of truth. Ask it with `atd plugin slots`, which needs Atd running ([atd command reference](/docs/plugin-cli)):

```sh
atd plugin slots
atd plugin slots --slot turnActions
```

For one slot, it prints:

```json
{
  "slot": "turnActions",
  "accepts": ["command"],
  "builtins": [
    {
      "id": "builtin.copyMarkdown",
      "hideable": true
    },
    {
      "id": "builtin.saveMarkdown",
      "hideable": true
    },
    {
      "id": "builtin.share",
      "hideable": true
    },
    {
      "id": "builtin.remember",
      "hideable": true
    }
  ],
  "pluginIndex": 4,
  "replaceable": false,
  "source": "contributions",
  "layoutPage": true
}
```

- **`accepts`.** What the slot takes: `command`, `viewCommand` (only commands that open a view), `statusItem`, `renderer` (a host view or surface that draws the slot) or `theme`.
- **`builtins`.** Atd's own entries, named `builtin.<name>`, and whether each is `hideable`.
- **`pluginIndex`.** How many built-ins come before plugin entries in the default order.
- **`replaceable`.** Whether a plugin can replace the slot's content: `false`, `ownTools` (only for its own tools' results), `userChoice` (once the user picks it) or `single` (the one the user chose).
- **`layoutPage`.** Whether Settings › General › Interface layout lists the slot.

Without `--slot`, the answer lists every slot and adds `commandPlacements`, every value `placements` accepts. A few slots are filled in other ways than placements:

| Slot                     | What fills it                                                               |
| ------------------------ | --------------------------------------------------------------------------- |
| `launchRow`, `miniPanel` | Every enabled command; naming them in `placements` changes nothing          |
| `homeEmpty`              | A view with `"home": true` or a `homeEmpty` surface, once the user picks it |
| `theme`                  | The one theme the user picks                                                |
| `toolResult:<tool>`      | A `toolRenderer` surface, only for its own plugin's tools                   |

## Built-in entries and layout

Each slot shows Atd's own entries next to plugin entries. A built-in is named `builtin.<name>`, and a plugin entry `<plugin>:<item>`: your plugin's `name` and the command's, such as `snippets:save-snippet`. Fixed built-ins always show where they are. Hideable ones can be hidden and moved.

| Slot               | Fixed built-ins                             | Hideable built-ins                                          | Plugin entries start after |
| ------------------ | ------------------------------------------- | ----------------------------------------------------------- | -------------------------- |
| `slash`            | `new`, `settings`                           | `model`, `effort`, `context`, `compact`, `history`, `queue` | `new`                      |
| `turnActions`      | none                                        | `copyMarkdown`, `saveMarkdown`, `share`, `remember`         | `remember`                 |
| `panelHeader`      | `settings`                                  | `find`, `apps`, `history`                                   | Nothing: they come first   |
| `itemMenu:session` | `delete`                                    | `pin`, `rename`, `copyId`                                   | `copyId`                   |
| `composerAttach`   | `screenshot`, `upload`, `folder`, `mention` | none                                                        | `mention`                  |
| `turnSelection`    | `quote`, `copy`                             | none                                                        | `copy`                     |
| `userMessage`      | `copy`, `edit`                              | none                                                        | `edit`                     |
| `mention`          | none                                        | none                                                        | Nothing: they come first   |

### Propose a default layout

`contributes.layout` proposes how your entries sit among Atd's. A layout key names one entry in one slot, `<slot>:<entry>`, such as `turnActions:builtin.share`.

```json title="contributes.layout"
{
  "order": { "turnActions": ["snippets:save-snippet"] }
}
```

- **`order`.** Maps a slot to the entries your plugin puts first, in order, at most 256 per slot. Entries it leaves out keep their default order, and fixed built-ins stay where they are.
- **`hide`.** A list of layout keys of hideable built-ins, at most 256, such as `["turnActions:builtin.share"]`. Hide a built-in only when your plugin replaces what it does, and say so in its description.
- **What Atd ignores.** A slot it does not have, a fixed built-in, and a hidden key that is not a built-in of its slot. The plugin's diagnostics name each one.
- **Other plugins.** When two enabled plugins order the same slot, or decide about the same entry, only one of them applies.
- **The user decides.** Their choices in Settings › General › Interface layout win over every plugin's layout, and Restore plugin defaults brings the plugins' layouts back. That page lists Quick commands, Turn actions, Task panel header and Session menu.

## Host views

A host view is a list, grid, detail, form or status screen that Atd draws from data your runtime returns. Use one for anything the user browses, picks from or fills in.

- **Where it shows.** Over the task panel. A view command picked from the composer's quick commands opens inside that list, and a view placed in `mention` lists its items in the `@` menu.
- **How it opens.** From a `view` command, from a `push` action of another view, from `atd.views.open` while a command the user started is running, or on the empty home screen when the view sets `"home": true` and the user picks it in Settings › General › Interface layout.

### Declare a view

Declare the view in `contributes.views` and a command that opens it. This is the whole manifest of the `snippets` plugin:

```json title="plugin/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "snippets",
  "version": "0.1.0",
  "description": "Saves text you select and lists it in Atd.",
  "extensions": {
    "best.atd": {
      "engines": { "atd": "^1.0.0" },
      "runtime": { "entry": "runtime/index.mjs" },
      "permissions": {
        "capabilities": [
          {
            "op": "notifications.show",
            "purpose": "Confirms that a snippet was saved."
          }
        ]
      },
      "contributes": {
        "views": [{ "name": "snippets", "title": "Snippets", "home": true }],
        "commands": [
          {
            "name": "save-snippet",
            "title": "Save snippet",
            "symbol": "text.badge.plus",
            "handler": { "kind": "runtime", "fn": "saveSnippet" },
            "placements": ["selectionToolbar", "turnSelection", "turnActions"]
          },
          {
            "name": "show-snippets",
            "title": "Snippets",
            "symbol": "list.bullet",
            "handler": { "kind": "view", "view": "snippets" },
            "placements": ["panelHeader", "mention"]
          }
        ]
      }
    }
  }
}
```

### Answer its events

The runtime answers the view in `views`, under the view's name. Here the runtime saves snippets in its key-value store and draws them as a list:

```ts title="plugin/runtime/index.ts"
import {
  definePlugin,
  type HostViewItem,
  type HostViewOutput,
  type PluginAtd,
} from '@atd/app-kit/plugin';

interface Snippet {
  id: string;
  text: string;
}

function readSnippets(atd: PluginAtd): Snippet[] {
  const stored = atd.storage.kv.get('snippets');
  return Array.isArray(stored) ? (stored as Snippet[]) : [];
}

function snippetItem(snippet: Snippet): HostViewItem {
  return {
    id: snippet.id,
    title: snippet.text.slice(0, 120),
    actions: [
      { kind: 'copy', title: 'Copy', text: snippet.text },
      { kind: 'event', id: 'delete', title: 'Delete', destructive: true },
    ],
  };
}

function snippetList(snippets: Snippet[]): HostViewOutput {
  if (snippets.length === 0) {
    return {
      kind: 'tree',
      tree: { node: { type: 'empty', title: 'No snippets yet' } },
    };
  }
  return {
    kind: 'tree',
    tree: {
      title: 'Snippets',
      node: {
        type: 'list',
        sections: [{ id: 'all', items: snippets.map(snippetItem) }],
      },
    },
  };
}

export default definePlugin({
  commands: {
    async saveSnippet(input, atd) {
      const text = input.selection.trim().slice(0, 2000);
      if (!text) return;
      const snippet = { id: Date.now().toString(36), text };
      const snippets = [snippet, ...readSnippets(atd)].slice(0, 100);
      atd.storage.kv.set('snippets', snippets);
      atd.views.refresh('snippets');
      await atd.notifications.show({ title: 'Snippet saved' });
    },
  },
  views: {
    snippets(request, atd) {
      const { event } = request;
      if (event.type === 'action' && event.action === 'delete' && event.item) {
        const id = event.item;
        const rest = readSnippets(atd).filter((snippet) => snippet.id !== id);
        atd.storage.kv.set('snippets', rest);
        return {
          kind: 'patch',
          ops: [{ op: 'removeItems', ids: [id] }],
          toast: { title: 'Snippet deleted' },
        };
      }
      return snippetList(readSnippets(atd));
    },
  },
});
```

The handler receives `{instance, event}` for every event of one open copy of the view. `instance` stays the same while that copy is open, so you can keep state per copy.

| `event.type` | When                                                                | Fields                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `load`       | The view opened                                                     | `context`, which may hold `subject` (from a conversation's menu), `text` (selected text or an answer), `query` (from `@`) and `argument` (from a `push` action) |
| `refresh`    | The user chose Try again, or the runtime called `atd.views.refresh` | None                                                                                                                                                            |
| `search`     | The search text changed and the list sets `filtering: 'plugin'`     | `query`                                                                                                                                                         |
| `action`     | An `event` action ran                                               | `action` (the action's `id`), and `item` and `section` when it ran on an item                                                                                   |
| `submit`     | The user submitted the form                                         | `values`                                                                                                                                                        |

### What a handler answers

- **`{kind: 'tree', tree}`.** Draws the whole view. A tree is `{title?, node, actions?}`, where `actions` act on the whole view.
- **`{kind: 'patch', ops}`.** Changes the list or grid on screen, with at most 100 operations: `upsertItems` (into a section, before the item `before` or at its end), `removeItems` (by id), `upsertSection`, `removeSection` and `setLoading`.
- **`{kind: 'none'}`.** Changes nothing.

Any answer may add `toast: {title, failure?}`, a short confirmation or failure Atd shows, and `close: true`, which closes the view once the answer is applied, after a submit for example.

### Nodes

| `type`    | What it shows                                      | Fields                                                               |
| --------- | -------------------------------------------------- | -------------------------------------------------------------------- |
| `list`    | Sections of items                                  | `sections` (up to 64), `searchPlaceholder`, `filtering`, `loading`   |
| `grid`    | Sections of items in a grid                        | Those of `list`, and `columns` from 2 to 6                           |
| `detail`  | Markdown: CommonMark with tables, without raw HTML | `markdown`, `metadata` (up to 32 rows of `{label, text}`), `actions` |
| `form`    | Fields from a JSON Schema object                   | `schema`, `values`, `submitLabel`                                    |
| `empty`   | That there is nothing to show yet                  | `title`, `description`, `icon`, `actions`                            |
| `error`   | That something failed                              | `title`, `reason`, `retry`                                           |
| `loading` | Progress                                           | `label`                                                              |

- **Items.** `{id, title, subtitle?, icon?, accessories?, keywords?, actions?}`. `accessories` are up to 4 short trailing texts, `{text, tooltip?}`, such as a count or a date. `keywords` are up to 16 extra words to match.
- **Filtering.** Atd filters a list or grid by title, subtitle and keywords as the user types. With `filtering: 'plugin'`, it sends you `search` events instead, and you answer with a new tree or a patch.
- **More results.** `loading: true` on a list or grid shows progress over the current items while more come. A `setLoading` patch turns it off.
- **Forms.** Atd draws the schema's top-level properties the way it draws your plugin's settings: booleans, strings, numbers, choices and write-only secrets. It leaves out properties it cannot edit, checks the fields before it sends `submit`, and sends the filled ones as `values`. Check them again in your handler.
- **Errors.** An `error` node with `retry: true` offers Try again, which sends `refresh`.
- **Icons.** `icon` on items, nodes and actions is not a file path. It is `{strokeWidth, elements}`: paths, circles, ellipses, rectangles, lines, polylines and polygons on a 24-unit grid, drawn in the current color like a Lucide glyph.

### Actions

An item, a `detail` or `empty` node, and the whole view take up to 32 actions each. The first action of an item is its primary one, which Return or a click runs. Every action has a `title`, and may have an `icon` and `destructive: true`.

| `kind`  | What it does                                                        | Fields                  |
| ------- | ------------------------------------------------------------------- | ----------------------- |
| `event` | Sends your handler an `action` event                                | `id`                    |
| `copy`  | Copies text                                                         | `text`                  |
| `url`   | Opens an `http` or `https` link in the browser                      | `url`                   |
| `push`  | Opens another view of your plugin, whose `load` gets the `argument` | `view`, `argument`      |
| `menu`  | Opens a submenu                                                     | `actions`, from 1 to 32 |

`destructive: true` draws an action in red, but Atd asks nothing before it runs.

### Limits

- **Size.** At most 500 nodes, 8 levels and 8 KiB of UTF-8 text in any one field. The view's node, its sections, items, accessories, actions and metadata rows all count as nodes.
- **Refused answers.** An answer over a limit or outside the schema shows the view's error with Try again.
- **Time.** A handler that takes more than 30 seconds gives up, and closing the view aborts it through `atd.signal`.

## Status items

A plugin keeps at most one menu bar item: a short text, an SF Symbol or both, and one of its commands, which a click runs.

- **Its default.** Your first entry in `contributes.statusItems`, or else the first command you place in `statusItems`, shown with its title and `symbol`.
- **Updating it.** The runtime calls `atd.status.set({text?, symbol?, command?})`, which needs `status.set` declared in `permissions.capabilities`. Each call replaces what you set before, and each field you set shows over the default's. A call with neither `text` nor `symbol` brings the default back.
- **Fields.** `text` is at most 64 characters. `symbol` is an SF Symbol name, which macOS must know, or Atd does not show it. `command` names one of your plugin's commands.
- **Keeping it current.** Atd forgets what you set when it quits and when the plugin is turned off. Set it again after a command or from a schedule trigger. A plugin whose item must respond at once can ask for `"resident": true`, which applies once the user turns on Keep running in the background on the plugin's page.

```json title="contributes.statusItems"
[
  {
    "name": "count",
    "title": "Snippets",
    "symbol": "text.quote",
    "command": "show-snippets"
  }
]
```

```ts title="In saveSnippet, after saving"
await atd.status.set({ text: `${snippets.length}`, symbol: 'text.quote' });
```

## Themes

A theme recolors Atd: the task panel, Settings and floating surfaces. It changes colors only, never glass, blur, opacity, radius or type.

```json title="contributes.themes"
[
  {
    "name": "midnight",
    "title": "Midnight",
    "file": "best.atd/themes/midnight.json"
  }
]
```

```json title="plugin/best.atd/themes/midnight.json"
{
  "dark": {
    "background": "#0b1020",
    "foreground": "#e6e9f2",
    "primary": "#7aa2ff",
    "primary-foreground": "#0b1020",
    "muted-foreground": "#a3abc2"
  },
  "light": { "primary": "#2f5bd3", "primary-foreground": "#ffffff" },
  "panelBackground": { "tone": { "dark": 24 }, "tint": "blue" }
}
```

- **Tokens.** `light` and `dark` each set any of `background`, `foreground`, `card`, `popover`, `primary`, `primary-foreground`, `secondary`, `muted`, `muted-foreground`, `accent`, `destructive`, `border`, `input`, `ring` and `chart-1` to `chart-5`. A token you leave out keeps Atd's value.
- **Colors.** Write `#rrggbb`. Only `border`, `input` and `ring` may be `#rrggbbaa`.
- **`panelBackground`.** Suggests the panel's tone, `dark` from 0 to 64 and `light` from 224 to 255, and its tint: `neutral`, `graphite`, `blue`, `purple`, `green`, `sand`, `rose` or `accent`. The user's own panel background choices win.
- **Contrast.** Atd applies a theme only when body and secondary text keep a contrast of at least 4.5:1 over every surface they sit on, in light and in dark. Set foregrounds together with the backgrounds they sit on, and design both appearances.
- **Choosing it.** The user picks the theme in Settings › General › Color theme, which also shows whether it can be used. A plugin never switches the theme itself. While a chosen theme cannot apply, Atd shows its default colors.

## Surfaces

A surface is an HTML page your plugin ships for what Atd cannot draw from data. Atd shows it in a sandbox and keeps it in the plugin's permissions.

### Surface types

| Type           | Where it shows                                      | How it opens                                | Use it for                                            |
| -------------- | --------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------- |
| `toolRenderer` | In a conversation, in place of a tool call's result | When the agent calls a tool it draws        | Your tools' results, drawn your way                   |
| `overlay`      | Over the task panel                                 | A `surface` command, or `atd.surfaces.open` | A focused task on what the user is doing              |
| `homeEmpty`    | The empty home screen                               | When the user picks it there                | A starting point for new conversations                |
| `settings`     | The plugin's page in Settings                       | When the user opens that page               | Settings a schema form cannot express, one per plugin |
| `window`       | A window of its own                                 | A `surface` command, or `atd.surfaces.open` | A tool the user keeps open                            |
| `panel`        | A floating panel that does not take focus           | A `surface` command, or `atd.surfaces.open` | Something to glance at while working elsewhere        |

- **Opening by command.** A `surface` command, `{"kind": "surface", "surface": "<name>"}`, opens only an `overlay`, `window` or `panel`. Atd places the other types itself.
- **Opening from the runtime.** `atd.surfaces.open` needs `ui.open` declared, and works only while a command the user started is still running.
- **Tool renderers.** A `toolRenderer` draws your runtime tools that name it as their `renderer`, and your own MCP tools listed in its `tools` as `<mcp server>/<tool>`.
- **The home screen.** The user picks a `homeEmpty` surface in Settings › General › Interface layout. A host view with `"home": true` offers the same choice, and is the better pick when a list or form is enough.

### Files and build

```json title="contributes.surfaces"
[
  {
    "name": "snippet-cards",
    "kind": "toolRenderer",
    "document": "surfaces/snippet-cards/index.html"
  },
  {
    "name": "board",
    "kind": "window",
    "document": "surfaces/board/index.html",
    "title": "Snippet board",
    "window": { "width": 720, "height": 520 },
    "material": "glass"
  }
]
```

```text
plugin/
  surfaces/
    snippet-cards/
      index.html
      main.ts
      styles.css
    board/
      index.html
      main.ts
```

- **The folder.** Each surface is a folder `surfaces/<name>/` with an `index.html` and its sources: `.ts`, `.tsx` and `.css` files. Name the folder like the surface: letters, digits, `_` and `-`, starting with a letter or digit. `document` names that `index.html`.
- **The build.** `atd plugin check`, `build` and `push` build each folder into its page, one script and at most one stylesheet, and replace `surfaces/` with the output. A built folder that no surface uses is reported.
- **Imports.** A surface may import react and react-dom, `@atd/ui` components and `@atd/ui/styles.css`, lucide-react, motion, `@tanstack/react-query`, typebox and tailwindcss, `@atd/app-kit/client`, types from `@atd/app-kit/plugin`, and your plugin's own files, including `shared/`. It may not import Node built-ins or any other package.
- **Atd's look.** A stylesheet with `@import 'tailwindcss';` and `@import '@atd/ui/styles.css';` gives the page Atd's components and tokens.
- **Windows and panels.** `window` sets the size of a `window` or `panel` in points: `width` and `height`, and optionally `minWidth` and `minHeight`, each from 200 to 4000. `material` sets its fill, `glass` or `opaque`. The document's file name may hold only letters, digits, `.`, `_` and `-`.

## Embedded surfaces

`toolRenderer`, `overlay`, `homeEmpty` and `settings` surfaces are framed inside Atd, in a sandbox.

- **One file, no network.** Atd inlines the built page's scripts and stylesheets into one file of at most 2 MiB. It refuses remote URLs, `<base>`, frames and meta refresh. The page loads nothing at run time, so images and fonts must be `data:` URLs.
- **The theme.** Atd sets its theme tokens as CSS custom properties on the root element, such as `var(--foreground)` and `var(--primary)`, and keeps `data-theme` and `lang` in step. An `atd:context` event fires when they change.
- **Links.** Links on the page open in the browser, `http` and `https` only.

### Talk to Atd from the page

The page reaches Atd only through `window.atd`, which Atd defines before your scripts run. Declare its type once:

```ts
import type { PluginSurfaceAtd } from '@atd/app-kit/plugin';

declare global {
  interface Window {
    atd: PluginSurfaceAtd;
  }
}
```

| Member                                    | What it does                                                                                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`                                   | Settles once Atd has answered. Identity, context and data are set from then.                                                                                                  |
| `pluginId`, `surface`, `type`, `revision` | Where the page runs.                                                                                                                                                          |
| `context`                                 | For an `overlay`, what it was opened with: `subject` and `text`. For a `toolRenderer`, the call as it was when the page loaded. Empty elsewhere.                              |
| `data`, `onData(callback)`                | For a `toolRenderer`, the call it draws: `{toolCallId, tool, input, status, isError, content}`. `onData` calls back with it once ready, then each time the call changes.      |
| `theme`, `locale`, `tokens`               | The appearance, `light` or `dark`, the app's language and the theme's colors.                                                                                                 |
| `call(name, input?)`                      | Calls the runtime's `api` function `name`, with at most 4 MiB each way.                                                                                                       |
| `invoke(op, input)`                       | Calls a capability op as the plugin. The op must be declared in `permissions.capabilities`.                                                                                   |
| `subscribe(channel, callback)`            | Follows the runtime's `atd.events.publish(channel, data)`: the last value, then each newer one, on up to 16 channels.                                                         |
| `send(data)`                              | Delivers `data` to the runtime's `onEvent` as `{kind: 'surface', surface, data}`.                                                                                             |
| `message(text)`                           | Sends `text`, at most 10,000 characters, to the agent as the user's message. Needs `agent.message` declared. Not available on a `settings` surface, which `canMessage` tells. |
| `openLink(url)`                           | Opens an `http` or `https` link in the browser.                                                                                                                               |
| `close()`                                 | Closes an overlay.                                                                                                                                                            |

- **Refusals.** A refused call rejects with an error whose `code` says why, such as `capability_denied`.
- **User gestures.** `message`, `openLink` and gesture-tier ops work only while the user is clicking or typing in the page, and at a limited rate.
- **Where a message goes.** From a tool renderer, to the task of its conversation. From an overlay, to the panel's task or a new one. From the home screen, to a new task.

### Draw tool results

This surface draws the calls of a `find_snippets` tool, and lets the user hand a snippet to the agent. Declare the tool with the surface as its `renderer`, and `agent.message` with its purpose in `permissions.capabilities`:

```json title="contributes.tools"
[
  {
    "name": "find_snippets",
    "description": "Finds the user's saved snippets that contain a word.",
    "parameters": {
      "type": "object",
      "properties": { "query": { "type": "string", "minLength": 1 } },
      "required": ["query"]
    },
    "renderer": "snippet-cards"
  }
]
```

```ts title="plugin/runtime/index.ts, inside definePlugin"
tools: {
  find_snippets(input: { query: string }, atd) {
    const query = input.query.toLowerCase();
    const found = readSnippets(atd).filter((snippet) =>
      snippet.text.toLowerCase().includes(query),
    );
    return { content: [{ type: 'text', text: JSON.stringify(found) }] };
  },
},
```

```html title="plugin/surfaces/snippet-cards/index.html"
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
  </head>
  <body>
    <ul id="snippets"></ul>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

```css title="plugin/surfaces/snippet-cards/styles.css"
body {
  margin: 0;
  font: 13px system-ui;
  color: var(--foreground);
}

li {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
}
```

```ts title="plugin/surfaces/snippet-cards/main.ts"
import type {
  PluginSurfaceAtd,
  PluginSurfaceContext,
} from '@atd/app-kit/plugin';
import './styles.css';

declare global {
  interface Window {
    atd: PluginSurfaceAtd;
  }
}

interface Snippet {
  id: string;
  text: string;
}

const list = document.getElementById('snippets') as HTMLUListElement;

function snippetsOf(data: unknown): Snippet[] {
  const call = data as PluginSurfaceContext | null;
  if (!call || !('content' in call) || call.isError) return [];
  const part = call.content.find((item) => item.type === 'text');
  return part?.type === 'text' ? (JSON.parse(part.text) as Snippet[]) : [];
}

function render(snippets: Snippet[]): void {
  list.replaceChildren(
    ...snippets.map((snippet) => {
      const row = document.createElement('li');
      row.textContent = snippet.text;
      row.addEventListener('click', () => {
        void window.atd.message(`Make this snippet shorter: ${snippet.text}`);
      });
      return row;
    }),
  );
}

window.atd.onData((data) => render(snippetsOf(data)));
```

The page follows the call with `onData` rather than reading `context` once, so it draws the result even when it loaded while the tool was still running.

## Windows and panels

A `window` or `panel` surface loads in a native window from the plugin's built files, like an app's page.

- **No open context.** It receives none, so it asks its runtime through `api` instead.
- **What it imports.** It uses `@atd/app-kit/client`: `api.call(name, input?)` calls the runtime's `api` functions, `events.subscribe(channel, listener)` follows `atd.events.publish`, and `native` offers `clipboard.write(text)`, `openLink(url)`, `files.pick(options)` and `files.save(name, data)`.
- **Native features are capability ops.** Declare `clipboard.write`, `links.open`, `files.pick` or `files.save` for the ones the page uses.
- **Size.** Each call carries at most 4 MiB.

```ts title="plugin/surfaces/board/main.ts"
import { api, events, native } from '@atd/app-kit/client';

interface Snippet {
  id: string;
  text: string;
}

const list = document.getElementById('snippets') as HTMLUListElement;

function render(value: unknown): void {
  const snippets = Array.isArray(value) ? (value as Snippet[]) : [];
  list.replaceChildren(
    ...snippets.map((snippet) => {
      const row = document.createElement('li');
      row.textContent = snippet.text;
      row.addEventListener('click', () => {
        void native.clipboard.write(snippet.text);
      });
      return row;
    }),
  );
}

void api.call('snippets').then(render);
events.subscribe('snippets', render);
```

The runtime answers with an `api` function, and publishes the list whenever it changes:

```ts title="plugin/runtime/index.ts, inside definePlugin"
api: {
  snippets: (_input: unknown, atd) => readSnippets(atd),
},
```

```ts title="In saveSnippet, after saving"
atd.events.publish('snippets', snippets);
```

## Permissions and testing

A surface acts as its plugin. Its capability calls are checked against the plugin's declarations and the user's consents, exactly like the runtime's. Atd, not the surface, picks the task a message goes to.

| What you call                                                                                 | What to declare in `permissions.capabilities`               |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `atd.views.open`, `atd.surfaces.open`                                                         | `ui.open`                                                   |
| `atd.status.set`                                                                              | `status.set`                                                |
| `window.atd.message`                                                                          | `agent.message`                                             |
| `window.atd.invoke(op, input)`                                                                | That op                                                     |
| `native.clipboard.write`, `native.openLink`, `native.files.pick`, `native.files.save`         | `clipboard.write`, `links.open`, `files.pick`, `files.save` |
| `atd.views.refresh`, `atd.events.publish`, `window.atd.call`, `subscribe`, `send`, `openLink` | Nothing                                                     |

To test what you built:

- **Read the diagnostics.** After `atd plugin push`, `atd plugin status` lists what Atd skipped or could not apply: a place it does not have, a `mention` placement on a command that opens no view, a layout key it ignores, a theme file that fails its check.
- **Look at it in Atd.** Open each place you used, each view and each surface, and run the tool that a renderer draws. Check a theme in Settings › General › Color theme, in light and in dark.
- **Read the log.** `atd plugin logs` shows what your view handlers and `api` functions write with `atd.log`.
