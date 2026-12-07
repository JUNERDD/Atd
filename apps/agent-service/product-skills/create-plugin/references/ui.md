# Atd's places, host views, status items and themes

Atd draws most of a plugin's UI itself, so it looks and behaves like the rest of Atd. The slot catalog below describes the Atd these references came with. The running Atd answers the live one, with each slot's built-in entries, and that answer is the source of truth: `plugin` `slots` inside Atd, `atd plugin slots` outside it.

## Where commands appear

Every enabled command is listed in the command list, the launcher and Settings › Commands. A command's `placements` (at most 16) offer it in more places:

| Place              | Where it shows                                           | What it hands the command                 |
| ------------------ | -------------------------------------------------------- | ----------------------------------------- |
| `selectionToolbar` | The toolbar over text selected in other apps             | The selected text                         |
| `screenshotText`   | Text recognized in a screenshot                          | The picked paragraphs, or all of them     |
| `slash`            | The composer's quick commands                            | Nothing                                   |
| `turnActions`      | A finished turn's actions                                | The turn's answer                         |
| `turnSelection`    | The toolbar over text selected in an answer              | The selected text                         |
| `userMessage`      | Actions on the user's own message                        | The message                               |
| `panelHeader`      | The task panel's header                                  | Nothing                                   |
| `itemMenu:session` | A conversation's menu                                    | The conversation, as `subject`            |
| `composerAttach`   | The composer's attach menu                               | Nothing                                   |
| `mention`          | The composer's `@` menu, for a command that opens a view | What the user types after `@`, as `query` |
| `statusItems`      | The macOS menu bar or Windows tray, as the default item  | Nothing                                   |

- **Selected text.** `selectionToolbar` and `screenshotText` make the command read the selected text as its input. A `runtime` command receives it as `selection`.
- **Unknown places.** A place this Atd does not have is reported as a diagnostic and ignored.
- **Choosing a place.** Pick a place for what the command acts on: text the user selects, an answer, a conversation, or nothing at all.
  - The panel header is crowded; put a command there only when the user needs it at every moment.
  - Placing a command in several places is fine when each place fits.

## Built-in entries and layout

Each slot shows Atd's own entries, which the live slot catalog lists as `builtin.<name>` with `hideable`. A plugin's entries are named `<plugin>:<item>`.

| Slot               | Built-ins (hideable ones in italics)                                                       | Plugin entries start after |
| ------------------ | ------------------------------------------------------------------------------------------ | -------------------------- |
| `slash`            | `new`, _`model`_, _`effort`_, _`context`_, _`compact`_, _`history`_, _`queue`_, `settings` | the first built-in         |
| `turnActions`      | _`copyMarkdown`_, _`saveMarkdown`_, _`share`_, _`remember`_                                | the fourth                 |
| `panelHeader`      | _`find`_, _`apps`_, _`history`_, `settings`                                                | none (they come first)     |
| `itemMenu:session` | _`pin`_, _`rename`_, _`copyId`_, `delete`                                                  | the third                  |
| `composerAttach`   | `screenshot`, `upload`, `folder`, `mention`                                                | the fourth                 |
| `turnSelection`    | `quote`, `copy`                                                                            | the second                 |
| `userMessage`      | `copy`, `edit`                                                                             | the second                 |

A plugin may propose a default arrangement in `contributes.layout`:

```json
"layout": {
  "hide": ["turnActions:builtin.share"],
  "order": { "slash": ["tracker:file-issue"] }
}
```

- **`hide`.** It takes layout keys `<slot>:<entry>`, at most 256.
- **`order`.** It maps a slot to the entries the plugin puts first, in order.
- **Fixed built-ins.** Built-ins that are not hideable ignore both.
- **The user decides.** Their choices in Settings › General › Interface layout win over every plugin's layout, and they can turn plugin defaults off.
- **When to hide.** Hide a built-in only when the plugin replaces what it does, and say so to the user.

## Host views

A host view is a list, grid, detail, form or status screen that Atd draws from data the runtime returns. It suits anything the user browses, picks from or fills in.

- **Where it opens.** Atd shows it in the quick panel and over the task panel.
- **How it opens.**
  - From a `view` command;
  - from a `push` action of another view;
  - from `atd.views.open` while a command the user started runs;
  - on the empty home screen, when the view sets `"home": true` and the user picks it there.

Declare the view in `contributes.views` and answer it in the runtime's `views`:

```json
"views": [{ "name": "my-issues", "title": "My issues", "home": true }],
"commands": [
  {
    "name": "issues",
    "title": "My issues",
    "symbol": "checklist",
    "handler": { "kind": "view", "view": "my-issues" },
    "placements": ["panelHeader", "mention"]
  }
]
```

```ts
views: {
  async 'my-issues'(request, atd) {
    if (request.event.type === 'action' && request.event.action === 'open' && request.event.item)
      return { kind: 'none', toast: { title: `Opened ${request.event.item}` } };
    const issues = await searchIssues(atd, 'assignee:me state:open');
    if (issues.length === 0)
      return { kind: 'tree', tree: { node: { type: 'empty', title: 'Nothing assigned to you' } } };
    return {
      kind: 'tree',
      tree: {
        title: 'My issues',
        node: {
          type: 'list',
          sections: [
            {
              id: 'open',
              items: issues.map((issue) => ({
                id: issue.id,
                title: issue.title,
                accessories: [{ text: issue.id }],
                actions: [
                  { kind: 'event', id: 'open', title: 'Open' },
                  { kind: 'copy', text: issue.id, title: 'Copy id' },
                ],
              })),
            },
          ],
        },
      },
    };
  },
},
```

### Events

The handler receives `{instance, event}`. `instance` stays the same while one copy of the view is open, so the plugin can keep state per copy.

| `event.type` | When                                                              | Fields                                                                                                                                         |
| ------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `load`       | The view opened                                                   | `context?`: `subject` (from a conversation's menu), `text` (selected text or an answer), `query` (from `@`), `argument` (from a `push` action) |
| `refresh`    | The user pressed Retry, or the runtime called `atd.views.refresh` | none                                                                                                                                           |
| `search`     | The search text changed and the list sets `filtering: 'plugin'`   | `query`                                                                                                                                        |
| `action`     | An `event` action ran                                             | `action`, `item?`, `section?`                                                                                                                  |
| `submit`     | The form was submitted                                            | `values`, `action?`                                                                                                                            |

### Answers

- **`{kind: 'tree', tree}`.** It draws the whole view. A tree is `{title?, node, actions?}`.
- **`{kind: 'patch', ops}`.** It changes the list or grid on screen, with at most 100 operations: `upsertItems`, `removeItems`, `upsertSection`, `removeSection` and `setLoading`.
- **`{kind: 'none'}`.** It changes nothing.

Any answer may add `toast: {title, failure?}` and `close: true`.

### Nodes

- **`list` and `grid`.**
  - Sections of items. A grid also takes `columns` from 2 to 6.
  - An item is `{id, title, subtitle?, icon?, accessories? (up to 4 short texts), keywords?, actions?}`.
  - Atd filters by title, subtitle and keywords unless the node sets `filtering: 'plugin'`.
  - `loading: true` shows progress while more results come.
- **`detail`.** Markdown (CommonMark with tables, no raw HTML) with `metadata` rows of `{label, text}`.
- **`form`.** A JSON Schema object whose properties are the fields, with `values` and `submitLabel`.
- **`empty`, `error` and `loading`.** `empty` takes `title`, `description` and `actions`. `error` takes `title`, `reason` and `retry: true`, which offers Retry. `loading` takes a `label`.

### Actions

The first action of an item is its primary one (Return or a click):

- `event` sends an `action` event;
- `copy` copies `text`;
- `url` opens an `http(s)` link;
- `push` opens another view of the plugin with an `argument`;
- `menu` opens a submenu.

`destructive: true` draws an action in red, but Atd asks nothing before it runs.

### Limits

- At most 500 nodes, 8 levels and 8 KiB of text in any one field.
- An answer over a limit or outside the schema shows the view's error with Retry.
- A handler that takes more than 30 seconds gives up, and closing the view aborts it.

## Status items

A plugin keeps at most one native status item. On Windows its menu opens from the notification area.

- **Declaring it.** Either declare it in `contributes.statusItems`, or place a command in `statusItems`.

  ```json
  "statusItems": [{ "name": "open-count", "title": "Open issues", "symbol": "checklist", "command": "issues" }]
  ```

- **Updating it.** The runtime calls `atd.status.set({text?, symbol?, command?})`, which needs `status.set` declared. Each field replaces the default:
  - `text` is at most 64 characters;
  - `symbol` names an SF Symbol on macOS. Keep a text label for hosts with a different icon set;
  - `command` names one of the plugin's commands, which a click runs.
- **Keeping it current.** Update it from a schedule trigger or after a command. Atd drops what the plugin set when the plugin is turned off.

## Themes

A theme recolors Atd: the task panel, Settings and floating surfaces. It changes colors only, never glass, blur, opacity, radius or type.

```json
"themes": [{ "name": "midnight", "title": "Midnight", "file": "best.atd/themes/midnight.json" }]
```

```json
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

- **Tokens.** `light` and `dark` each set any of:
  - `background`, `foreground`, `card`, `popover`;
  - `primary`, `primary-foreground`, `secondary`, `muted`, `muted-foreground`, `accent`, `destructive`;
  - `border`, `input`, `ring`;
  - `chart-1` to `chart-5`.

  A token left out keeps Atd's value. Colors are `#rrggbb`; only `border`, `input` and `ring` may be `#rrggbbaa`.

- **`panelBackground`.** It suggests the panel's tone, `dark` from 0 to 64 and `light` from 224 to 255, and its tint: `neutral`, `graphite`, `blue`, `purple`, `green`, `sand`, `rose` or `accent`. The user's own panel background choices win.
- **Contrast.** Atd applies a theme only when body and secondary text keep a contrast of at least 4.5:1 over every surface they sit on, in light and in dark. Set foregrounds together with the backgrounds they sit on, and design both appearances.
- **Choosing it.** The user picks the theme in Settings › General › Color theme, which also shows whether it passed. A plugin never switches the theme itself.
