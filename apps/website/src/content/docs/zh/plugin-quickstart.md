---
title: 构建第一个插件
description: 用 atd 命令创建插件项目，检查后推送到 Atd，安装并开启，再借助自动推送和日志不断迭代。
section: plugins
order: 2
updated: 2026-12-05
---

本指南带你从一个空文件夹走到在 Atd 中运行的插件。你会用 Atd 自带的 `atd` 命令建立项目，把起始插件改成你自己的小插件并交给 Atd，同时熟悉之后每次修改都会用到的循环。

## 开始之前

- macOS 15 或更高版本上的 Atd 0.13.0 或更高版本。命令行工具随 Atd 一起提供。
- 支持 TypeScript 的编辑器。项目会让它找到插件 SDK 的类型。
- 想好插件要做什么。如果还没决定每个部分属于哪一层，请先读[四个层级](/zh/docs/plugins#the-four-layers)。

`atd` 使用 Atd 内置的 Node.js 运行，并用 Atd 自带的 SDK 构建，因此你不需要自己准备 Node.js、npm 包或 SDK。

## 把 atd 加入 PATH

Atd 把这个命令放在应用包里。把它链接到 `PATH` 中的某个文件夹：

```sh
mkdir -p ~/.local/bin
ln -s "/Applications/Atd.app/Contents/Resources/bin/atd" ~/.local/bin/atd
atd --version
```

`atd --version` 会显示这个命令所属的 Atd 构建版本，以及它的插件 API 版本 `1.0.0`。如果 shell 找不到 `atd`，请把 `~/.local/bin` 加入 `PATH`，或用完整路径调用命令。

> [!NOTE]
> 这个命令始终配合它所属的那个 Atd 工作，所以请链接你正在使用的 Atd。其他副本和数据目录的用法见 [atd 命令参考](/zh/docs/plugin-cli)。

## 创建项目

```sh
atd plugin init hello-plugin
cd hello-plugin
```

`init` 会在文件夹不存在时创建它，并布置好项目。它从不覆盖已有文件。

| 路径            | 内容                                                                         | 是否提交 |
| --------------- | ---------------------------------------------------------------------------- | -------- |
| `plugin/`       | 插件源代码，初始是一个可以运行的小插件                                       | 是       |
| `tsconfig.json` | 让编辑器找到 SDK 类型的设置；代码是否正确以 `check` 为准                     | 是       |
| `.gitignore`    | 新增一行，忽略 `.atd/`                                                       | 是       |
| `.atd/`         | 命令自己的状态：`.atd/sdk` 中的 SDK 类型，之后还有 `.atd/build` 中的构建结果 | 否       |

项目需要的其他文件，比如 `package.json`、lint 配置、README 或测试，都放在 `plugin/` 之外。构建会拒绝 `plugin/` 中的配置文件，并把其中的其他文件全部复制进插件。不要编辑或提交 `.atd/`。

如果仓库里还有其他内容，请给插件单独建一个文件夹，比如 `atd plugin init atd-plugin`。`init` 发现已有的 `tsconfig.json` 时会保留它并给出提示，此时编辑器可能找不到 SDK 类型。

## 看看起始插件

起始插件是一个名为 `hello` 的可用插件：

- `plugin/plugin.json` 声明了一条命令 Say hello，它的处理器是运行时函数 `sayHello`。清单还声明了代码用到的唯一一项能力 `notifications.show`，并附上你会在审阅中看到的用途说明。
- `plugin/runtime/index.ts` 默认导出 `definePlugin({ … })`。其中的 `sayHello` 在插件的键值存储中记录问候次数，并显示一条通知。

运行时命令不会打开对话，也不显示结果，所以它要通过某项能力来报告，这里用的是通知。

## 把插件改成你的

每次修改都从 `plugin.json` 开始：先在其中写明每个部分和每项能力，再写代码。运行时只能注册清单中声明过的函数，注册其他函数会让它无法启动。

### 先写清单

把插件重命名为 `greeter`，并添加第二条命令，用来重置计数：

```json title="plugin/plugin.json"
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "greeter",
  "version": "0.1.0",
  "description": "Greets you and counts the greetings.",
  "extensions": {
    "best.atd": {
      "engines": { "atd": "^1.0.0" },
      "runtime": { "entry": "runtime/index.mjs" },
      "permissions": {
        "capabilities": [
          {
            "op": "notifications.show",
            "purpose": "Shows greetings and confirms a reset."
          }
        ]
      },
      "contributes": {
        "commands": [
          {
            "name": "say-hello",
            "title": "Say hello",
            "description": "Greets you and counts the greetings.",
            "argumentHint": "[name]",
            "handler": { "kind": "runtime", "fn": "sayHello" }
          },
          {
            "name": "reset-greetings",
            "title": "Reset greetings",
            "description": "Starts the count again.",
            "handler": { "kind": "runtime", "fn": "resetGreetings" }
          }
        ]
      }
    }
  }
}
```

- `name` 是插件的 id：1 到 64 个字符，可用 `a-z`、`0-9`、`.` 和 `-`，并以字母或数字开头和结尾。插件安装后就不要再改名：换个名字构建出来的是另一个插件。
- `engines.atd` 是插件适用的插件 API 版本范围。`init` 会按当前 Atd 写入 `^1.0.0`。
- `runtime.entry` 始终是 `runtime/index.mjs`，即构建从 `runtime/index.ts` 生成的文件。
- `permissions.capabilities` 列出代码调用的每项能力，每项都附有用途说明，用户会在审阅中以及 Atd 请求授权时看到。
- 每条命令的 `handler` 决定它做什么。`runtime` 处理器在 `fn` 中写明函数名。

全部字段见[清单指南](/zh/docs/plugin-manifest)。

### 再写代码

```ts title="plugin/runtime/index.ts"
import { definePlugin } from '@atd/app-kit/plugin';

export default definePlugin({
  commands: {
    async sayHello(input, atd) {
      const count = Number(atd.storage.kv.get('greetings') ?? 0) + 1;
      atd.storage.kv.set('greetings', count);
      const name = input.text.trim() || 'there';
      await atd.notifications.show({
        title: `Hello, ${name}!`,
        body:
          count === 1
            ? 'This is the first greeting.'
            : `Greeting number ${count}.`,
      });
    },
    async resetGreetings(_input, atd) {
      atd.storage.kv.delete('greetings');
      atd.log.info('The greeting count was reset.');
      await atd.notifications.show({ title: 'The count starts again.' });
    },
  },
});
```

每个处理函数都接收 `(input, atd)`。对于运行时命令，`input.text` 是用户在命令后输入的文本。运行时代码只能导入 `@atd/app-kit/plugin`、`node:` 内置模块和插件自己的文件（导入时写上 `.ts` 扩展名），不能使用 npm 包。`atd` 提供的全部功能见[运行时指南](/zh/docs/plugin-runtime)。

## 检查插件

```sh
atd plugin check
```

`check` 会完整运行一次构建，但不保留任何结果。它会报告：

- 构建拒绝的文件，以及构建错误；
- 类型错误，路径相对于 `plugin/`；
- 清单诊断，比如某个部分被跳过；
- 安装审阅将列出的内容：部分的种类、运行时、能力及用途、互联网主机、钩子及模式，以及会运行的代码。

构建成功时以退出码 0 结束，失败时以 1 结束。类型错误和诊断不会让它失败，但请把每一条都当作缺陷处理：出现诊断通常意味着某个部分被跳过了。请像用户那样阅读审阅摘要。对于 `greeter`，摘要应当只列出运行时和 `notifications.show`，没有互联网主机，也没有钩子。

Atd 打开时，`check` 在 Atd 中运行；否则在你的 Mac 上本地运行。如果它提示 `.atd/sdk` 中的类型来自另一个 Atd 构建，请运行 `atd plugin types`。`atd plugin build` 做的事与 `check` 相同，并会把打包结果写入 `.atd/build`。

## 推送到 Atd

打开 Atd，然后推送：

```sh
atd plugin push
```

`push` 让 Atd 把插件构建到 `.atd/build`，然后交给 Atd。第一次推送时，Atd 会打开安装审阅；之后的推送会重新安装插件。构建失败时不会安装任何内容，并列出所有原因。

![从项目到 Atd 的循环。项目中有 plugin（含 plugin.json 和 runtime/index.ts）和 .atd（含 sdk 和 build）。atd plugin check 之后是 atd plugin push，它把插件交给 Atd；用户在 Atd 中审阅、安装并开启插件，插件随即运行。atd plugin status 和 atd plugin logs 从 Atd 读回信息，标有 atd plugin dev 的编辑循环会推送每一次修改。](/media/docs/plugin-quickstart/workflow.zh.webp)

`push` 自己从不安装或开启任何东西。它的回应说明插件当前所处的状态，退出码则告诉脚本是否在等你操作：

| 状态                 | 退出码 | 你要做什么                                       |
| -------------------- | ------ | ------------------------------------------------ |
| `review-requested`   | 4      | 在 Atd 打开的审阅中安装并开启插件。              |
| `installed-disabled` | 4      | 在“设置 › 扩展”中插件的页面上开启它。            |
| `updated`            | 0      | 无需操作；如果提示插件处于关闭状态，就开启它。   |
| `needs-review`       | 4      | 在插件页面上接受更改。                           |
| `reinstall-failed`   | 1      | 修复原因后再次推送。正在运行的修订版本保持不变。 |

`atd plugin push --wait 300` 会一直等到插件已安装、已审阅并已开启，然后以 0 退出；超过 300 秒则以 4 退出。如果来自其他来源的插件，或从另一个文件夹安装的插件已经占用了这个名称，推送会以退出码 1 结束。所有回应见 [atd 命令参考](/zh/docs/plugin-cli)。

## 安装并开启

第一次推送会在 Atd 的设置中打开安装审阅。审阅列出插件包含什么、请求什么：运行时、每项能力及其用途、可能访问的互联网主机、钩子及其模式，以及会运行的代码。下图是一个带钩子的较大插件的审阅，你的插件列出的内容会少一些。

![Atd 设置中的“扩展 › 安装插件”，显示 protected-paths 插件的权限。“敏感访问”下是处于 policy 模式的 tool.before 钩子；“仅询问一次”下是通知能力及其用途，以及处于 policy 模式的 prompt.compose 钩子。底部说明安装不会运行代码、插件默认关闭，旁边是“取消”和“安装”。](/media/docs/plugin-quickstart/install-review.zh.webp 'protected-paths 安装审阅中的权限，钩子指南会构建这个插件。')

1. 阅读审阅后选择“安装”。安装期间不会运行任何内容，插件初始处于关闭状态。
2. 在“设置 › 扩展”中打开该插件，选择“开启”。
3. Atd 会就插件声明的能力询问一次。选择“允许并开启”。

如果 `push` 提示 Atd 无法打开审阅，请打开“设置 › 扩展 › 添加 › 安装插件”，把项目的 `.atd/build` 文件夹填为来源，选择“获取”，再选择“安装”。上图中的插件在[智能体钩子](/zh/docs/plugin-hooks)中构建。

## 试一试

在“设置 › 命令”中，插件的命令列在“来自 greeter 的命令”下。在 Say hello 上选择“运行”：Atd 会以通知显示问候，之后每运行一次计数就加一。运行 Reset greetings 可以重新开始计数。

想让命令出现在 Atd 的其他位置，比如任务面板标题栏或会话菜单，请为它设置 `placements`，详见[命令、视图与界面](/zh/docs/plugin-interface)。

不同种类的部分在不同时机生效：

- 命令、视图、主题和自定义界面在插件开启后立即出现。
- 钩子、规则、指令、工具、技能和 MCP 服务器从你的下一条消息开始生效，因为每次运行使用的是它开始时的插件状态。
- 运行时在首次被需要时启动，空闲 5 分钟后停止。

## 查看状态和日志

```sh
atd plugin status
atd plugin logs
```

- `status` 显示已安装的修订版本、插件是否已开启并已审阅、Atd 从哪个文件夹安装它、上一次失败的重新安装、运行时的状态、最新的日志行，以及 Atd 中插件页面显示的问题。对于尚未安装的项目，它会回应 `not-installed`。
- `logs` 打印运行时的日志，比如 `resetGreetings` 用 `atd.log.info` 写下的那一行。`atd plugin logs --follow` 会持续读取，直到你按下 Control-C。
- `atd plugin reload` 会重启运行时。一分钟内失败三次后，运行时会保持停止：先修复原因，再重新载入以清除这些失败记录。

给任何命令加上 `--json`，即可每行得到一个 JSON 值，方便脚本解析。

## 用 dev 迭代

```sh
atd plugin dev
```

`dev` 会立即推送插件，之后 `plugin/` 下每有改动就再次推送，同时打印运行时的日志，直到你按下 Control-C。构建失败时会打印出来，下一次改动会再试一次。如果 Atd 退出，`dev` 会以退出码 3 结束。

在已声明范围内修改代码无需重新审阅。请求更多内容的修改，比如新的能力、互联网主机、钩子或新增会运行的代码，会让 `push` 回应 `needs-review`：Atd 会打开插件页面，在你于该页面选择“接受更改”之前，只有你审阅过的部分会运行。

## 检查清单

在认为插件完成之前，确认：

- `atd plugin check` 通过，没有类型错误，也没有清单诊断。
- 审阅摘要中没有插件用不到的请求。
- `atd plugin status` 显示当前修订版本已开启并已审阅。
- 源代码中没有令牌或密钥：密钥应是 `writeOnly` 设置，由你在插件的“设置”标签页中填写。
- 插件的运行时在沙盒中就能正常工作，不需要“信任此插件”。
- `.atd/` 没有提交，项目自己的工具文件都放在 `plugin/` 之外。

准备好把插件分享给他人了吗？见[安装、分享与发布插件](/zh/docs/plugin-publishing)，了解如何通过 Git 或 npm 发布 `.atd/build` 中的构建产物，或向官方插件市场提交收录。
