---
title: 智能体钩子
description: 让插件参与智能体的工作：在工具调用运行前检查、改写结果、补充系统提示词，以及在运行结束时得到通知。
section: plugins
order: 5
updated: 2026-12-05
---

钩子让插件的运行时参与智能体的工作：在工具调用运行前做出决定、改写结果、补充系统提示词、改写用户的消息，或在运行结束时得到通知。本文介绍如何声明和实现钩子、每个事件收到什么又能返回什么，以及钩子过慢或失败时会发生什么。最后给出一个基于两个钩子的完整插件。

钩子是运行时中的函数，所以请先阅读[运行时代码与能力](/zh/docs/plugin-runtime)。钩子也是插件中最敏感的部分：

- 插件开启期间，它们会在每次运行的每个匹配步骤上运行；
- 慢的钩子会拖慢智能体；
- 安装审阅会逐一列出它们。

## 何时使用钩子

只有当决定需要代码时才使用钩子：依赖你的设置、插件的数据，或无法用模式表达的逻辑。很多时候，两种更轻量的部件就够了（见 [plugin.json 清单](/zh/docs/plugin-manifest)）：

- **规则** 根据工具调用输入上的固定模式做出决定，例如在任何 `git push --force` 之前询问，不运行任何代码；
- **指令** 为智能体补充固定的文本。

## 声明钩子

在 `best.atd.permissions.hooks` 中声明每个钩子，并在 `hooks` 中用同一个事件名实现它。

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

| 字段       | 取值                                                     | 默认值         |
| ---------- | -------------------------------------------------------- | -------------- |
| `event`    | 下文十个事件之一                                         | 必填           |
| `mode`     | `policy` 或 `observe`：该事件唯一的运行模式              | 必填           |
| `priority` | -100 到 100 的整数，越大越先运行                         | `0`            |
| `scopes`   | `parent`、`subagent`、`codemode` 中的 1 到 3 个          | 事件的默认范围 |
| `volatile` | 为 `true` 时，每次运行都重新计算 `prompt.compose` 的内容 | `false`        |

- **模式。** 每个事件只在一种模式下运行。策略钩子（`policy`）可以更改或阻止智能体的操作；观察钩子（`observe`）只观察，Atd 会忽略它的返回值。用另一种模式声明的钩子永远不会运行，插件页面会提示这一点。
- **顺序。** 同一事件的钩子按优先级从高到低运行，优先级相同时按插件 id 排序。
- **范围。** `parent` 指任务自己的运行，`subagent` 指子代理的运行，`codemode` 指代码模式脚本发出的工具调用，只有 `tool.before` 和 `tool.after` 能看到这些调用。
- **限制。** 一个插件最多声明 32 个钩子，每个事件和模式的组合只能有一个：重复的会被跳过并给出警告。钩子需要运行时；当前 Atd 不分发的事件会被列为不受支持。
- **名称。** 审阅和诊断信息用事件名（点换成短横线）加模式来称呼每个钩子，例如 `tool-before-policy`。
- **返回值。** 策略钩子返回该事件的结果，或返回 `null`（或不返回）表示不做更改。声明了但 `hooks` 中没有实现的钩子，每次运行都会失败。

## 事件

| 事件              | 模式    | 时限   | 默认范围 |
| ----------------- | ------- | ------ | -------- |
| `prompt.compose`  | policy  | 1.5 秒 | parent   |
| `input.transform` | policy  | 1 秒   | 全部     |
| `context.inject`  | policy  | 1.5 秒 | parent   |
| `context.rewrite` | policy  | 2 秒   | 全部     |
| `tool.before`     | policy  | 2 秒   | 全部     |
| `tool.after`      | policy  | 2 秒   | 全部     |
| `compact.before`  | policy  | 3 秒   | 全部     |
| `turn.end`        | observe | 无     | 全部     |
| `run.end`         | observe | 无     | parent   |
| `model.select`    | observe | 无     | 全部     |

每个事件除 `run` 之外收到的内容，以及策略钩子可以返回的内容：

| 事件              | `run` 之外的载荷                                         | 策略钩子的返回值                                                                  |
| ----------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `prompt.compose`  | 无                                                       | `{section}`，最多 8192 个字符                                                     |
| `input.transform` | `{text, images: [{mimeType}]}`                           | `{text}`，或 `{handled: true, reply}`                                             |
| `context.inject`  | `{message}`，即本次运行的提示                            | `{messages: [{text}]}`，最多 8 条，合计最多 16384 个字符                          |
| `context.rewrite` | `{messages, truncated}`                                  | `{messages}`：`{keep, text?}`（引用输入消息的 `index`）及新增的 `{text}` 用户消息 |
| `tool.before`     | `{tool, toolCallId, input, scope, parentToolCallId?}`    | `{decision, reason?, input?}`                                                     |
| `tool.after`      | `{tool, toolCallId, input, content, truncated, isError}` | `{content?, isError?, note?}`                                                     |
| `compact.before`  | `{messages, tokens}`                                     | `{instructions}`，最多 2000 个字符                                                |
| `turn.end`        | `{usage, toolCalls}`                                     | 忽略                                                                              |
| `run.end`         | `{status, durationMs, usage}`                            | 忽略                                                                              |
| `model.select`    | `{model, previous}`                                      | 忽略                                                                              |

SDK 按事件为每个载荷和返回值提供了类型，编写时编辑器会显示这些结构。

### `run` 字段

每个载荷都带有 `run`，即钩子所参与的运行：

- `taskId` 和 `runId` 标识任务和运行。
- `kind` 说明运行由什么发起：`task`、`command`、`automation` 或 `subagent`。
- `model` 是 `provider/model`，未选择模型时为空。
- `tier` 是运行的权限级别：`manual`、`auto` 或 `always`。
- `language` 是应用的语言，例如 `en` 或 `zh-CN`。

## 事件详情

### `prompt.compose`

- 返回的内容会作为插件自己的命名段落加入系统提示词，与 Atd 的段落并列，不会替换系统提示词。
- Atd 每个会话计算一次；钩子声明为 `volatile` 时，每次运行计算一次。如果内容依赖会变化的设置或数据，请声明为 `volatile`。
- 失败时，这次的提示词不会加入任何内容，下一次 Atd 会再次询问。
- 用它让智能体在行动之前就了解你的规则，而不是撞上拦截之后才知道。

### `input.transform`

它在用户的消息发送之前运行。每个钩子看到的是前一个钩子处理后的文本。

- `{text}` 替换用户的文本。
- `{handled: true, reply}` 让消息到此为止：智能体不会看到它，对话记录中会显示你的 `reply`（最多 500 个字符）。
- 超过 65536 个字符的消息，以及 Atd 自己发送的输入，不会经过任何钩子。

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

它在用户每次发送提示之前运行，`message` 就是这条提示。你返回的消息会以每个插件一条隐藏消息的形式，紧挨在提示之前送达模型。用它提供依赖提示内容的上下文；固定不变的上下文应该写成指令。

```ts
'context.inject'(payload, atd) {
  if (!/\bissues?\b/i.test(payload.message)) return null;
  const rows = atd.storage.db.prepare('SELECT title FROM filed LIMIT 5').all();
  const titles = rows.map((row) => String(row.title)).join('; ');
  return { messages: [{ text: `Recently filed issues: ${titles}` }] };
},
```

### `context.rewrite`

它在每次模型请求之前运行，能看到最近的消息，每条都有 `index`、`role`、`text`，助手消息还带有它发出的 `toolCalls`。它返回这次请求要按顺序保留哪些消息，可以为用户消息提供新文本，或在其间插入新的用户消息。

- 它只在用户信任的运行时中运行，从不在沙盒中运行（见[运行时代码与能力](/zh/docs/plugin-runtime#trust)）。由于只有从本地文件夹安装或由智能体构建的插件可以开启信任，通过 Git、npm 或插件市场分发的插件无法使用 `context.rewrite`。
- 返回值必须保留所有系统消息和最后一条消息，并让每个工具调用与其结果保持在一起。不满足这些条件的返回值会让钩子失败，且不做任何更改。

### `tool.before`

它在每个工具调用之前、插件规则之后运行。`tool` 是模型看到的工具名（`bash`、`write`、`edit`、`read`、MCP 工具或插件工具），`input` 是调用的参数。钩子按顺序运行，遇到第一个 `block` 即停止。

- **`block`** 拒绝这次调用。模型会读到 `Plugin "<name>" does not allow this call:` 加上你的理由，并被告知不要绕过限制。请把理由写成完整的句子。
- **`ask`** 让用户确认这次调用，你的理由会显示在确认卡片上。没有人可以询问时，它会改为拦截：例如在自动化这类无人值守的运行中，或调用的工具永远不会走到确认这一步。
- **`allow`** 只表示没有异议，它不会替用户批准按其权限设置需要询问的调用。
- **`input`** 在工具自身的 schema 接受之后替换调用的参数。schema 拒绝的输入会让钩子失败，从而拦截这次调用。

在任务自己的运行中，会走到确认这一步的是 `bash`、`read`、`write`、`edit`、`grep`、`find`、`ls`、网页搜索与获取，以及 MCP 工具的调用。在子代理中，只有 `bash`、网页搜索与获取以及 MCP 工具会走到确认，所以对其文件工具返回 `ask` 会直接拦截。

### `tool.after`

它在每个工具结果交给模型之前运行。每个钩子看到的是前一个钩子处理后的结果。

- `content` 是结果的文本，超过 65536 个字符的部分会被截掉，`truncated` 会标明这一点。返回 `content` 会用这段文本替换整个结果，图片也会被替换掉。
- `isError` 改变模型是否把结果当作失败。
- `note`（最多 500 个字符）显示在对话记录中这次调用的旁边。

```ts
'tool.after'(result) {
  if (result.tool !== 'read' || result.truncated) return null;
  const hidden = result.content.replace(/sk-[A-Za-z0-9]{20,}/g, '[hidden]');
  if (hidden === result.content) return null;
  return { content: hidden, note: 'Hid an API key in the file.' };
},
```

### `compact.before`

它只在用户手动整理上下文时运行，自动整理时不会运行。它返回的 `instructions` 会排在用户自己的要求之后，一起用于生成摘要。`messages` 和 `tokens` 描述当前对话，`tokens` 可能为 `null`。

```ts
'compact.before'() {
  return { instructions: 'Keep every file path the user named.' };
},
```

### 观察类事件

运行从不等待观察钩子，Atd 也会忽略它们的返回值。

- **`turn.end`** 在智能体每一轮结束后运行，带有这一轮的 token 用量 `usage`（或 `null`）和工具调用次数。
- **`run.end`** 在任务自己的运行结束时运行一次，无论以何种方式结束，带有 `status`、`durationMs` 和整个运行的 token 用量 `usage`。
- **`model.select`** 在会话的模型被设置或更改时运行，带有新的 `model` 和之前的 `previous`（或 `null`）。

```ts
'run.end'(end, atd) {
  const tokens = end.usage.input + end.usage.output;
  atd.log.info(`Run ${end.status} in ${end.durationMs} ms, ${tokens} tokens`);
},
```

## 时限与失败

- **时限。** 策略钩子必须在其事件的时限内返回，从发出请求时开始计时。如果运行时还需要启动，启动时间也计算在内。运行开始时 Atd 会预热带有钩子或工具的运行时，但仍请让 `onStart` 尽量简短。
- **失败时的默认处理。** 抛出异常、超时返回，或返回值不符合结果的结构，都会按该事件的失败默认处理：`tool.before` 拦截这次调用，其他事件不做任何更改。
- **观察钩子。** 运行超过 10 秒仍未结束的会被取消。
- **暂停。** 同一插件的钩子连续 3 次超时，会在本次会话剩余的时间里暂停该插件的所有钩子。用户会收到提示，对话记录中也会显示。一次正常返回，或超时以外的失败，都会让计数归零。
- **如何解除暂停。** 在本次会话中无法解除，重新启动运行时也不行。新对话不受影响；暂停期间 `run.end` 仍会运行。
- **关闭插件。** 用户关闭或移除插件后，它的钩子立即停止运行，即使在已经开始的运行中也是如此。
- **Atd 重新启动之后。** 任务的 `compact.before` 钩子要等这个任务再运行一次之后才会生效。

## 用户看到什么

钩子每次起作用时，对话记录中都会显示一行，带有插件的名称：

| 钩子做了什么                                      | 显示的内容                 |
| ------------------------------------------------- | -------------------------- |
| 拦截调用，或 `tool.before` 失败                   | 拦截了此调用：你的理由     |
| 返回 `ask`                                        | 要求你确认此调用：你的理由 |
| 改写调用的输入                                    | 改写了输入：你的理由       |
| 改写工具结果                                      | 改写了结果：你的说明       |
| 添加上下文（`context.inject`、`context.rewrite`） | 注入了上下文。             |
| 改写用户的消息                                    | 改写了你的消息。           |
| 直接处理用户的消息                                | 回复了你的消息：你的回复   |
| 被暂停                                            | 响应过慢，已暂停其钩子。   |

`prompt.compose` 的段落和观察钩子不会显示任何内容。

- **理由与说明。** 写给用户看，简短明了，并告诉他们可以怎么做。最多 500 个字符。
- **审阅。** 审阅按钩子能接触到的内容分组。会读取对话或工具内容的事件（`input.transform`、`context.inject`、`context.rewrite`、`tool.before`、`tool.after` 和 `compact.before`）列在 **敏感访问** 下；`prompt.compose`、`turn.end`、`run.end` 和 `model.select` 列在 **仅询问一次** 下。每一项都会显示其模式允许做什么，以及它的事件、模式和范围。
- **插件页面。** 其中的 **钩子** 列表显示声明的钩子，以及 Atd 发现的问题。
- **审计。** Atd 会审计钩子的每一次作用和失败。

## 时机与测试

- **何时生效。** 一次运行使用的是运行开始时的插件版本，所以新增或修改的钩子从用户的下一条消息开始生效。
- **在哪里运行。** 只在 Atd 自己的智能体运行中。不需要工具的命令作为新任务的第一条消息运行时，会使用轻量会话，不运行任何插件钩子或工具。
- **测试。** 推送插件、安装并开启它，然后在 Atd 中用一条新消息试一下钩子要处理的情况。`compact.before` 需要你手动整理一次上下文。
- **查看结果。** `atd plugin status` 显示运行时的状态，`atd plugin logs` 显示它的日志，包括钩子用 `atd.log` 写入的内容（见 [atd 命令参考](/zh/docs/plugin-cli)）。

## 示例：受保护的路径

这个插件让智能体远离用户保护的文件，允许用户修改保护列表，并在任何强制推送之前询问。它用到了一条规则、两个钩子、两项设置和一个命令。

### 设计决定

- **强制推送用规则处理。** `bash` 的 `command` 上的固定模式就能做出决定，不需要运行任何代码。
- **受保护的路径用 `tool.before` 钩子处理。** 列表来自用户的设置，而规则读不到设置。钩子守护两个修改文件的工具 `write` 和 `edit`，它们都用 `path` 接收文件。它没有声明 `scopes`，所以也覆盖子代理和代码模式脚本。
- **通过 `prompt.compose` 让智能体知道这份列表。** 这样它会主动避开这些文件，而不是撞上拦截。这个钩子是 `volatile` 的，设置更改后下一次运行就会生效，不必等到新对话。指令做不到这一点：它的文本是固定的。
- **由设置决定列表和严格程度。** `paths` 是带默认值的普通字符串，`onWrite` 在询问和拒绝之间选择。
- **用运行时命令显示列表。** 它不打开对话，所以通过通知报告结果，并在声明中写明用途。它放在面板标题栏中，方便用户在工作时查看列表。
- **没有用到的部分。** 不需要视图或界面，通知就够了；不需要 `resident`，因为运行开始时钩子会预热运行时；也不需要 `net.fetch`。

### 清单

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

### 设置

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

### 运行时

`runtime/paths.ts` 把设置转换成列表，并判断文件是否匹配：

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

`runtime/index.ts` 实现两个钩子和命令：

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

运行时注册了一个命令和两个钩子，与清单的声明完全一致，因此启动时不会出现注册不匹配。

### 试一试

运行 `atd plugin check`，再运行 `atd plugin push`，然后在 Atd 中安装并开启插件。在一条新消息中，让智能体修改某个受保护的文件。使用默认设置时，钩子的返回值如下：

| 调用                            | 钩子的返回值                                                              |
| ------------------------------- | ------------------------------------------------------------------------- |
| `write` `/Users/x/project/.env` | `{decision: 'ask', reason: '/Users/x/project/.env is protected (.env).'}` |
| `edit` `secrets/key.pem`        | `{decision: 'ask', reason: 'secrets/key.pem is protected (secrets/).'}`   |
| `write` `src/app.ts`            | `null`                                                                    |
| `write` `.envrc`                | `null`，因为只有完全相同的文件名才匹配                                    |
| `prompt.compose`                | `{section: 'The user protects these paths. … .env, secrets/.'}`           |

把 `paths` 设为 `.env`、`onWrite` 设为 `block` 后，写入 `.env` 会返回 `{decision: 'block', …}`，对话记录中会显示插件拦截了这次调用。面板标题栏中的 **Show protected paths** 会显示一条列出 `.env` 的通知。

### 已知限制

- **Shell 命令。** 钩子守护的是文件工具，不是 shell 命令：`bash` 执行 `cat .env` 或 `rm secrets/key.pem` 不会经过它。要覆盖这些情况，请为重要的路径在 `bash` 的 `command` 上添加规则，或在同一个钩子中检查命令文本。
- **子代理。** 子代理的 `write` 和 `edit` 永远不会走到确认这一步，所以在那里 `ask` 会直接拦截调用。
- **时机。** 更改从用户的下一条消息开始生效。
- **失败时的默认处理。** 如果运行时无法及时返回，`tool.before` 会拦截调用。连续 3 次超时后，插件的钩子会在该对话剩余的时间里暂停。
