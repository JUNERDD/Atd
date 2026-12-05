---
title: atd 命令参考
description: atd plugin 的全部命令：参数、JSON 输出与退出码，以及 atd 如何找到并连接你运行的 Atd。
section: plugins
order: 7
updated: 2026-12-05
---

`atd` 是在 Atd 之外构建 Atd 插件的命令行工具，可以在你的编辑器、终端或编程智能体中使用。它执行与 Atd 自带智能体相同的暂存、类型检查、构建和审阅摘要，然后把结果交给 Atd。它从不安装、开启、审阅、授权或信任任何东西：这些都由用户在 Atd 中完成。

从 0.13.0 起，每个 Atd 应用都自带 `atd`。想完整走一遍流程，请从[构建第一个插件](/zh/docs/plugin-quickstart)开始。

## 找到 atd

`atd` 位于应用包内：

```sh
/Applications/Atd.app/Contents/Resources/bin/atd --version
```

要把它加入 `PATH`，创建一个链接即可。`atd` 会沿着链接找回它所属的应用：

```sh
ln -s "/Applications/Atd.app/Contents/Resources/bin/atd" ~/.local/bin/atd
```

`--version` 会打印这份 `atd` 所属的构建和宿主 API；加 `--json` 时打印 `{"build": …, "hostApi": "1.0.0"}`：

```text
atd (build <build id>, host API 1.0.0)
```

> [!WARNING]
> 请使用随你的 Atd 一起提供的 `atd`。不要从别处安装副本，也不要从 npm 安装插件 SDK 来代替它：命令和 SDK 总是与它们所属的 Atd 保持一致。

### 它连接哪个 Atd

每份 `atd` 都通过所属 Atd 的数据文件夹，与该 Atd 协作：

| 应用                      | 运行于             | 数据文件夹                                       |
| ------------------------- | ------------------ | ------------------------------------------------ |
| Atd                       | 应用自带的 Node    | `~/Library/Application Support/AgentService`     |
| Atd Dev（Atd 的开发构建） | `PATH` 上的 `node` | `~/Library/Application Support/AgentService Dev` |

- `AI_AGENT_DATA_DIR` 可以覆盖两者的数据文件夹。
- 需要 Atd 的命令会读取其中两个文件：`endpoint.json`，即 Atd 服务的监听地址；以及 `auth/plugin-dev-token`，即插件开发令牌，Atd 服务每次启动都会替换它。
- 这个令牌只能访问开发者接口。它们负责构建、推送和报告，不批准任何东西。
- `atd` 找不到它的 Node 或命令行程序时，会以退出码 3 结束。

## 项目结构

项目是一个文件夹，插件放在 `plugin/` 中，命令自己的状态放在 `.atd/` 中：

```text
my-plugin/
  plugin/          the plugin source
  tsconfig.json    points your editor at .atd/sdk
  .gitignore       ignores .atd/
  .atd/
    sdk/           type snapshot of this Atd's plugin SDK
    build/         the built bundle Atd installs from
    project.json   the plugin id and data folder of the last push
```

- `plugin/` 的内容见清单参考（[文件位置](/zh/docs/plugin-manifest#where-the-files-live)）。
- 你自己的工具文件，例如 `package.json`、lint 配置、测试或 README，放在 `plugin/` 旁边。构建永远看不到它们。
- 不要提交 `.atd/`。
- 项目根目录不必是仓库根目录。如果仓库里还有其他工作，请给插件项目单独一个文件夹。

命令如何找到项目：

- 接受 `[dir]` 的命令使用该文件夹，它必须是一个项目，即包含 `plugin/plugin.json` 或 `.atd/project.json`。不给 `[dir]` 时，命令从工作目录向上查找项目。找不到时以退出码 2 结束。
- 接受 `[id|dir]` 的命令在存在同名文件夹时使用该文件夹，否则把它当作插件 id。两者都不给时，使用工作目录所在的项目。

### plugin 文件夹中可以放什么

插件包含代码（运行时或界面）时，构建会拒绝 `plugin/` 中的以下内容：

- 包管理和构建文件：`package.json`、`package-lock.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`yarn.lock`、`vite.config.*`、`vitest.config.*`、`tailwind.config.*`、`postcss.config.*`、`tsconfig*.json` 和 `jsconfig.json`；
- 隐藏文件、符号链接、`node_modules`、可执行文件和特殊文件；
- CSS 指令 `@plugin`、`@config`、`@source` 和 `@reference`；
- 超过 2000 个文件、单个文件超过 8 MiB，或总计超过 16 MiB。

界面文件夹的命名规则与插件部件相同。不含代码的插件按原样复制，只是会拒绝符号链接和特殊文件，并跳过 `.git` 和 `node_modules`。

## 命令一览

```text
atd plugin init [dir]
atd plugin types [dir]
atd plugin check [dir]
atd plugin build [dir]
atd plugin push [dir] [--wait <seconds>]
atd plugin dev [dir]
atd plugin status [id|dir]
atd plugin logs [id|dir] [--follow]
atd plugin reload [id|dir]
atd plugin slots [--slot <slot>]
atd plugin capabilities [--module <id>]
atd plugin skill export <skills-dir>
```

| 命令           | 需要 Atd 在运行 | 作用                                            |
| -------------- | --------------- | ----------------------------------------------- |
| `init`         | 否              | 用入门插件创建项目，从不覆盖文件。              |
| `types`        | 否              | 用这个 Atd 的 SDK 重写 `.atd/sdk`。             |
| `check`        | 否              | 构建并检查插件，不保留任何结果。                |
| `build`        | 否              | 检查插件，然后替换 `.atd/build`。               |
| `push`         | 是              | 在 Atd 中构建，然后打开安装审阅或重新安装插件。 |
| `dev`          | 是              | 每次修改后推送，并打印运行时日志。              |
| `status`       | 是              | 安装状态、版本、审阅、运行时和诊断。            |
| `logs`         | 是              | 插件的运行时日志。                              |
| `reload`       | 是              | 重启插件的运行时。                              |
| `slots`        | 是              | 这个 Atd 向插件开放的插槽。                     |
| `capabilities` | 是              | 这个 Atd 向插件提供的能力模块和操作。           |
| `skill export` | 否              | 为编程智能体写出 `atd-plugin` 技能。            |

- 每个命令都还接受 `--json`。
- 每个命令只接受自己的标志。使用其他命令的标志、参数数量不对或使用未知选项时，以退出码 2 结束。
- `atd --help` 打印用法并以 0 退出。只输入 `atd` 而不带命令时，也会打印用法，但以 2 退出。

## 输出与退出码

### JSON 输出

- 不加 `--json` 时，`atd` 输出给人看的文本。结果写到 stdout；进度（例如 `Building in Atd…`）和错误（形如 `atd: <message>`）写到 stderr。
- 加 `--json` 时，它在 stdout 上每行输出一个 JSON 值，不输出进度。`logs --follow` 和 `dev` 会输出一连串这样的值。出错时在 stdout 上输出 `{"error": "<message>"}`。
- 为便于阅读，本页的 JSON 示例都分行排版。

### 退出码

先根据退出码分支，再从输出中读取细节：

| 退出码 | 含义                                                                                |
| ------ | ----------------------------------------------------------------------------------- |
| `0`    | 完成。                                                                              |
| `1`    | 检查、构建或重新安装失败，推送被拒绝，或 Atd 返回了错误。                           |
| `2`    | 用法错误：未知的命令、标志或插槽，参数有误，或找不到项目。                          |
| `3`    | 该数据文件夹对应的 Atd 没有运行、需要重新打开或拒绝了令牌；或本地构建无法启动沙盒。 |
| `4`    | 正在等待用户在 Atd 中操作：审阅、安装或开启插件。                                   |

退出码 3 的原因及处理方法：

- 该数据文件夹对应的 Atd 没有运行：打开 Atd 后重试。
- 正在运行的 Atd 与这份 `atd` 不是同一个构建（Atd 已更新或重新构建）：退出并重新打开 Atd，然后重试。
- Atd 拒绝了插件开发令牌，通常是因为它刚刚重启：重试即可。
- 本地 `check` 或 `build` 运行在另一个沙盒中：打开 Atd 后重试（见[构建在哪里运行](#where-the-build-runs)）。

## init

```sh
atd plugin init my-plugin
```

`init` 会在文件夹不存在时创建它，然后在其中创建项目，不覆盖任何内容：

- `plugin/`，包含入门插件；仅在 `plugin/` 不存在或为空时写入，否则保持原样。
- `tsconfig.json`，让你的编辑器找到 SDK 类型。如果已有一个，`init` 会保留它，并提示编辑器可能看不到 SDK 类型：请给插件项目单独一个文件夹，例如 `atd plugin init atd-plugin`。
- 在 `.gitignore` 中加一行 `.atd/`，除非已有一行忽略了它。
- `.atd/sdk/`，即类型快照。

入门插件名为 `hello`，版本 0.1.0，`engines.atd` 设为 `^1.0.0`。它唯一的命令 Say hello 会运行一个显示通知的运行时函数，因此声明了 `notifications.show` 能力。`init` 会打印：

```text
Plugin project: /Users/me/my-plugin
Wrote:
  plugin/plugin.json
  plugin/runtime/index.ts
  tsconfig.json
  .gitignore
  .atd/sdk/
Next: edit plugin/, then `atd plugin check` and `atd plugin push`.
```

加 `--json` 时：

```json
{
  "project": "/Users/me/my-plugin",
  "written": [
    "plugin/plugin.json",
    "plugin/runtime/index.ts",
    "tsconfig.json",
    ".gitignore",
    ".atd/sdk/"
  ],
  "kept": [],
  "notes": []
}
```

## types

```sh
atd plugin types
```

`types` 用这份 `atd` 所属 Atd 的 SDK 重写 `.atd/sdk`，并打印 `Wrote <folder> (<size> MB).`；加 `--json` 时打印 `{"dir": …, "bytes": …}`。这个快照为编辑器提供插件 SDK 及其所用软件包的类型，因此无需安装任何东西。Atd 更新后请运行 `types`：快照缺失或属于另一个构建时，`check` 会给出提示。

## check 与 build

```sh
atd plugin check
atd plugin build
```

`check` 暂存 `plugin/`、构建它、对代码做类型检查并校验清单，然后不保留任何结果。`build` 做同样的事，并一步替换 `.atd/build` 为新的包；构建失败时保留之前的包。报告的 `ok` 为 true 时两者以 0 退出，否则以 1 退出。要分享带有运行时代码或自定义界面的插件时，请发布 `.atd/build` 中的构建产物，而不是原始项目根目录（见[安装、分享与发布插件](/zh/docs/plugin-publishing#publish-from-atd-build)）。

### 构建在哪里运行

- Atd 打开时，`check` 和 `build` 在它的服务中运行，报告显示 `ran in Atd`（`"ran": "service"`）。
- 否则它们在 `atd` 自身中、在 macOS 沙盒里运行，报告显示 `ran locally`（`"ran": "local"`）。
- 本地构建无法在另一个沙盒（例如编程智能体的沙盒）中启动。这时它以 3 退出；打开 Atd 后，同一条命令就能成功。

### 报告

对入门插件运行 `check`，会打印：

```text
check passed: hello 0.1.0 (ran in Atd)
Type check: no errors.
Installing it asks the user to review:
  kinds: command
  runtime: runtime/index.mjs (activation: none; resident: no)
  capabilities: notifications.show (Shows the greeting when you run Say hello.)
  internet hosts: none
  hooks: none
  executables: command:say-hello, runtime:runtime/index.mjs
```

失败的检查以 `check failed:` 开头，并列出 `Errors:`。其他部分只在有内容时出现：`Builder output (end):`、类型错误、`Manifest diagnostics:`、`Notes:`；`build` 最后还有一行 `Built:`，给出包所在的文件夹。

加 `--json` 时，报告是一个对象：

| 字段                  | 含义                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `ok`                  | 只有在源文件被拒绝、构建失败或包与清单不一致时才为 false。                                                             |
| `ran`                 | `service` 或 `local`。                                                                                                 |
| `project`             | 项目文件夹。                                                                                                           |
| `pluginId`、`version` | 来自 `plugin.json`，在它能读作清单之后才有。                                                                           |
| `errors`              | `ok` 为 false 的原因。                                                                                                 |
| `log`                 | 构建失败时，构建器输出的末尾部分。                                                                                     |
| `typecheck`           | `{ok, errorCount, errors, failure?}`：最多 50 条错误，格式为 `file:line:column TSxxxx message`，路径相对于 `plugin/`。 |
| `diagnostics`         | 包中的问题，例如被跳过的部件，格式为 `<level> <code> <path>: <message>`。                                              |
| `notes`               | 提示，例如没有被使用的已构建界面，或来自另一个构建的类型快照。                                                         |
| `review`              | 安装时需要用户接受的内容：`kinds`、`capabilities`、`netHosts`、`anyHost`、`hooks`、`runtime` 和 `executables`。        |
| `output`              | `build` 专有：包所在的文件夹，即 `<project>/.atd/build`。                                                              |

> [!NOTE]
> 类型错误和清单诊断永远不会让 `ok` 变为 false，但被跳过的部件不会出现在安装后的插件中。推送前请把两者都读一遍。

有两种错误来自包与清单不一致：存在 `runtime/index.ts`，但 `runtime.entry` 不是 `runtime/index.mjs`；或清单声明了 `runtime`，却没有 `runtime/index.ts`。

## push

```sh
atd plugin push
atd plugin push --wait 300
```

`push` 需要 Atd。Atd 构建项目，然后把 `.atd/build` 中的包交给用户：第一次推送打开安装审阅，之后的推送重新安装插件。`push` 会把插件 id 和数据文件夹记录到 `.atd/project.json`。它先打印构建报告，再用一行说明结果。

### push 的应答

每个应答都有 `state`、`pluginId` 和 `build`（即构建报告）：

| `state`              | 退出码 | 发生了什么                                                                                       | 接下来                                       |
| -------------------- | ------ | ------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `review-requested`   | 4      | 插件尚未从这个文件夹安装过。Atd 打开了它的安装审阅，`shown` 表示是否成功打开。                   | 用户在审阅中安装并开启它。                   |
| `installed-disabled` | 4      | 插件已从这个文件夹安装但处于关闭状态，这次推送没有带来新版本。                                   | 用户在“设置 › 扩展”中开启它。                |
| `updated`            | 0      | 新版本已安装。`enabled` 保持用户的选择。                                                         | 如果 `enabled` 为 true，无需操作。           |
| `needs-review`       | 4      | 新版本申请的超出了用户审阅过的范围。Atd 打开了插件页面，在用户接受之前，只有审阅过的范围会运行。 | 用户在插件页面上审阅。                       |
| `reinstall-failed`   | 1      | 重新安装失败，正在运行的版本保留。                                                               | 阅读 `failure.message`，修复原因后再次推送。 |

各状态的其他字段：

- `review-requested`：`previewId` 和 `shown`。
- `installed-disabled`：`revision`，以及值为 false 的 `enabled`。
- `updated`：`revision` 和 `enabled`。
- `needs-review`：`revision`、`enabled` 和 `shown`。
- `reinstall-failed`：`failure`，包含 `message`、`at` 和 `keptRevision`。

`shown` 为 false 表示 Atd 无法打开审阅。请在“设置 › 扩展 › 添加 › 安装插件”中安装插件，把项目的 `.atd/build` 文件夹作为来源。

如果构建本身失败，`push` 只打印构建报告，并以 1 退出。

### 被拒绝的推送

推送被拒绝时以 1 退出，不会安装任何东西。应答为 `{reason, pluginId, message, build}`，`reason` 是以下之一：

- `name-conflict`：已有同名（相同 `name`）插件从其他来源安装。
- `other-folder`：该插件是从另一个文件夹安装的。

### 等待用户

加上 `--wait` 和一个大于 0 的整数秒数后，本应以 4 退出的推送会每秒检查一次，直到插件已安装、已审阅并已开启。然后它打印插件的状态并以 0 退出。时间用完时以 4 退出。

## dev

```sh
atd plugin dev
```

`dev` 先推送插件，之后 `plugin/` 下每有修改就再推送一次，同时打印运行时日志，直到你停止它：

- 启动时推送一次，之后在最后一次修改 300 毫秒后推送。`.git` 中的修改和 `.DS_Store` 文件的修改会被忽略。
- 推送一次只进行一个。推送期间发生的修改，会在它结束后再触发一次推送。
- 它打印启动之后到达的运行时日志行。
- 构建失败或推送被拒绝时会打印出来，下一次修改会再试。
- Ctrl-C 以 0 结束。Atd 退出时，它以 3 结束。
- 加 `--json` 时，每个推送应答输出为 `{"push": …}`，每行日志输出为 `{"log": …}`。

## status

```sh
atd plugin status
atd plugin status hello
```

`status` 报告 Atd 对一个从本地文件夹安装的插件所知的情况。对尚未安装的插件，它返回下面的内容并以 0 退出：

```json
{ "pluginId": "hello", "installed": false, "state": "not-installed" }
```

对已安装的插件，应答中 `"installed": true`、`"state": "installed"`，另外还有：

| 字段                   | 含义                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pluginId`、`revision` | 插件及其已安装的版本。                                                                                                                                 |
| `enabled`              | 是否开启。                                                                                                                                             |
| `review`               | `reviewed`；版本申请的超出用户接受的范围时为 `needs-review`。                                                                                          |
| `development`          | `sourcePath` 是安装来源文件夹；`follow` 表示 Atd 是否跟随该文件夹；`state` 为 `idle`、`watching` 或 `reinstalling`；`failure` 是上一次失败的重新安装。 |
| `runtime`              | 运行时的状态，插件有运行时才有。                                                                                                                       |
| `runtimeLog`           | 最新的运行时日志行，最多 200 行。                                                                                                                      |
| `diagnostics`          | 已安装插件中的问题。                                                                                                                                   |

运行时状态包括 `state`（`stopped`、`starting`、`running`、`stopping` 或 `failed`）、`tier`（`sandboxed` 或 `trusted`）、`trust`（`notEligible`、`untrusted`、`trusted` 或 `changed`）、`resident`，以及上次失败时带 `code` 和 `message` 的 `failure`。

`status`、`logs` 和 `reload` 只适用于从本地文件夹安装的插件；对其他插件会以 1 退出。

## logs 与 reload

```sh
atd plugin logs
atd plugin logs --follow
atd plugin reload
```

- `logs` 打印 Atd 保存的运行时日志，每行格式为 `<time> <level> <revision>: <message>`，版本截取为 12 个字符。
- 加 `--json` 时，`logs` 打印 `{lines, next}`：最多 200 行，每行为 `{seq, at, revision, level, message}`，`level` 为 `info`、`warn` 或 `error`。
- `--follow` 每秒检查一次，新行一到就打印；加 `--json` 时每行一个 JSON 对象。插件尚未安装时它会安静地等待，Ctrl-C 以 0 结束。
- `reload` 重启插件的运行时并打印其状态，即 `Restarted the runtime of hello.` 和一行 `Runtime:`；加 `--json` 时打印运行时状态对象。
- 对尚未安装的插件运行 `logs` 或 `reload`，会以 1 退出。

## slots 与 capabilities

```sh
atd plugin slots
atd plugin slots --slot panelHeader
atd plugin capabilities
atd plugin capabilities --module net
```

这两个命令询问正在运行的 Atd 向插件提供什么。无论是否加 `--json`，它们都输出 JSON：不加时缩进排版，加时输出在一行内。未知的插槽或模块以 2 退出。

- `slots` 列出 `slots`，每项包含 id（`slot`）、它接受的内容（`accepts`）、内置条目（`builtins`，每项为 `{id, hideable}`）、`pluginIndex`、`replaceable`、`source` 和 `layoutPage`，另外还有 `commandPlacements` 和 `layoutIds`。`--slot` 只返回一个插槽，也包括 `toolResult:<tool>`。详见[命令、视图与界面](/zh/docs/plugin-interface)。
- `capabilities` 以 `declare` 开头，简要说明如何声明操作以及各级别会询问什么。随后 `modules` 列出每个模块，例如 `net` 或 `notifications`，包含 `module`、`host`、`available`、`ops` 和 `events`。
- 每个操作列出 `tier`、`effect`、`consumers`、`timeoutMs`、`maxInputBytes` 和 `maxOutputBytes`，不可用时会注明。`--module` 还会加上每个操作的输入和输出 schema。

插件调用的每个操作都要在 `plugin.json` 中声明（见[能力](/zh/docs/plugin-manifest#capabilities)）。

## skill export

```sh
atd plugin skill export ~/agent-skills
```

`skill export` 把 `atd-plugin` 技能写入 `<skills-dir>/atd-plugin/`，它教编程智能体使用这套流程：包括 `SKILL.md`，以及含有 `example.md`、`hooks.md`、`layers.md`、`manifest.md`、`sdk.md`、`surfaces.md` 和 `ui.md` 的 `references/`。

- Atd 关闭时也能使用。
- 目标文件夹已存在且不为空时会拒绝，以 2 退出。
- 导出到 `~/.agents/skills` 可以成功，但会警告 Atd 自己的智能体也会读取该文件夹。
- 加 `--json` 时打印 `{skill, files, warnings}`。

技能教什么、如何为智能体设置沙盒，见[用编程智能体构建插件](/zh/docs/plugin-coding-agents)。
