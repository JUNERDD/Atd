---
title: plugin.json 清单
description: plugin.json 及其 best.atd 扩展的参考：顶层字段、各类声明式部件、权限、限制与本地化。
section: plugins
order: 3
updated: 2026-12-05
---

`plugin.json` 说明你的插件是什么、为 Atd 添加什么、可以做什么。手写清单，或想弄清某个部件为何被跳过时，请查阅本页。

很多部件完全不需要代码。指令、规则、提示词命令、设置、自动化、预设、本地化、技能和 MCP 服务器都是数据，由 Atd 自己应用；只由它们组成的插件不需要构建工具，也不申请任何权限。调用代码的部件，例如运行时命令、工具、触发器或钩子，还需要运行时代码，详见[运行时代码与能力](/zh/docs/plugin-runtime)。

本页描述 Atd 0.13.0，其插件 API 版本为 `1.0.0`。

## 完整示例

下面这个插件让智能体遵守团队约定。它没有运行时代码：

```text
plugin/
  plugin.json
  instructions/issue-ids.md
  prompts/triage.md
```

```json title="plugin/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "team-conventions",
  "version": "0.1.0",
  "description": "Keeps the agent to the team's Git and issue conventions.",
  "license": "MIT",
  "extensions": {
    "best.atd": {
      "engines": { "atd": "^1.0.0" },
      "contributes": {
        "instructions": [
          {
            "name": "issue-ids",
            "file": "instructions/issue-ids.md",
            "description": "How issue ids are written."
          }
        ],
        "rules": [
          {
            "name": "force-push",
            "tool": "bash",
            "match": { "command": "\\bgit\\s+push\\b.*\\s(--force|-f)\\b" },
            "effect": "ask",
            "reason": "A force push rewrites history that others may share."
          }
        ],
        "commands": [
          {
            "name": "triage",
            "title": "Triage issues",
            "description": "Sorts the issues opened since a time you give.",
            "argumentHint": "[since when]",
            "handler": { "kind": "prompt", "file": "prompts/triage.md" }
          }
        ],
        "automations": [
          {
            "name": "monday-triage",
            "title": "Monday triage",
            "trigger": {
              "kind": "schedule",
              "schedule": { "kind": "weekly", "days": [1], "time": "09:00" }
            },
            "action": {
              "kind": "command",
              "command": "triage",
              "input": "last week"
            }
          }
        ]
      }
    }
  }
}
```

```text title="plugin/instructions/issue-ids.md"
Write issue ids as the project key, a dash and the number, such as
ABC-123. Start the subject of every commit that closes an issue with
its id.
```

```text title="plugin/prompts/triage.md"
List the open issues of this repository created since $@ with
`gh issue list`. Sort them by urgency, most urgent first, and give
each one a line saying why. Do not change any issue.
```

安装并开启后，它会为每次运行添加一条指令、一条在强制推送前询问你的规则、一个 Triage issues 命令，以及一个等你设置好的周一自动化。推送前先用 `atd plugin check` 检查它（见 [check 与 build](/zh/docs/plugin-cli#check-and-build)）。

## 文件位置

插件的源文件都在一个文件夹里；在 `atd plugin init` 创建的项目中，这个文件夹是 `plugin/`：

```text
plugin/
  plugin.json             the manifest
  runtime/index.ts        runtime code, built to runtime/index.mjs
  runtime/*.ts            more runtime modules
  surfaces/<name>/        a surface: index.html and its sources
  shared/                 code the runtime and the surfaces both import
  skills/<name>/SKILL.md  skills
  mcp.json                MCP servers
  locales/<lang>.json     translations
  best.atd/               larger files of the extension, such as themes
```

- `plugin.json` 中的每个路径都相对于 `plugin/`，且不能指向文件夹之外。部件引用的文件必须是文件夹内的普通文件。
- 构建时，`runtime/` 和 `surfaces/` 会被构建产物替换，其余内容按原样复制。
- 名为 `source` 的顶层文件夹是保留的。
- 你自己的工具文件，例如 `package.json`、lint 配置或测试，请放在 `plugin/` 之外（见[项目结构](/zh/docs/plugin-cli#the-project)）。

## 顶层字段

| 字段                     | 规则                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `$schema`                | `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`。其他 `1.x.y` 版本会带警告加载；其他任何值都会使插件无法加载。 |
| `name`                   | 插件的 id：1 到 64 个字符，只能使用 `a-z`、`0-9`、`.` 和 `-`，以字母或数字开头和结尾，不能包含 `--` 或 `..`。               |
| `version`                | 不超过 256 个字符的字符串。                                                                                                 |
| `description`            | 不超过 4000 个字符。                                                                                                        |
| `homepage`、`repository` | 不超过 2048 个字符的字符串。                                                                                                |
| `license`                | 不超过 256 个字符。                                                                                                         |
| `author`                 | 一个对象，包含 `name`，可选 `email` 和 `url`。                                                                              |
| `keywords`               | 字符串数组。超过 128 个字符的条目会被丢弃，最多保留 64 个。                                                                 |
| `extensions`             | 包含 `best.atd`，即所有 Atd 专属的内容。                                                                                    |

Atd 会在插件页面上显示这些元数据。元数据字段类型错误或超出限制，会使插件无法加载。其他顶层字段（例如 `displayName`）会被报告并忽略。

### 插件名称

- 它不能与从其他来源安装的插件重名，推送这样的插件会被拒绝（见[被拒绝的推送](/zh/docs/plugin-cli#refused-pushes)）。
- `app-` 后跟十个小写字母或数字形式的名称属于用户应用。
- 插件有人使用后请保持名称不变：换了名称的构建就是另一个插件。

### Atd 读取的内容

- 在 Agent Plugins 格式中，Atd 读取 `best.atd` 扩展、`skills/` 和 `mcp.json`。
- `extensions` 中的其他条目会被记录并忽略，以其他扩展命名的顶层文件夹（例如 `com.example/`）也一样。
- 其他插件格式中的子代理、钩子脚本和命令文件夹不属于这一格式。想了解 Atd 如何导入 Claude Code 插件、pi 软件包和独立 Agent Skill，见[兼容的外部格式](/zh/docs/plugin-publishing#compatible-external-formats)。

## best.atd 扩展

```json
"best.atd": {
  "engines": { "atd": "^1.0.0" },
  "runtime": { "entry": "runtime/index.mjs" },
  "permissions": { "capabilities": [], "hooks": [] },
  "contributes": {},
  "locales": "locales"
}
```

每一部分都是可选的。Atd 逐条检查：有问题的条目会被跳过并给出诊断，插件的其余部分照常加载。未知字段会被报告并忽略。

### 引擎版本范围

`engines.atd` 是一个 semver 范围，用来与 Atd 的插件 API 版本比较；Atd 0.13.0 中该版本为 `1.0.0`。请写 `^1.0.0`，`atd plugin init` 也是这样写的。范围不匹配或不是有效范围时，插件无法开启。没有 `engines.atd` 的插件视为兼容。

### 运行时

- 只有插件包含运行时代码时才需要 `runtime`。在用 `atd plugin` 构建的项目中，`entry` 必须是 `runtime/index.mjs`，即构建从 `runtime/index.ts` 生成的文件。
- 不要写 `activation`。运行时会在需要时启动，每次运行还会预热带有工具或钩子的运行时，让它们及时响应。`"activation": ["onRun"]` 会在任何运行开始时都预热它。Atd 0.13.0 也接受 `onCommand`、`onView`、`onSurface` 和 `onTrigger`，但它们不起任何作用。
- `"resident": true` 请求让运行时随 Atd 一直运行，使触发器和菜单栏项目能立即响应。只有用户在插件页面上打开“在后台保持运行”后它才生效。只在触发器或状态项确实需要时才申请。

### 部件

`contributes` 包含各个部件。每个键都是条目列表，只有 `settings` 和 `layout` 是单个对象。

| 键             | 添加的内容                   | 需要的代码                   | 详见                                          |
| -------------- | ---------------------------- | ---------------------------- | --------------------------------------------- |
| `instructions` | 智能体系统提示词中的文本     | 无                           | [指令](#instructions)                         |
| `rules`        | 针对智能体工具调用的固定策略 | 无                           | [规则](#rules)                                |
| `commands`     | 用户运行的命令               | `runtime` 处理方式需要运行时 | [命令](#commands)                             |
| `settings`     | 插件页面上的设置表单         | 无                           | [设置](#settings)                             |
| `automations`  | 由用户设置的自动化           | 无                           | [自动化](#automations)                        |
| `presets`      | 插件页面上显示的预设         | 无                           | [预设](#presets)                              |
| `statusItems`  | 菜单栏项目                   | 无                           | [命令、视图与界面](/zh/docs/plugin-interface) |
| `layout`       | 隐藏或重排内置条目           | 无                           | [命令、视图与界面](/zh/docs/plugin-interface) |
| `themes`       | 颜色主题                     | 无                           | [命令、视图与界面](/zh/docs/plugin-interface) |
| `views`        | Atd 根据数据绘制的宿主视图   | 运行时                       | [命令、视图与界面](/zh/docs/plugin-interface) |
| `surfaces`     | 插件自己的 HTML 页面         | 沙盒页面中的脚本             | [命令、视图与界面](/zh/docs/plugin-interface) |
| `tools`        | 智能体可调用的工具           | 运行时                       | [运行时代码与能力](/zh/docs/plugin-runtime)   |
| `triggers`     | 快捷键、定时、事件和文件打开 | 运行时                       | [运行时代码与能力](/zh/docs/plugin-runtime)   |

技能和 MCP 服务器位于 `plugin.json` 旁边，不在扩展之内（见[技能与 MCP 服务器](#skills-and-mcp-servers)）。

## 名称与限制

- 每个部件都有一个 `name`：1 到 128 个字母、数字、`_` 或 `-`，以字母或数字开头，在同类部件中唯一。Atd 将其显示为 `<plugin>:<name>`，例如 `team-conventions:triage`。
- 函数名（`fn`）是不超过 128 个字符的 JavaScript 标识符。
- 标题、描述、用途和理由为 1 到 4000 个字符，也可以是 `%key%` 引用（见[本地化](#locales)）。
- 一个插件最多包含 1000 个部件。
- 插件没有运行时时，调用代码的部件（钩子、工具、触发器，或使用 `runtime` 处理方式的命令）会被跳过。
- 每个问题都会在构建报告中成为一条诊断，只有出问题的部件会被跳过。

## 指令

```json
"instructions": [
  {
    "name": "issue-ids",
    "file": "instructions/issue-ids.md",
    "description": "How issue ids are written."
  }
]
```

- 插件开启期间，文件内容会以插件名为标题加入每次运行的智能体系统提示词。
- 它引导智能体，但不会授予任何工具或批准，也不会凌驾于用户之上。
- 一个文件最多 32768 个字符。空文件会被跳过，超长的文件也会。
- 每次运行中，一个插件的指令最多保留 8 KiB（UTF-8 下 8192 字节），其余部分会被截断并附上说明。
- 智能体只在部分任务中需要的知识，应该写成技能。

## 规则

```json
"rules": [
  {
    "name": "force-push",
    "tool": "bash",
    "match": { "command": "\\bgit\\s+push\\b.*\\s(--force|-f)\\b" },
    "effect": "ask",
    "reason": "A force push rewrites history that others may share."
  }
]
```

规则是针对智能体工具调用的固定策略，执行时不运行任何代码。

| 字段     | 规则                                                                                                                                          |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `tool`   | 模型看到的工具名称，例如 `bash`、`write`、`edit`、`read` 或某个 MCP 工具的名称。                                                              |
| `match`  | 把输入字段映射到不带标志的 JavaScript 正则表达式：最多 16 个字段，键不超过 128 个字符，表达式不超过 1024 个字符。带点的键可以访问嵌套的输入。 |
| `effect` | `block`、`ask` 或 `allow`。                                                                                                                   |
| `reason` | 规则阻止或询问时用户看到的说明。                                                                                                              |

Atd 如何应用规则：

- `match` 中的每个表达式都必须匹配。缺失或不是字符串的字段不匹配任何内容；空的 `match` 匹配该工具的每次调用。
- 在所有插件中，由最严格的匹配规则决定：先 `block`，再 `ask`，最后 `allow`。如果用户的权限设置会询问或拒绝某次调用，`allow` 不会批准它。
- `ask` 会在调用执行前询问用户。在无人值守的运行中，答案是拒绝；对于从不请求确认的工具，`ask` 会直接阻止调用。
- 表达式不是有效的正则表达式时，该规则会被跳过。
- 每条规则在每次调用中有 50 毫秒，每个字段只匹配前 65536 个字符。表达式超时时，`block` 或 `ask` 规则仍会生效，`allow` 规则则不会；插件页面会报告这次超时。

如果判断依赖设置或数据，请改用 `tool.before` 钩子（见[智能体钩子](/zh/docs/plugin-hooks)）。

## 命令

```json
"commands": [
  {
    "name": "file-issue",
    "title": "File an issue",
    "description": "Files an issue for what you describe.",
    "argumentHint": "<what is wrong>",
    "symbol": "exclamationmark.bubble",
    "handler": { "kind": "prompt", "file": "prompts/file-issue.md" },
    "placements": ["slash"],
    "suggestedShortcut": "CommandOrControl+Shift+I"
  }
]
```

每个已启用的命令都会列在“设置 › 命令”中。`placements` 可以把它放到更多位置（见[命令、视图与界面](/zh/docs/plugin-interface)）。

### 处理方式

`handler` 决定运行命令时做什么：

| `kind`    | 字段                                       | 运行时的效果                                                                                           |
| --------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `prompt`  | `template` 或 `file`，二者必须且只能有一个 | 用该提示词开始一次运行。                                                                               |
| `runtime` | `fn`                                       | 调用运行时中的 `commands.<fn>`。它不会打开对话，也不显示结果，因此函数要通过通知、状态项或视图来反馈。 |
| `view`    | `view`                                     | 打开插件的某个宿主视图。                                                                               |
| `surface` | `surface`                                  | 打开插件的某个 `window`、`panel` 或 `overlay` 界面。                                                   |

提示词可以直接写在 `template` 中，也可以写在 `file` 指定的文本文件中：

- `$@` 或 `$ARGUMENTS` 代表命令运行时收到的文本。
- `$1`、`$2`……各自成为命令的一个独立文本参数，`${1:-text}` 可以为参数设置默认值。
- 转换后的提示词最多 20000 个字符，且不能包含 `{{`，否则命令会被跳过。
- 用户不能编辑插件提供的提示词命令，但可以用“复制到个人”得到一份副本再修改。

### 其他命令字段

| 字段                | 规则                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `title`             | 用户看到的名称。                                                                                         |
| `description`       | 不超过 4000 个字符。                                                                                     |
| `argumentHint`      | 不超过 512 个字符，例如 `[since when]`。                                                                 |
| `symbol`            | 用于菜单栏等原生位置的 SF Symbol 名称。macOS 中不存在的符号会被 Atd 丢弃，请选择 macOS 15 中已有的符号。 |
| `icon`              | 插件中一个小 SVG 文件的路径。路径不以 `.svg` 结尾时，命令会被跳过。                                      |
| `placements`        | 命令还会出现在哪些位置，最多 16 个。                                                                     |
| `suggestedShortcut` | 快捷键，例如 `CommandOrControl+Shift+I`。是否采用由用户在“设置 › 命令”中决定。                           |

完整名称 `<plugin>:<name>` 超过 120 个字符的命令会被跳过。

## 设置

```json
"settings": { "schema": "settings.schema.json" }
```

该文件是一个 JSON Schema 对象。插件页面会在“设置”标签页中把它的顶层 `properties` 显示为表单：

```json title="plugin/settings.schema.json"
{
  "type": "object",
  "properties": {
    "token": { "type": "string", "title": "API token", "writeOnly": true },
    "project": {
      "type": "string",
      "title": "Project key",
      "pattern": "^[A-Z]{2,10}$",
      "examples": ["ABC"]
    },
    "limit": {
      "type": "integer",
      "title": "Issues per triage",
      "minimum": 1,
      "maximum": 50,
      "default": 20
    },
    "order": {
      "type": "string",
      "title": "Sort by",
      "oneOf": [
        { "const": "urgency", "title": "Urgency" },
        { "const": "updated", "title": "Last updated" }
      ],
      "default": "urgency"
    }
  },
  "required": ["token", "project"]
}
```

Atd 可以编辑以下属性，属性键需匹配 `^[A-Za-z_][A-Za-z0-9_]*$`，且不超过 128 个字符：

- `boolean`、`string`、`number` 和 `integer` 属性，可带 `title`、`description`、`default` 以及该类型自身的限制，例如 `pattern` 或 `minimum`；
- 选项：`enum`，或由 `{ "const": …, "title": … }` 组成的 `oneOf`；
- 密钥：带 `"writeOnly": true` 的 `string`。

值的处理方式：

- Atd 用属性自身的 schema（JSON Schema 2020-12）检查每个值。字符串值最多 65536 个字符。
- `examples` 的第一项会作为输入框的占位文字。不符合自身 schema 的 `default` 不会被采用。
- 其他属性，包括用在选项或非字符串上的 `writeOnly`，会在页面上标为不受支持，运行时得到的是它的 `default`。
- `required` 列出插件离不开的键。必填属性没有值时，会显示为一条诊断，直到用户填写为止，因此代码必须检查它。
- 运行时收到已保存的值，没有时收到默认值（见[运行时代码与能力](/zh/docs/plugin-runtime)）。

> [!WARNING]
> 每个令牌、密码或密钥都要标记 `writeOnly`。Atd 把密钥保存在钥匙串中，只显示它是否已设置，并把值交给运行时。没有 `writeOnly` 的 `string` 会像其他设置一样保存和显示。

## 自动化

```json
"automations": [
  {
    "name": "monday-triage",
    "title": "Monday triage",
    "trigger": {
      "kind": "schedule",
      "schedule": { "kind": "weekly", "days": [1], "time": "09:00" },
      "timezone": "Europe/Berlin"
    },
    "action": { "kind": "command", "command": "triage", "input": "last week" }
  }
]
```

插件只是提出自动化，是否运行由用户决定：

- 每个自动化到来时都处于“需要配置”状态。用户选择它在无人值守时可以做什么，保存后再开启。
- 用户不能删除它，但可以关闭它，或复制一份再修改。
- 所有插件加起来最多提供 100 个自动化。

如果要在没有对话的情况下按计划运行代码，请改用运行时中的定时触发器（见[运行时代码与能力](/zh/docs/plugin-runtime)）。

### 触发器

`trigger` 是 `schedule` 或 `idle` 触发器。两者都可以带一个 IANA `timezone`，例如 `Europe/Berlin`；不带时使用这台 Mac 的时区。`schedule` 有以下几种：

| `kind`     | 字段           | 规则                                                           |
| ---------- | -------------- | -------------------------------------------------------------- |
| `once`     | `at`           | 带时区偏移的 ISO 8601 时间，例如 `2026-12-24T09:00:00+01:00`。 |
| `interval` | `everyMinutes` | 15 到 10080，从上次运行或开启时开始计算。                      |
| `daily`    | `time`         | `HH:MM`，24 小时制。                                           |
| `weekly`   | `days`、`time` | 1 到 7 个不重复的日子，从 `0`（周日）到 `6`。                  |
| `monthly`  | `day`、`time`  | `1` 到 `28`，或 `"last"`。                                     |
| `cron`     | `expression`   | 五个字段，9 到 120 个字符，触发间隔不短于 15 分钟。            |

`idle` 触发器，例如 `{ "kind": "idle", "idleMinutes": 30 }`，接受 5 到 120 的 `idleMinutes`。它每天最多触发一次：在 Mac 第一次连续这么久没有输入、且用户没有任务在运行时触发。文件夹触发器和跟随其他自动化的触发器不对插件开放。

### 动作

- `{ "kind": "prompt", "prompt": "…" }` 用该提示词开始一次运行。
- `{ "kind": "command", "command": "…", "input": "…" }` 运行插件自己的某个提示词命令，`input` 作为它的文本。运行时、视图和界面命令不能用于自动化。
- 两种动作的文本都不超过 20000 个字符。

## 预设

`presets` 列出形如 `{name, title?, description?, model?: {role?, id?}, thinking?}` 的预设。Atd 0.13.0 只在插件页面上以只读方式显示它们，不会用它们运行任何东西，因此不要用预设来实现功能。

## 本地化

`best.atd` 中的任何标题、描述、用途或理由都可以写成 `%key%` 引用，而不是直接写文本。Atd 会按应用的语言解析它：

```json title="plugin/plugin.json (part)"
"best.atd": {
  "locales": "locales",
  "contributes": {
    "commands": [
      {
        "name": "triage",
        "title": "%triage.title%",
        "handler": { "kind": "prompt", "file": "prompts/triage.md" }
      }
    ]
  }
}
```

```json title="plugin/locales/en.json"
{ "triage.title": "Triage issues" }
```

```json title="plugin/locales/zh-CN.json"
{ "triage.title": "整理问题" }
```

- `locales` 指定存放扁平 JSON 表的文件夹，每种语言标签一个文件。最多 64 种语言，每张表最多 2000 个键，键不超过 128 个字符，值不超过 4000 个字符。
- Atd 先在应用语言（`zh-CN`）中查找键，再查基础语言（`zh`），最后查 `en`。请把每个键都写进 `en.json`：缺少 `en` 表或某个键时会给出警告，引用会按原样显示。
- 可以本地化的内容：命令的标题和描述、指令的描述、规则的理由，主题、界面、自动化、触发器、状态项和工具的标题，视图和预设的标题和描述，能力的用途，以及设置 schema 中的标题和描述（包括 `oneOf` 的标题）。
- 运行时用 `atd.t(key, params)` 读取同样的表。
- 如果你的用户只使用一种语言，直接写文本即可。

## 技能与 MCP 服务器

这两者属于 Agent Plugins 格式本身，放在 `plugin.json` 旁边。

每个 `skills/<folder>/SKILL.md` 都会成为名为 `<plugin>:<skill>` 的技能。它的 frontmatter 必须有 `description`，`name` 默认为文件夹名。

MCP 服务器写在 `mcp.json` 中：

```json title="plugin/mcp.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "docs": {
      "type": "streamable-http",
      "url": "https://mcp.example.com/mcp"
    },
    "local": {
      "type": "stdio",
      "command": "uvx",
      "args": ["some-server"],
      "cwd": "${PLUGIN_DATA}"
    }
  }
}
```

- `type` 为 `stdio`、`streamable-http` 或 `sse`。使用其他 `$schema` 会得到警告。
- `stdio` 服务器接受 `command`、`args`、`env` 和 `cwd`。`command` 是可执行文件名或插件内以 `./` 开头的路径，绝不是一行 shell 命令；`cwd` 以 `./`、`${PLUGIN_ROOT}` 或 `${PLUGIN_DATA}` 开头。
- Atd 会在 `args`、`env` 的值和 `cwd` 中替换 `${PLUGIN_ROOT}`（已安装插件的文件夹）和 `${PLUGIN_DATA}`（插件保存持久数据的文件夹）。`env` 不能设置这两个变量。
- 远程服务器接受 `url` 和 `headers`。`url` 必须是 `https`，或指向本机的 `http`，且不能包含凭据或片段。
- 安装审阅会列出每个服务器；本地服务器在启动前还需要用户批准。

## 权限

`permissions` 声明插件的代码可以做什么。用户在安装前审阅它，新版本申请更多权限时还会再次审阅。

```json
"permissions": {
  "capabilities": [
    {
      "op": "notifications.show",
      "purpose": "Shows the result when a triage finishes."
    },
    {
      "op": "net.fetch",
      "hosts": ["api.example.com"],
      "purpose": "Reads open issues from your tracker."
    }
  ],
  "hooks": [{ "event": "tool.before", "mode": "policy" }]
}
```

### 能力

- 运行时或界面调用的每个能力操作都要声明一条 `{op, purpose}`，无论它属于哪个级别。调用未声明的操作会被拒绝。
- `purpose` 是一句平实的话，用户会在审阅和授权时看到。
- 同一个操作声明两次时，保留第一条。
- 想知道你的 Atd 提供哪些操作，以及它们的级别和限制，请运行 `atd plugin capabilities`（见 [slots 与 capabilities](/zh/docs/plugin-cli#slots-and-capabilities)）。

级别决定何时询问用户：

| 级别        | 何时询问用户                              |
| ----------- | ----------------------------------------- |
| `open`      | 从不询问。                                |
| `grant`     | 每个插件的每个模块询问一次。              |
| `gesture`   | 操作由用户自己在 Atd 的面板或提示中触发。 |
| `sensitive` | 需要明确授权，并显示可见的指示。          |

### 网络主机

- 沙盒中的运行时不能直接联网。`atd.net.fetch` 只能访问 `net.fetch` 声明的主机，全局 `fetch` 会失败。
- `net.fetch` 必须带 `hosts`，其他操作都不接受它。它包含 1 到 64 项。
- 每一项是小写主机名，例如 `api.example.com`；`*.example.com` 表示它的子域名，`*` 表示任何主机。审阅中会把 `*` 显示为任何主机，因此只在由用户提供地址时才使用它。

### 钩子

`permissions.hooks` 列出运行时响应的智能体钩子，每项为 `{event, mode}`：

- `mode` 为 `policy` 或 `observe`。
- `priority`（可选，-100 到 100，默认 0）决定同一事件上钩子的顺序，值越大越先运行。
- `scopes`（可选）指定它适用的运行类型：`parent`、`subagent` 和 `codemode`。
- `volatile` 只适用于 `prompt.compose`。
- 一个插件对同一事件和模式只能挂一个钩子，钩子需要运行时。

事件和钩子的应答见[智能体钩子](/zh/docs/plugin-hooks)。

## 在你自己的文件夹中开发

Atd 从一个包含构建产物的文件夹安装插件。这个文件夹可以用 `atd plugin` 生成，也可以用你自己的工具生成。

### 用 atd plugin 构建

- `atd plugin init` 创建项目：源文件在 `plugin/`，命令自己的状态在 `.atd/`，后者不要提交。
- `atd plugin check` 和 `atd plugin build` 会报告被拒绝的文件、类型错误、清单诊断，以及审阅将列出的内容。
- `atd plugin push` 构建到 `.atd/build`，并把这个文件夹交给 Atd。第一次推送时，Atd 打开安装审阅，由用户在那里安装并开启插件；之后的推送会重新安装它。

每个命令的说明见 [atd 命令参考](/zh/docs/plugin-cli)，完整走一遍流程请看[构建第一个插件](/zh/docs/plugin-quickstart)。

### 已构建好的文件夹

在“设置 › 扩展 › 添加 › 安装插件”中安装该文件夹，审阅后开启。之后插件页面会显示“开发”卡片，其中有“跟随源文件夹”和“立即重新安装”：

- 打开“跟随源文件夹”后，文件夹中的文件一有变化，Atd 就会重新安装插件，然后重新加载它的运行时和视图。
- 重新安装失败时，正在运行的版本会保留。
- 申请更多权限的变更会等待用户审阅。

Atd 不会构建这样的文件夹：运行时入口和界面的构建产物必须已经在里面。Atd 复制文件夹时不包含 `node_modules`，也从不安装 npm 依赖。要通过 Git、npm 或官方市场分发构建好的插件包，见[安装、分享与发布插件](/zh/docs/plugin-publishing)。

### 用你自己的工具构建代码

插件 SDK 目前还没有公开的软件包：`atd plugin` 使用 Atd 自带的 SDK 构建。用你自己的工具构建的运行时代码必须遵守以下规则：

- `runtime.entry` 指定的文件是一个 ES 模块，所有依赖都打包在内。只有 `node:` 内置模块保持外部引用。
- 它的默认导出是插件定义，并带有 `definePlugin` 设置的标记。没有这个标记，运行时会拒绝启动。
- 它提供的每个函数都必须在 `plugin.json` 中声明。

```js title="plugin/runtime/index.mjs"
const plugin = {
  commands: {
    async sayHello(input, atd) {
      /* … */
    },
  },
};
Object.defineProperty(plugin, Symbol.for('atd.definePlugin'), {
  value: true,
});
export default plugin;
```

处理函数的形式、沙盒及其限制见[运行时代码与能力](/zh/docs/plugin-runtime)。
