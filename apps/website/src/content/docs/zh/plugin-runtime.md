---
title: 运行时代码与能力
description: 用 definePlugin 编写插件代码：处理函数、存储、设置、能力、网络、工具、触发器，以及代码运行所在的沙盒。
section: plugins
order: 4
updated: 2026-12-05
---

插件的运行时是一段 TypeScript 代码，在 Atd 需要插件做事时运行：执行命令、回应智能体的工具调用、在钩子中做出决定、响应触发器，或为插件自己的界面提供数据。本文介绍如何用 `definePlugin` 编写运行时、`atd` 对象为每个函数提供了什么，以及运行时所在沙盒的限制。

运行时代码是最后才该动用的一层。规则、指令或声明式内容能做到的事，就用它们来做（见[插件概览](/zh/docs/plugins)）。你在这里写的每个函数也要在 `plugin.json` 中声明，详见 [plugin.json 清单](/zh/docs/plugin-manifest)。

## 定义运行时

运行时位于 `plugin/runtime/index.ts`，默认导出 `@atd/app-kit/plugin` 中 `definePlugin` 的返回值。构建会把它和它导入的文件打包成 `runtime/index.mjs`，也就是清单中 `runtime.entry` 指向的文件。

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

每个函数的形式都相同：`(input, atd) => result`，可以是同步或异步的。输入和结果都是 JSON。`atd` 是插件的上下文；每次请求时它还带有 `atd.signal`，这是一个 `AbortSignal`，在调用方不再等待时中止：运行停止时（工具）、视图关闭时（视图），或超过时限时。

| 键                    | 内容                                                            | 在 `plugin.json` 中的声明           |
| --------------------- | --------------------------------------------------------------- | ----------------------------------- |
| `onStart(atd)`        | 运行时报告就绪前的准备工作                                      | 无                                  |
| `onStop(atd, reason)` | Atd 停止运行时时的清理工作                                      | 无                                  |
| `hooks`               | 按事件划分的智能体钩子（见[智能体钩子](/zh/docs/plugin-hooks)） | `permissions.hooks` 条目            |
| `tools`               | 智能体调用的工具，按工具名                                      | `contributes.tools[].name`          |
| `commands`            | `runtime` 命令，按函数名                                        | `contributes.commands[].handler.fn` |
| `views`               | 宿主视图的处理函数，按视图名                                    | `contributes.views[].name`          |
| `triggers`            | 触发器函数，按函数名                                            | `contributes.triggers[].fn`         |
| `api`                 | 插件自己的界面调用的函数                                        | 无                                  |

### 启动与停止

- `onStart(atd)` 在每个进程中运行一次，在运行时报告就绪之前。用它做建表之类的准备工作。它抛出异常会导致启动失败；运行时必须在启动后 30 秒内报告就绪，`onStart` 的耗时也计算在内。
- `onStop(atd, reason)` 在 Atd 停止运行时时运行，进程退出前最多有 5 秒。`reason` 是 `idle`、`revision`、`disabled`、`removed`、`trust`、`limits`、`restart`、`user` 或 `service` 之一。
- 设置在 `onStart` 之后才送达，所以不要在其中等待设置（见[设置与密钥](#settings-and-secrets)）。

### 声明每个函数

Atd 会比对运行时注册的内容与 `plugin.json` 声明的内容。如果运行时注册了清单中没有声明的命令、工具、钩子、视图或触发器，就会以 `runtime_registry_mismatch` 启动失败，这样安装审阅始终涵盖实际运行的代码。

反过来的错误会在之后才暴露：声明了但运行时没有提供的函数，每次被调用都会失败。声明了 `tool.before` 钩子却没有对应函数，它要检查的每个工具调用都会被拦截。

一个进程服务插件的所有调用方，请求可能同时进行。

## 身份与存储

- `atd.pluginId` 是插件的 id，`atd.dataDir` 是它唯一可写的目录。插件的所有版本共用这个目录。
- `atd.storage.db` 是 `<dataDir>/app.db` 上的 `node:sqlite` `DatabaseSync`，首次使用时打开。请在 `onStart` 中以幂等方式创建和迁移表，因为新版本会打开同一个数据库。
- `atd.storage.kv` 是一个小型键值存储：`get(key)`、`set(key, value)`、`delete(key)` 和 `keys(prefix?)`。
- `atd.storage.files` 按相对路径存放 `<dataDir>/files` 下的文件：`read`、`readText`、`write`、`delete`、`exists` 和 `list`。路径不能离开这个文件夹，也不能是符号链接。

```ts
const runs = Number(atd.storage.kv.get('runs') ?? 0) + 1;
atd.storage.kv.set('runs', runs);
atd.storage.files.write('last-run.txt', new Date().toISOString());
```

状态要放在存储里，而不是模块变量中：没有任何东西使用的运行时会在 5 分钟后被 Atd 停止，需要时再重新启动。

## 设置与密钥

`atd.settings` 保存插件设置 schema 中各项的值：已存储的值，否则是 schema 中的 `default`。密钥字段（`writeOnly: true`）送达时是从钥匙串读取的真实值。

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

- `settings.get(key)` 读取一项，`settings.current()` 读取全部。
- Atd 在运行时报告就绪后、第一个请求到达处理函数之前推送这些值，之后每次更改都会再次推送。处理函数可以直接读取。
- `onStart` 在第一次推送之前运行。由 `onStart` 在后台启动的代码应改为等待 `settings.ready()`；在 `onStart` 内部等待它，运行时就永远无法报告就绪。
- `settings.onChange(listener)` 跟踪之后的更改，并返回一个取消订阅的函数。

没有默认值的必填设置，在用户填写之前没有值。请检查它，并告诉用户去哪里填写：设置 › 扩展 中插件页面的 **设置** 标签页。

```ts
const token = atd.settings.get('token');
if (typeof token !== 'string' || token === '') {
  throw new Error('Add your API token in the plugin’s Settings tab.');
}
```

## 文本与语言

- `atd.language` 是应用的语言，例如 `en` 或 `zh-CN`。在 Atd 第一次推送之前，它是 `en`。
- `atd.t(key, params)` 在插件的本地化表中查找 `key`：先查该语言，再查其基础语言（`zh-CN` 的基础语言是 `zh`），最后查 `en`。所有表都没有时，返回键本身。`{{name}}` 占位符取自 `params`。

这些表是 `best.atd.locales` 指定的文件夹中的扁平 JSON 文件，每种语言一个。

```json title="plugin/locales/en.json"
{ "notice.filed": "Filed issue {{id}}." }
```

```ts
await atd.notifications.show({ title: atd.t('notice.filed', { id: 142 }) });
```

## 日志与事件

- `atd.log.info`、`atd.log.warn` 和 `atd.log.error` 写入运行时的日志。进程输出到标准输出和标准错误的内容也会写入日志。`atd plugin logs` 读取最近的几行（见 [atd 命令参考](/zh/docs/plugin-cli)）。
- `atd.events.publish(channel, data)` 通过 `channel` 把 `data` 发送给插件已打开的界面。频道名为 1–64 个字母、数字或 `_.:-` 字符，`data` 序列化为 JSON 后最多 4 MiB。没有打开的界面不会保留任何内容。
- `atd.onEvent(listener)` 接收 Atd 推送的内容：设置、语言，以及嵌入式界面每次 `atd.send(data)` 产生的 `{kind: 'surface', surface, data}`。它返回一个取消订阅的函数。

界面如何跟踪频道，见[命令、视图与界面](/zh/docs/plugin-interface)。

## 打开界面

- `atd.views.refresh(view)` 让宿主视图已打开的副本重新加载。
- `atd.views.open(view, { context })` 在面板上方打开插件的一个宿主视图。
- `atd.surfaces.open(surface, { context })` 打开 `overlay`、`window` 或 `panel` 界面。只有 overlay 会收到 `context`，其中可以包含 `text` 和 `subject`。

这两个 `open` 函数都需要在 `permissions.capabilities` 中声明 `ui.open`。它们只在用户启动的本插件命令仍在运行时有效，所以要在该命令的函数返回之前调用。`hotkey` 触发器也算这样的命令。在其他触发器、钩子、视图或后台任务中调用会以 `capability_denied` 失败：插件永远不能自行打开界面。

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

## 能力

插件自身存储之外的一切都要通过 Atd 的能力。每个模块在 `atd` 上都有一个带类型的门面，`atd.capabilities.call(op, input)` 和 `atd.capabilities.stream(op, input)` 可以按 id 调用任意操作。

| 门面                                  | 操作                                                      | 审阅中显示为     |
| ------------------------------------- | --------------------------------------------------------- | ---------------- |
| `atd.ai`                              | `ai.generate`、`ai.stream`                                | 使用 AI          |
| `atd.agent`                           | `agent.run`、`agent.tasks.create`、`agent.tasks.continue` | 运行智能体任务   |
| `atd.memory`                          | `memory.search`、`memory.read`、`memory.write`            | 使用你的记忆     |
| `atd.mcp`                             | `mcp.listTools`、`mcp.callTool`                           | 使用 MCP 工具    |
| `atd.web`                             | `web.search`、`web.fetch`                                 | 搜索和阅读网页   |
| `atd.net`                             | `net.fetch`                                               | 从网络获取内容   |
| `atd.notifications`                   | `notifications.show`                                      | 显示通知         |
| `atd.status`                          | `status.set`                                              | 更新其菜单栏项目 |
| `atd.resources`                       | `resources.read`、`resources.write`                       | 存储自己的数据   |
| `atd.files`                           | `files.pick`、`files.save`                                | 选择文件         |
| `atd.clipboard`                       | `clipboard.read`、`clipboard.write`                       | 使用剪贴板       |
| `atd.selection`                       | `selection.read`                                          | 读取所选文本     |
| `atd.links`                           | `links.open`                                              | 打开链接         |
| `atd.views.open`、`atd.surfaces.open` | `ui.open`                                                 | 打开其视图和窗口 |

`atd.files` 为用户自己的文件显示系统的打开和存储面板，它不是插件的 `storage.files`。

### 声明每个操作

代码调用的每个操作，无论属于哪个级别，都必须在 `permissions.capabilities` 中声明，并附上用户在审阅中看到的用途说明。Atd 会根据这份声明、用户最近一次审阅的内容以及用户的同意来检查每次调用。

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

每个操作都有一个级别，决定了要询问用户什么：

| 审阅中的级别 | 操作                                                                | 用户要做什么                   |
| ------------ | ------------------------------------------------------------------- | ------------------------------ |
| 无需权限     | `status.set`、`ui.open`、`resources.read`、`resources.write`        | 什么都不用做，声明即可         |
| 仅在你操作时 | `files.pick`、`files.save`、`links.open`、`agent.message`（仅界面） | 每次都在面板或提示中亲自操作   |
| 仅询问一次   | 其他所有操作                                                        | 对该模块允许一次，之后可以撤销 |
| 敏感访问     | `clipboard.read`、`selection.read`                                  | 明确允许，之后可以撤销         |

如果某次调用需要用户尚未给出的同意，而当时没有 Atd 窗口可以询问，调用会立即以 `capability_denied` 失败，请求则留在 Atd 中等待用户答复。

### 查询当前 Atd 提供的能力

并不是每个操作都向插件开放，有些操作已经定义但尚未提供：在 Atd 0.13.0 中，`memory.write` 就是其中之一。依赖某个操作之前，先询问正在运行的 Atd。指定模块时，它还会输出每个操作的输入和输出 schema。

```sh
atd plugin capabilities
atd plugin capabilities --module net
```

### 调用失败时

调用失败时会以一个 `Error` 拒绝，其 `code` 说明原因：

- `capability_denied`：操作未声明、是在用户尚未审阅的更新中新增的，或者用户拒绝了、无法询问用户。
- `capability_unavailable`：操作未知、当前 Atd 不提供，或暂时不可用。
- `capability_gone`：调用进行期间，用户撤销了同意，或关闭、移除了插件。
- `payload_too_large`、`timeout` 或 `cancelled`：调用超出了限制、耗时太久，或调用方已经离开。
- 操作自己的错误码，例如输入被操作拒绝时的 `bad_request`，或网络出错时的 `upstream_failed`。

```ts
try {
  await atd.clipboard.write({ text: summary });
} catch (error) {
  const code = error instanceof Error && 'code' in error ? error.code : '';
  atd.log.warn(`Copying failed (${String(code)}).`);
  throw error;
}
```

## 网络

运行时没有自己的网络：全局 `fetch` 会失败，错误信息会指向 `atd.net.fetch`。`atd.net.fetch` 是唯一的出口，而且只能访问 `net.fetch` 声明中列出的主机。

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

- **主机。** `hosts` 的每一项是一个主机名，或用 `*.example.com` 表示它的子域名（不含 `example.com` 本身），或用 `*` 表示任意主机，审阅中会显示为任意网站。只有在地址由用户提供时才使用 `*`。
- **响应。** 响应为 `{url, status, headers, bodyBase64}`，其中 `url` 是最终的 URL。400 及以上的状态码是正常响应，不会抛出异常。
- **限制。** URL 必须是 `http` 或 `https`，最长 2048 个字符。请求体和响应体各自最多 2 MiB，一个请求最多 64 个请求头。GET 和 HEAD 不发送请求体。
- **发送的内容。** 请求不携带 Cookie 或已存储的凭据，只有你设置的请求头。`host`、`content-length` 等传输层请求头会被拒绝，带用户名或密码的 URL 也会被拒绝。
- **重定向。** Atd 最多跟随 5 次，每个目标都必须是你声明过的主机。重定向到其他源时会去掉 `authorization` 和 `cookie`。只能访问公网地址。

## 工具

工具是智能体可以调用的函数。在 `contributes.tools` 中声明它，并在 `tools` 中用同一个名字实现它。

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

- **名称。** 模型看到的工具名是 `plugin__<plugin>__<tool>`，最多 64 个字符。插件 id 含有 `.` 或 `-` 等字符时，会保留可读的部分并加上一段短哈希。`description`（最多 4000 个字符）是模型对这个工具的全部了解，所以要写清它做什么、返回什么。
- **`parameters`。** 一个 JSON Schema 对象，或插件中某个 schema 文件的路径。函数运行前，Atd 会用它检查每次调用的输入。
- **批准。** 每次调用在到达你的函数之前，都要按任务的权限级别经过用户批准。
- **返回值。** 返回 `{content, isError?}`。`content` 最多 64 个部分，每个部分是 `{type: 'text', text}` 或 `{type: 'image', data, mimeType}`，其中 `data` 为 base64。`isError: true` 报告一次模型会当作失败来理解的结果。其他返回值或抛出异常，都会让调用失败，错误信息中会注明你的插件。
- **`renderer`。** 可选，指定一个绘制这些调用的 `toolRenderer` 界面（见[命令、视图与界面](/zh/docs/plugin-interface)）。
- **何时生效。** 工具会加入插件开启之后开始的运行。

## 触发器

触发器在没有对话的情况下运行一个函数。每个触发器都是 `{name, title?, fn, kind, …}`，用户可以在插件页面上逐个关闭。

| `kind`     | 对应字段                                                          | 函数收到的输入                                                         |
| ---------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `schedule` | `schedule`：一个自动化计划，可在其 `kind` 旁加上可选的 `timezone` | `{on: 'schedule', scheduledFor}`                                       |
| `hotkey`   | `shortcut`：一个快捷键，例如 `CommandOrControl+Shift+K`           | `{on: 'hotkey'}`                                                       |
| `fileOpen` | `types`：1 到 32 个统一类型标识符，例如 `public.image`            | `{on: 'fileOpen', files}`                                              |
| `event`    | `event`                                                           | 无：Atd 目前不向插件提供事件，所以它永远不会运行，插件页面会提示这一点 |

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

- **`schedule`。** 计划的类型与自动化相同，例如 `daily`、`weekly`、`interval` 或 `cron`。没有 `timezone` 时按这台 Mac 的时区计算，间隔至少 15 分钟。Mac 休眠期间错过的时刻会被跳过，不会补跑；上一次运行尚未结束时到来的时刻会被拒绝。计划触发器只在 Atd 运行时运行。
- **`hotkey`。** Atd 会把这个触发器列为一个命令。它的 `shortcut` 只是建议，用户可以在 设置 › 命令 中采用或不用。
- **`fileOpen`。** 对于声明类型的附件，输入框会提供 **发送到** 加插件名的选项。函数收到这些文件的副本，形式是只有本插件可以读取的资源引用（`{id, name, size, mime, …}`），用 `resources.read` 读取。Atd 会把常见的类型标识符映射为媒体类型，无法映射的会单独提示。

命令或触发器函数最多可以运行 10 分钟，之后调用方不再等待。

## 命令与 api

`runtime` 命令的函数收到 `{text, args, selection, subject?}`：

- `text` 是用户在命令后输入的内容，`args` 是参数值。
- `selection` 是调用位置交给它的文本：在其他应用或回答中选中的文本、在截图中选取的文本、一轮对话的回答，或用户的消息。其他位置为空。
- 从某个对话的菜单（`itemMenu:session`）运行命令时，`subject` 指明该对话。

函数的返回值不会在任何地方显示。请通过 `notifications.show`（`{title, body?, tag?}`，`tag` 相同的通知会替换你之前的通知）、用 `status.set` 更新菜单栏项目，或刷新视图来报告结果。

`api` 函数为插件自己的界面服务。嵌入式界面用 `atd.call(name, input)` 调用，`window` 或 `panel` 页面则通过 `@atd/app-kit/client` 的 `api` 调用。函数名须符合 `[A-Za-z_][A-Za-z0-9_]*`，输入和结果都是 JSON，单次调用最多 4 MiB。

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

## 沙盒及其限制

### 运行时何时运行

- 当有东西需要运行时，Atd 会把它作为沙盒中的 Node 进程启动：命令、运行中的工具调用或钩子、视图、界面或触发器。运行开始时，Atd 会预热声明了钩子或工具的运行时。
- 没有任何东西使用的运行时会在 5 分钟后停止，需要时再重新启动。
- `best.atd.runtime` 中的 `"resident": true` 请求让运行时随 Atd 一直运行，使触发器和菜单栏项目立即响应。只有用户在插件页面上打开 **在后台保持运行** 后它才生效，所以只在触发器或状态项目确实需要时才请求。
- 一次运行使用的是运行开始时的插件版本，所以新旧两个版本可能会同时运行一段时间。

### 沙盒允许什么

- **网络。** 没有自己的网络，通过 `atd.net.fetch` 访问声明的主机。
- **文件。** 只能写入 `atd.dataDir`。在你的个人文件夹中，只能读取它自己的代码和数据目录。
- **进程。** 不能启动其他程序。
- **消息。** 单个请求、响应或发布的事件最多 4 MiB。

### 资源限制

- V8 堆上限为 256 MiB。
- 内存超过 768 MB 持续约 30 秒，或占用单核 80% 以上持续约 1 分钟，运行时就会被停止。插件页面会先发出警告。
- 策略钩子有各自 1 到 3 秒的时限（见[智能体钩子](/zh/docs/plugin-hooks)），宿主视图的调用在 30 秒后放弃。

### 失败

崩溃、启动失败、因超出限制被停止或注册不匹配，都算作一次失败。1 分钟内失败 3 次，运行时就会保持停止，它的工具和钩子也随之暂停，直到发生以下任一情况：

- 用户在插件页面上选择 **再次启动**；
- 发布了新版本；
- 你运行 `atd plugin reload`；
- Atd 重新启动。

`atd plugin status` 和 `atd plugin logs` 会显示原因和日志的最后几行。

### 信任

对于从本地文件夹安装或由 Atd 智能体构建的插件，用户可以在插件页面上选择 **信任此插件**，让它在沙盒外运行：在代码更改之前，它会以用户自己的权限运行。从 Git、npm 或插件市场安装的插件无法开启信任。不要编写依赖信任的代码。唯一的例外是 `context.rewrite` 钩子，它只在受信任的运行时中运行。

## 导入与构建

运行时可以导入：

- `@atd/app-kit/plugin`；
- `node:` 内置模块；
- 插件自己的文件，使用带 `.ts` 扩展名的相对路径，包括 `shared/` 中的文件。

插件不能使用 npm 包：其他任何导入都会让构建以 `import_not_allowed` 失败。构建会把除 `node:` 内置模块以外的所有内容内联到一个 ESM 文件 `runtime/index.mjs` 中。

```ts title="plugin/runtime/index.ts"
import path from 'node:path';
import { definePlugin, type PluginAtd } from '@atd/app-kit/plugin';
import { parsePaths } from './paths.ts';
```

类型请用 `import type` 导入，或在花括号内加 `type`。类型检查是严格模式，覆盖 `runtime/`、`surfaces/` 和 `shared/`。它会报告错误，但不会阻止构建；`atd plugin check` 会在构建时一并运行它。
