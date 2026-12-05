---
title: 命令、视图与界面
description: 选择插件命令在 Atd 中出现的位置，并用宿主视图、菜单栏项目、主题和沙盒中的 HTML 自定义界面绘制插件的界面。
section: plugins
order: 6
updated: 2026-12-05
---

本页帮你决定插件出现在 Atd 的哪些地方、以什么方式绘制：哪些位置提供它的命令，它的条目如何与 Atd 自己的条目排在一起，以及它的界面中哪些部分来自数据、来自配色，哪些来自它自己的 HTML。

这里的一切都在 `plugin.json` 中声明，位于 `best.atd` 扩展的 `contributes` 下（见 [plugin.json 清单](/zh/docs/plugin-manifest)）。响应视图和自定义界面的函数写在运行时中（见 [运行时代码与能力](/zh/docs/plugin-runtime)）。

## 选择插件的绘制方式

插件的大部分界面由 Atd 自己绘制，所以它的外观和行为都与 Atd 的其他部分一致。选用能完成任务的最低一层：

- **放置位置。** 你声明的命令本来就会出现在 Atd 的命令列表中。它的 `placements` 还能把它放进任务面板标题栏、某个菜单或工具栏，无需任何界面代码。
- **宿主视图、菜单栏项目和主题。** 运行时返回数据，例如一个列表、一个表单或一段菜单栏文字，或者插件附带几种颜色，再由 Atd 用自己的组件绘制。
- **自定义界面。** 插件自己的 HTML 页面，运行在沙盒中，用来呈现 Atd 无法根据数据绘制的内容：按你的方式呈现的工具结果、自定义浮层、独立的窗口。

先考虑宿主视图，再考虑自定义界面。视图不需要 HTML，外观与 Atd 的其他部分一致，还能直接在输入框的菜单中打开。只有当列表、网格、详情或表单都无法呈现你需要的内容时，才使用自定义界面。[插件概览](/zh/docs/plugins) 介绍了全部四层。

本页的示例都在构建同一个插件 `snippets`：它保存你选中的文字片段，并在 Atd 中列出来。

## 命令出现的位置

每个已启用的命令都会列在“设置 › 命令”、主屏幕的启动栏和迷你面板中。命令的 `placements`（最多 16 个）会把它放到更多位置。每个位置都会把命令要处理的内容交给它：

| 位置               | 显示在哪里                                | 交给命令的内容                          |
| ------------------ | ----------------------------------------- | --------------------------------------- |
| `slash`            | 输入框的快捷指令，即输入 `/` 时打开的列表 | 无                                      |
| `selectionToolbar` | 在其他 App 中选中文字时出现的工具栏       | 选中的文字                              |
| `screenshotText`   | 截图中识别出的文字                        | 选取的段落，未选取时为全部段落          |
| `turnActions`      | 已完成轮次的操作                          | 该轮次的回答                            |
| `turnSelection`    | 在回答中选中文字时出现的工具栏            | 选中的文字                              |
| `userMessage`      | 用户自己消息上的操作                      | 这条消息                                |
| `panelHeader`      | 任务面板标题栏                            | 无                                      |
| `itemMenu:session` | 某个对话的菜单                            | 这个对话，作为 `subject`                |
| `composerAttach`   | 输入框的附件菜单                          | 无                                      |
| `mention`          | 输入框的 `@` 菜单，用于打开视图的命令     | 用户在 `@` 之后输入的内容，作为 `query` |
| `statusItems`      | 菜单栏，作为插件默认的菜单栏项目          | 无                                      |

![macOS 菜单栏和两个任务面板（新建任务与对话）的线框示意图，用插槽 id 标出插件条目出现的位置：菜单栏中的 statusItems；面板标题栏上的 panelHeader、空白主屏幕上的 homeEmpty，以及输入框上的 composerAttach、slash 和 mention；对话菜单上的 itemMenu:session、你的消息旁的 userMessage、选择文字工具栏上的 turnSelection，以及智能体回复末尾的 turnActions。](/media/docs/plugin-interface/slots.zh.webp '插件命令和条目出现的位置，按插槽 id 标注')

- **命令收到什么。** `runtime` 命令以 `selection` 收到交给它的文字，以 `subject` 收到对话。视图则在 `load` 事件中收到它们，此外还有 `query`。
- **选中的文字。** 放在 `selectionToolbar` 和 `screenshotText` 中的命令会把选中内容作为输入。放在这两处的 `prompt` 命令必须在提示词中使用 `$ARGUMENTS` 或 `$@`，否则 Atd 会跳过这个位置。
- **`mention` 中的视图。** 只有处理方式是打开视图的命令才能放在 `mention` 中。Atd 会在 `@` 菜单中列出该视图最多 20 个条目。
- **图标。** 菜单栏和选中文字工具栏绘制命令的 `symbol`，即 SF Symbol 名称。在 Atd 自己页面中绘制的位置，有 SVG `icon` 时会使用它。
- **未知位置。** 当前 Atd 没有的位置会写入插件的诊断信息，并被忽略。

根据命令处理的对象选择位置：用户选中的文字、一个回答、一个对话，或者不需要任何对象。任务面板标题栏空间紧张，面板变窄时会把插件条目收进一个菜单，所以只有用户随时都要用到的命令才适合放在那里。几个位置都合适时，一个命令可以同时放在多处：

```json title="contributes.commands 中的一个命令"
{
  "name": "save-snippet",
  "title": "Save snippet",
  "symbol": "text.badge.plus",
  "handler": { "kind": "runtime", "fn": "saveSnippet" },
  "placements": ["selectionToolbar", "turnSelection", "turnActions"]
}
```

### 向 Atd 查询插槽

上面列出的是 Atd 0.13.0 的位置。正在运行的 Atd 会给出它当前的插槽目录以及每个插槽的内置条目，这才是准确的依据。用 `atd plugin slots` 查询，它需要 Atd 正在运行（见 [atd 命令参考](/zh/docs/plugin-cli)）：

```sh
atd plugin slots
atd plugin slots --slot turnActions
```

查询单个插槽时，输出如下：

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

- **`accepts`。** 插槽接受什么：`command`、`viewCommand`（只接受打开视图的命令）、`statusItem`、`renderer`（绘制该插槽的宿主视图或自定义界面）或 `theme`。
- **`builtins`。** Atd 自己的条目，名为 `builtin.<name>`，以及每个条目是否可隐藏（`hideable`）。
- **`pluginIndex`。** 默认顺序中，插件条目之前有几个内置条目。
- **`replaceable`。** 插件能否替换该插槽的内容：`false`、`ownTools`（只针对它自己工具的结果）、`userChoice`（用户选中它之后）或 `single`（用户选中的那一个）。
- **`layoutPage`。** “设置 › 通用 › 界面布局”是否列出该插槽。

不带 `--slot` 时，输出会列出所有插槽，并附带 `commandPlacements`，即 `placements` 接受的所有值。有几个插槽不是通过放置位置填充的：

| 插槽                     | 由什么填充                                                          |
| ------------------------ | ------------------------------------------------------------------- |
| `launchRow`、`miniPanel` | 所有已启用的命令；在 `placements` 中写上它们不会带来任何变化        |
| `homeEmpty`              | 设置了 `"home": true` 的视图或 `homeEmpty` 自定义界面，需由用户选中 |
| `theme`                  | 用户选中的那一个主题                                                |
| `toolResult:<tool>`      | `toolRenderer` 自定义界面，只针对本插件的工具                       |

## 内置条目与布局

每个插槽都会把 Atd 自己的条目和插件条目排在一起。内置条目名为 `builtin.<name>`，插件条目名为 `<plugin>:<item>`，即插件的 `name` 加上命令的 `name`，例如 `snippets:save-snippet`。固定的内置条目始终留在原位，可隐藏的内置条目可以隐藏和移动。

| 插槽               | 固定内置条目                                | 可隐藏内置条目                                              | 插件条目排在其后     |
| ------------------ | ------------------------------------------- | ----------------------------------------------------------- | -------------------- |
| `slash`            | `new`、`settings`                           | `model`、`effort`、`context`、`compact`、`history`、`queue` | `new`                |
| `turnActions`      | 无                                          | `copyMarkdown`、`saveMarkdown`、`share`、`remember`         | `remember`           |
| `panelHeader`      | `settings`                                  | `find`、`apps`、`history`                                   | 无：插件条目排在最前 |
| `itemMenu:session` | `delete`                                    | `pin`、`rename`、`copyId`                                   | `copyId`             |
| `composerAttach`   | `screenshot`、`upload`、`folder`、`mention` | 无                                                          | `mention`            |
| `turnSelection`    | `quote`、`copy`                             | 无                                                          | `copy`               |
| `userMessage`      | `copy`、`edit`                              | 无                                                          | `edit`               |
| `mention`          | 无                                          | 无                                                          | 无：插件条目排在最前 |

### 建议默认布局

`contributes.layout` 用来建议插件条目在 Atd 条目之间的排列方式。布局键用 `<slot>:<entry>` 指明某个插槽中的一个条目，例如 `turnActions:builtin.share`。

```json title="contributes.layout"
{
  "order": { "turnActions": ["snippets:save-snippet"] }
}
```

- **`order`。** 把插槽映射到插件要排在前面的条目，按给出的顺序排列，每个插槽最多 256 个。未列出的条目保持默认顺序，固定内置条目留在原位。
- **`hide`。** 可隐藏内置条目的布局键列表，最多 256 个，例如 `["turnActions:builtin.share"]`。只有当插件取代了某个内置条目的功能时才隐藏它，并在插件描述中说明。
- **Atd 忽略的内容。** 它没有的插槽、固定内置条目，以及不是所在插槽内置条目的隐藏键。插件的诊断信息会逐一列出。
- **其他插件。** 两个已启用的插件对同一个插槽排序，或对同一个条目做出决定时，只有其中一个生效。
- **由用户决定。** 用户在“设置 › 通用 › 界面布局”中的选择优先于所有插件的布局，“恢复插件默认设置”会让插件的布局重新生效。该页面列出“快捷指令”“轮次操作”“任务面板标题栏”和“会话菜单”。

## 宿主视图

宿主视图是 Atd 根据运行时返回的数据绘制的列表、网格、详情、表单或状态画面。凡是供用户浏览、挑选或填写的内容，都适合用它。

- **显示在哪里。** 任务面板上方。从输入框的快捷指令中选择的视图命令会直接在该列表内打开；放在 `mention` 中的视图会在 `@` 菜单中列出它的条目。
- **如何打开。** 通过 `view` 命令、另一个视图的 `push` 操作、在用户启动的命令运行期间调用 `atd.views.open`，或者在视图设置了 `"home": true` 且用户在“设置 › 通用 › 界面布局”中选中它时，显示在空白主屏幕上。

### 声明视图

在 `contributes.views` 中声明视图，再声明一个打开它的命令。下面是 `snippets` 插件的完整清单：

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

### 响应视图事件

运行时在 `views` 中以视图名响应该视图。这里的运行时把片段保存在它的键值存储中，并以列表的形式绘制出来：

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

视图每打开一份副本，该副本的每个事件都会以 `{instance, event}` 交给处理函数。副本打开期间 `instance` 保持不变，因此你可以按副本保存状态。

| `event.type` | 时机                                               | 字段                                                                                                                              |
| ------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `load`       | 视图打开时                                         | `context`，其中可能有 `subject`（来自对话菜单）、`text`（选中的文字或回答）、`query`（来自 `@`）和 `argument`（来自 `push` 操作） |
| `refresh`    | 用户选择“重试”，或运行时调用了 `atd.views.refresh` | 无                                                                                                                                |
| `search`     | 搜索文字改变，且列表设置了 `filtering: 'plugin'`   | `query`                                                                                                                           |
| `action`     | 某个 `event` 操作运行时                            | `action`（该操作的 `id`）；在条目上运行时还有 `item` 和 `section`                                                                 |
| `submit`     | 用户提交表单时                                     | `values`                                                                                                                          |

### 处理函数的返回值

- **`{kind: 'tree', tree}`。** 绘制整个视图。树的形式为 `{title?, node, actions?}`，其中 `actions` 作用于整个视图。
- **`{kind: 'patch', ops}`。** 修改屏幕上的列表或网格，最多 100 个操作：`upsertItems`（插入某个分区，位于条目 `before` 之前或分区末尾）、`removeItems`（按 id 删除）、`upsertSection`、`removeSection` 和 `setLoading`。
- **`{kind: 'none'}`。** 不做任何改变。

任何返回值都可以附加 `toast: {title, failure?}`，即 Atd 显示的简短确认或失败提示；也可以附加 `close: true`，在应用返回值后关闭视图，例如在提交表单之后。

### 节点

| `type`    | 显示什么                                       | 字段                                                                  |
| --------- | ---------------------------------------------- | --------------------------------------------------------------------- |
| `list`    | 由条目组成的分区                               | `sections`（最多 64 个）、`searchPlaceholder`、`filtering`、`loading` |
| `grid`    | 以网格排列的条目分区                           | 与 `list` 相同，另有 `columns`，取值 2 到 6                           |
| `detail`  | Markdown：支持表格的 CommonMark，不含原始 HTML | `markdown`、`metadata`（最多 32 行 `{label, text}`）、`actions`       |
| `form`    | 由 JSON Schema 对象生成的字段                  | `schema`、`values`、`submitLabel`                                     |
| `empty`   | 暂时没有可显示的内容                           | `title`、`description`、`icon`、`actions`                             |
| `error`   | 出现了失败                                     | `title`、`reason`、`retry`                                            |
| `loading` | 进度                                           | `label`                                                               |

- **条目。** `{id, title, subtitle?, icon?, accessories?, keywords?, actions?}`。`accessories` 是最多 4 段显示在末尾的简短文字 `{text, tooltip?}`，例如数量或日期。`keywords` 是最多 16 个额外的匹配词。
- **筛选。** 用户输入时，Atd 按标题、副标题和关键词筛选列表或网格。设置 `filtering: 'plugin'` 后，Atd 改为向你发送 `search` 事件，由你返回新的树或补丁。
- **更多结果。** 在列表或网格上设置 `loading: true`，会在当前条目上方显示进度，表示还有结果正在加载。用 `setLoading` 补丁关闭它。
- **表单。** Atd 绘制 schema 顶层属性的方式与绘制插件设置相同：布尔值、字符串、数字、选项和只写的密钥。它会略过无法编辑的属性，在发送 `submit` 前检查字段，并把已填写的字段作为 `values` 发送。请在处理函数中再检查一次。
- **错误。** 设置了 `retry: true` 的 `error` 节点会提供“重试”，点按后发送 `refresh`。
- **图标。** 条目、节点和操作上的 `icon` 不是文件路径，而是 `{strokeWidth, elements}`：在 24 单位网格上排布的路径、圆、椭圆、矩形、直线、折线和多边形，像 Lucide 图标一样以当前颜色绘制。

### 操作

条目、`detail` 或 `empty` 节点以及整个视图，各自最多可以带 32 个操作。条目的第一个操作是它的主要操作，按 Return 键或点按即可运行。每个操作都有 `title`，还可以有 `icon` 和 `destructive: true`。

| `kind`  | 作用                                              | 字段                  |
| ------- | ------------------------------------------------- | --------------------- |
| `event` | 向处理函数发送 `action` 事件                      | `id`                  |
| `copy`  | 复制文字                                          | `text`                |
| `url`   | 在浏览器中打开 `http` 或 `https` 链接             | `url`                 |
| `push`  | 打开插件的另一个视图，其 `load` 会收到 `argument` | `view`、`argument`    |
| `menu`  | 打开子菜单                                        | `actions`，1 到 32 个 |

`destructive: true` 会把操作显示为红色，但 Atd 在运行它之前不会请求确认。

### 限制

- **大小。** 最多 500 个节点、8 层嵌套，任何一个字段的 UTF-8 文字最多 8 KiB。视图的节点以及其中的分区、条目、末尾文字、操作和元数据行都计为节点。
- **被拒绝的返回值。** 超出限制或不符合 schema 的返回值会显示视图的错误，并提供“重试”。
- **时间。** 处理函数超过 30 秒即放弃，关闭视图会通过 `atd.signal` 中止它。

## 菜单栏项目

一个插件最多保留一个菜单栏项目：一段简短文字、一个 SF Symbol 或两者兼有，再加上插件的一个命令，点按时运行。

- **默认值。** `contributes.statusItems` 中的第一项；没有时，是第一个放在 `statusItems` 中的命令，显示它的标题和 `symbol`。
- **更新。** 运行时调用 `atd.status.set({text?, symbol?, command?})`，这需要在 `permissions.capabilities` 中声明 `status.set`。每次调用都会替换你之前设置的内容，你设置的每个字段会覆盖默认值中的对应字段。既没有 `text` 也没有 `symbol` 的调用会恢复默认值。
- **字段。** `text` 最多 64 个字符。`symbol` 是 SF Symbol 名称，必须是 macOS 认识的，否则 Atd 不会显示。`command` 指定插件的一个命令。
- **保持最新。** Atd 退出或插件被关闭时，会忘记你设置的内容。请在命令运行后或通过计划触发器重新设置。如果插件的菜单栏项目必须即时响应，可以请求 `"resident": true`，用户在插件页面打开“在后台保持运行”后生效。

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

```ts title="saveSnippet 中，保存之后"
await atd.status.set({ text: `${snippets.length}`, symbol: 'text.quote' });
```

## 主题

主题为 Atd 重新配色，包括任务面板、设置和浮动界面。它只改变颜色，从不改变玻璃材质、模糊、不透明度、圆角或字体。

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

- **令牌。** `light` 和 `dark` 各自可以设置 `background`、`foreground`、`card`、`popover`、`primary`、`primary-foreground`、`secondary`、`muted`、`muted-foreground`、`accent`、`destructive`、`border`、`input`、`ring` 以及 `chart-1` 到 `chart-5` 中的任意几项。未设置的令牌沿用 Atd 的值。
- **颜色。** 写成 `#rrggbb`。只有 `border`、`input` 和 `ring` 可以写成 `#rrggbbaa`。
- **`panelBackground`。** 建议面板的色阶 `tone`（`dark` 取 0 到 64，`light` 取 224 到 255）和色调 `tint`：`neutral`、`graphite`、`blue`、`purple`、`green`、`sand`、`rose` 或 `accent`。用户自己对面板背景的选择优先。
- **对比度。** 只有当正文和次要文字在亮色和暗色外观下、在它们所在的每种表面上都保持至少 4.5:1 的对比度时，Atd 才会应用主题。请把前景色和它们所在的背景色一起设置，并同时设计两种外观。
- **选择主题。** 用户在“设置 › 通用 › 颜色主题”中选择主题，该页面也会显示主题能否使用。插件永远不会自行切换主题。所选主题无法应用时，Atd 显示默认颜色。

## 自定义界面

自定义界面是插件附带的 HTML 页面，用来呈现 Atd 无法根据数据绘制的内容。Atd 在沙盒中显示它，并让它受插件权限的约束。

### 界面类型

| 类型           | 显示在哪里                 | 如何打开                               | 适合做什么                              |
| -------------- | -------------------------- | -------------------------------------- | --------------------------------------- |
| `toolRenderer` | 对话中，取代工具调用的结果 | 智能体调用由它绘制的工具时             | 按你的方式呈现工具结果                  |
| `overlay`      | 任务面板上方               | `surface` 命令，或 `atd.surfaces.open` | 围绕用户当前内容的专注任务              |
| `homeEmpty`    | 空白主屏幕                 | 用户选中它作为主屏幕时                 | 新对话的起点                            |
| `settings`     | 插件在“设置”中的页面       | 用户打开该页面时                       | schema 表单无法表达的设置，每个插件一个 |
| `window`       | 独立的窗口                 | `surface` 命令，或 `atd.surfaces.open` | 用户会一直开着的工具                    |
| `panel`        | 不获取焦点的浮动面板       | `surface` 命令，或 `atd.surfaces.open` | 在别处工作时随时瞥一眼的内容            |

- **通过命令打开。** `surface` 命令 `{"kind": "surface", "surface": "<name>"}` 只能打开 `overlay`、`window` 或 `panel`。其他类型由 Atd 自行安放。
- **从运行时打开。** `atd.surfaces.open` 需要声明 `ui.open`，并且只在用户启动的命令仍在运行时有效。
- **工具渲染器。** `toolRenderer` 绘制把它指定为 `renderer` 的运行时工具，以及在它的 `tools` 中以 `<mcp server>/<tool>` 列出的、插件自己的 MCP 工具。
- **主屏幕。** 用户在“设置 › 通用 › 界面布局”中选择 `homeEmpty` 自定义界面。设置了 `"home": true` 的宿主视图也提供同样的选择；如果列表或表单就够用，它是更好的选项。

### 文件与构建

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

- **文件夹。** 每个自定义界面是一个文件夹 `surfaces/<name>/`，包含 `index.html` 及其源文件：`.ts`、`.tsx` 和 `.css` 文件。文件夹与界面同名，只能使用字母、数字、`_` 和 `-`，并以字母或数字开头。`document` 指向其中的 `index.html`。
- **构建。** `atd plugin check`、`build` 和 `push` 会把每个文件夹构建成对应的页面，包含一个脚本和至多一个样式表，并用构建输出替换 `surfaces/`。没有被任何界面使用的已构建文件夹会被报告出来。
- **可导入的内容。** 自定义界面可以导入 react 和 react-dom、`@atd/ui` 组件和 `@atd/ui/styles.css`、lucide-react、motion、`@tanstack/react-query`、typebox 和 tailwindcss、`@atd/app-kit/client`、来自 `@atd/app-kit/plugin` 的类型，以及插件自己的文件（包括 `shared/`）。它不能导入 Node 内置模块或其他任何包。
- **Atd 的外观。** 在样式表中写入 `@import 'tailwindcss';` 和 `@import '@atd/ui/styles.css';`，页面即可使用 Atd 的组件和令牌。
- **窗口与面板。** `window` 以点为单位设置 `window` 或 `panel` 的大小：`width` 和 `height`，以及可选的 `minWidth` 和 `minHeight`，取值都在 200 到 4000 之间。`material` 设置它的填充，取 `glass` 或 `opaque`。文档的文件名只能包含字母、数字、`.`、`_` 和 `-`。

## 嵌入式界面

`toolRenderer`、`overlay`、`homeEmpty` 和 `settings` 界面以框架形式嵌入 Atd，运行在沙盒中。

- **单个文件，没有网络。** Atd 把构建后页面的脚本和样式表内联成一个文件，最大 2 MiB。它拒绝远程 URL、`<base>`、框架和 meta refresh。页面运行时不会加载任何内容，因此图片和字体必须是 `data:` URL。
- **主题。** Atd 把主题令牌设为根元素上的 CSS 自定义属性，例如 `var(--foreground)` 和 `var(--primary)`，并保持 `data-theme` 和 `lang` 同步。它们改变时会触发 `atd:context` 事件。
- **链接。** 页面上的链接在浏览器中打开，仅限 `http` 和 `https`。

### 在页面中与 Atd 通信

页面只能通过 `window.atd` 访问 Atd，Atd 会在你的脚本运行之前定义它。先声明一次它的类型：

```ts
import type { PluginSurfaceAtd } from '@atd/app-kit/plugin';

declare global {
  interface Window {
    atd: PluginSurfaceAtd;
  }
}
```

| 成员                                      | 作用                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ready`                                   | 在 Atd 应答后完成。此后身份、上下文和数据都已就绪。                                                                                                    |
| `pluginId`、`surface`、`type`、`revision` | 页面运行在哪里。                                                                                                                                       |
| `context`                                 | 对 `overlay` 来说，是打开它时传入的 `subject` 和 `text`。对 `toolRenderer` 来说，是页面加载时的工具调用。其他类型为空。                                |
| `data`、`onData(callback)`                | 对 `toolRenderer` 来说，是它绘制的调用：`{toolCallId, tool, input, status, isError, content}`。`onData` 在就绪后回调一次，之后每当调用变化时再次回调。 |
| `theme`、`locale`、`tokens`               | 外观（`light` 或 `dark`）、App 的语言和主题的颜色。                                                                                                    |
| `call(name, input?)`                      | 调用运行时名为 `name` 的 `api` 函数，每个方向最多 4 MiB。                                                                                              |
| `invoke(op, input)`                       | 以插件的身份调用一个能力操作。该操作必须在 `permissions.capabilities` 中声明。                                                                         |
| `subscribe(channel, callback)`            | 跟随运行时的 `atd.events.publish(channel, data)`：先收到最后一个值，之后收到每个更新的值，最多 16 个频道。                                             |
| `send(data)`                              | 把 `data` 以 `{kind: 'surface', surface, data}` 的形式交给运行时的 `onEvent`。                                                                         |
| `message(text)`                           | 把 `text`（最多 10,000 个字符）作为用户的消息发送给智能体。需要声明 `agent.message`。`settings` 界面不能使用，可以通过 `canMessage` 判断。             |
| `openLink(url)`                           | 在浏览器中打开 `http` 或 `https` 链接。                                                                                                                |
| `close()`                                 | 关闭浮层。                                                                                                                                             |

- **被拒绝时。** 被拒绝的调用会以一个错误失败，错误的 `code` 说明原因，例如 `capability_denied`。
- **用户手势。** `message`、`openLink` 和需要手势的操作，只在用户正在页面中点按或输入时有效，并且有频率限制。
- **消息发往哪里。** 从工具渲染器发出的消息，发往它所在对话的任务；从浮层发出的，发往面板当前的任务或一个新任务；从主屏幕发出的，发往一个新任务。

### 绘制工具结果

这个界面绘制 `find_snippets` 工具的调用，并让用户把某个片段交给智能体。把这个界面设为该工具的 `renderer`，并在 `permissions.capabilities` 中声明 `agent.message` 及其用途：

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

```ts title="plugin/runtime/index.ts，definePlugin 内部"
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

页面用 `onData` 跟随调用，而不是只读取一次 `context`，所以即使页面加载时工具还在运行，也能把结果绘制出来。

## 窗口与面板

`window` 或 `panel` 界面在原生窗口中加载插件构建后的文件，就像 App 的页面一样。

- **没有打开时的上下文。** 它不会收到任何上下文，所以要通过 `api` 向运行时查询。
- **导入什么。** 它使用 `@atd/app-kit/client`：`api.call(name, input?)` 调用运行时的 `api` 函数，`events.subscribe(channel, listener)` 跟随 `atd.events.publish`，`native` 提供 `clipboard.write(text)`、`openLink(url)`、`files.pick(options)` 和 `files.save(name, data)`。
- **原生功能就是能力操作。** 页面用到哪些，就声明 `clipboard.write`、`links.open`、`files.pick` 或 `files.save` 中的哪些。
- **大小。** 每次调用最多传输 4 MiB。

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

运行时用一个 `api` 函数应答，并在列表变化时发布它：

```ts title="plugin/runtime/index.ts，definePlugin 内部"
api: {
  snippets: (_input: unknown, atd) => readSnippets(atd),
},
```

```ts title="saveSnippet 中，保存之后"
atd.events.publish('snippets', snippets);
```

## 权限与测试

自定义界面以其插件的身份行事。它的能力调用与运行时的调用一样，要按插件的声明和用户的同意接受检查。消息发往哪个任务由 Atd 决定，而不是由界面决定。

| 你调用的                                                                                      | 在 `permissions.capabilities` 中声明                        |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `atd.views.open`、`atd.surfaces.open`                                                         | `ui.open`                                                   |
| `atd.status.set`                                                                              | `status.set`                                                |
| `window.atd.message`                                                                          | `agent.message`                                             |
| `window.atd.invoke(op, input)`                                                                | 该操作本身                                                  |
| `native.clipboard.write`、`native.openLink`、`native.files.pick`、`native.files.save`         | `clipboard.write`、`links.open`、`files.pick`、`files.save` |
| `atd.views.refresh`、`atd.events.publish`、`window.atd.call`、`subscribe`、`send`、`openLink` | 无需声明                                                    |

测试你构建的内容：

- **阅读诊断信息。** 运行 `atd plugin push` 之后，`atd plugin status` 会列出 Atd 跳过或无法应用的内容：它没有的位置、放在 `mention` 中却不打开视图的命令、它忽略的布局键、未通过检查的主题文件。
- **在 Atd 中查看。** 打开你用到的每个位置、每个视图和每个界面，并运行由渲染器绘制的工具。在“设置 › 通用 › 颜色主题”中分别以亮色和暗色检查主题。
- **阅读日志。** `atd plugin logs` 显示视图处理函数和 `api` 函数用 `atd.log` 写入的内容。
