---
title: 安装、分享与发布插件
description: 从插件市场、Git、npm 或本地文件夹安装插件，了解安装审阅与更新规则、分享构建产物、兼容外部格式，以及向官方插件市场提交插件。
section: plugins
order: 9
updated: 2026-12-05
---

你可以从官方插件市场、公开的 Git 仓库、npm 软件包或本地文件夹安装 Atd 插件。自己构建插件后，无需等待审核即可直接通过 Git 或 npm 分享给他人，也可以向 [atd.best/zh/plugins](/zh/plugins) 官方精选市场提交收录。

## 安装插件

在 Atd 中打开 **设置 › 扩展 › 添加 › 安装插件**，在 **来源** 中粘贴插件地址，选择 **获取**，仔细阅读安装审阅，然后选择 **安装**。

| 来源       | 示例输入                                                   | 锁定方式              |
| ---------- | ---------------------------------------------------------- | --------------------- |
| 插件市场   | `https://atd.best/plugins/safe-commands`                   | 目录版本与 SRI 完整性 |
| Git 仓库   | `https://github.com/owner/repo.git#main:plugins/my-plugin` | 解析后的 Git 提交 SHA |
| npm 软件包 | `@scope/my-plugin@1.0.0` 或 `my-plugin`                    | 仓库压缩包 SRI 完整性 |
| 本地文件夹 | `/Users/me/my-plugin/.atd/build`                           | 内容哈希              |

### 官方插件市场

在 [atd.best/zh/plugins](/zh/plugins)（英文版 [atd.best/plugins](/plugins)）浏览官方精选插件。每个插件页面都会在安装前展示它包含的内容、所需能力、访问的网站，以及交互式预览。

- 点击页面上的 **在 Atd 中安装**，通过 `atd://plugins/<slug>` 链接在 Atd 中打开安装审阅。
- 也可以把 `https://atd.best/plugins/<slug>`（或 `atd:<slug>`）粘贴到 **设置 › 扩展 › 添加 › 安装插件** 的 **来源** 栏中。
- Atd 会读取 `https://atd.best/plugins/catalog.json` 目录索引，从同源地址下载插件归档，并在展示审阅前校验它的 SHA-512 SRI 完整性哈希。

### Git 仓库

在 **来源** 中粘贴任意公开的 HTTPS 仓库 URL。Atd 会执行浅克隆，不会运行任何 Git 钩子，并把安装锁定到解析后的提交 SHA。

```text
https://github.com/owner/repo.git
https://github.com/owner/repo.git#v1.2.0
https://github.com/owner/repo.git#main:plugins/my-plugin
https://github.com/owner/repo.git#:dist
```

- 追加 `#ref` 指定分支、标签或完整的 40 位提交 SHA。
- 追加 `#ref:文件夹` 安装该 ref 下的指定子目录，或使用 `#:文件夹` 安装默认分支下的子目录。
- 仅支持 `https://` URL，不支持 SSH URL、Git 凭据和代理配置。

### npm 软件包

输入公共 npm 仓库（`https://registry.npmjs.org`）上的包名，也可以加上可选的 `npm:` 前缀：

```text
my-plugin
my-plugin@1.2.0
@scope/my-plugin
@scope/my-plugin@latest
```

- 可以锁定精确版本（如 `@1.2.0`）或 dist-tag（如 `@latest`）。不支持 `^1.0.0` 这类 semver 范围、私有仓库和 `.npmrc` 凭据。
- Atd 会直接下载软件包压缩包，对照仓库提供的 SRI 完整性哈希（`dist.integrity`）校验后解压文件，绝不运行 npm，也不执行任何生命周期脚本（如 `preinstall`、`postinstall`）。

### 本地文件夹

输入包含已构建插件包的绝对路径（如 `/path/to/my-plugin/.atd/build`）。不支持相对路径和 `~/…`。

- Atd 会复制其中的普通文件（上限 50 MiB、5,000 个文件），跳过 `.git` 和 `node_modules`，并丢弃指向文件夹外部的符号链接。
- 从本地文件夹安装的插件，在 **设置 › 扩展** 的插件页面上会显示 **开发** 卡片，提供 **跟随源文件夹**（文件变更后自动重新安装并重载）和 **立即重新安装**。

## 安装审阅、更新与信任

无论来自哪种来源，插件都会经过同一套规范化与审阅流程。

### 安装审阅检查什么

安装期间不会运行任何代码，新安装的插件默认处于关闭状态。在你点击 **安装** 之前，Atd 会列出：

- 元数据与来源信息：格式、版本、许可证、作者、来源、锁定的提交或版本，以及 SRI 完整性哈希；
- 按分类汇总的内容（技能、命令、规则、指令、钩子、工具、视图、自定义界面、主题、MCP 服务器等）；
- 运行时详情：入口文件、沙盒隔离状态，以及插件是否请求在后台保持运行；
- 请求的能力及用途说明，按授权级别分组；
- `net.fetch` 声明的互联网主机（`*` 会标示为任意网站）；
- 钩子及其模式与范围、本地 stdio MCP 程序、远程 MCP URL，以及技能中的脚本；
- 任何被跳过或不受支持的内容，列在 **未导入的部分** 下。

安装完成后，在 **设置 › 扩展** 中打开该插件并选择 **开启**。每项能力在需要时只询问一次；本地 stdio MCP 服务器在启动前仍需你的明确允许。

### 更新与权限变更

在 **设置 › 扩展** 中打开已安装的插件并选择 **更新**，即可从其记录的来源拉取最新版本。

- 更新会保留你已保存的设置、开关状态和此前的批准。
- 如果同名（相同 `name`）插件已经从其他来源安装，Atd 会拒绝覆盖。
- 权限仍在已审阅范围内的更新会立即生效，包括不增加新能力、主机、钩子或可执行项的运行时代码改动。
- 如果更新新增了能力、扩大了 `net.fetch` 主机范围、新增了钩子或可执行项，或引入了新类型的内容，插件会进入 **需要审阅** 状态：在你于插件页面选择 **接受更改** 之前，Atd 只运行你此前已批准的部分。

### 信任与完整性

目前没有任何插件包格式提供加密签名。锁定的 Git 提交 SHA，或 npm 与插件市场的 SRI 完整性哈希，是确认文件内容与来源发布内容一致的唯一依据，因此请只安装来自可信来源的插件。

> [!NOTE]
> **信任此插件**（让运行时在沙盒外运行）只对从本地文件夹安装、或由 Atd 自己的智能体构建的插件开放。从 Git、npm 或插件市场安装的插件始终在沙盒中运行，无法开启信任。

## 分享你构建的插件

分享插件不需要等待审批或上架插件市场。任何人都可以通过公开 Git 仓库或公共 npm 仓库直接安装你的插件。

### 为什么不要直接分享原始项目根目录

用 `atd plugin init` 创建的项目把 TypeScript 源码放在 `plugin/` 中，并把构建好的插件包输出到被 `.gitignore` 忽略的 `.atd/build`。

> [!WARNING]
> 如果你的插件包含运行时代码或自定义界面，切勿让用户直接安装 `atd plugin init` 的原始仓库根目录。Atd 只安装构建好的插件包：它从不编译 `runtime/index.ts`，从不打包 `surfaces/`，从不运行 `npm install`，并且会跳过 `node_modules`。

如果 `plugin.json` 指向 `runtime/index.mjs` 或构建后的 `surfaces/<name>/index.html`，直接安装 `plugin/` 会因为缺少这些构建产物而导致运行时或自定义界面无法加载。

### 从 .atd/build 发布

先检查并构建插件，确保 `check` 没有错误、没有类型错误，也没有清单诊断：

```sh
atd plugin check
atd plugin build
```

此时 `.atd/build` 中就是一个完整、可直接安装的插件包：包含 `plugin.json`、声明式文件、打包好的 `runtime/index.mjs`、构建好的 `surfaces/`，以及一份供 Atd 智能体在后续编辑自建插件时使用的 `source/` 快照。将 `.atd/build` 中的内容发布出去即可（正式发布时可以省略 `source/`）：

- **通过 Git（子目录）：** 将构建产物复制到已提交的目录（如 `dist/` 或 `plugins/my-plugin/`），提交并推送后，分享 `https://github.com/owner/repo.git#main:dist`（或锁定标签如 `#v1.0.0:dist`）。
- **通过 Git（发布分支或标签）：** 把构建产物放在独立的发布分支或标签根目录，让用户通过 `https://github.com/owner/repo.git#v1.0.0` 安装。
- **通过 npm：** 将构建产物复制到 `plugin/` 之外的发布目录，在 `plugin.json` 旁添加一个包含 `name`、`version`、`license` 和 `files` 的 `package.json`，然后运行 `npm publish`。用户即可用 `my-plugin` 或 `@scope/my-plugin@1.0.0` 安装。

```json title="publish-dir/package.json"
{
  "name": "@scope/my-plugin",
  "version": "1.0.0",
  "description": "Short summary of what the plugin adds to Atd.",
  "license": "MIT",
  "files": [
    "plugin.json",
    "runtime/",
    "surfaces/",
    "locales/",
    "settings.schema.json"
  ]
}
```

源码项目中务必把 `package.json` 放在 `plugin/` 之外，因为 `atd plugin build` 会拒绝 `plugin/` 里的 `package.json`。而在已发布的 npm 软件包里，把 `package.json` 放在 `plugin.json` 旁边不会冲突，因为 Atd 会先识别 Agent Plugins 1.0（`plugin.json`），再检查 `package.json`。

### 纯声明式插件

如果你的插件没有 `runtime/` 也没有 `surfaces/`（例如只包含指令、规则、提示词命令、主题、技能、自动化或 MCP 服务器），就不需要编译步骤。`plugin/` 文件夹本身已经是可直接安装的插件包，用户可以直接用 `https://github.com/owner/repo.git#main:plugin` 这类地址安装。

### 发布前检查清单

分享链接或发布新版本前，确认以下事项：

- 运行 `atd plugin check`，修复所有错误、类型错误和清单诊断。
- 插件被用户安装后保持 `name` 不变，且不要使用用户应用保留的 `app-` 加十位小写字母或数字的名称。
- 填写 `extensions["best.atd"].engines.atd`（Atd 0.13.0 使用 `"^1.0.0"`），以及 `version`、`description`、`license`、`author` 和 `repository`。
- 移除未使用的能力，把 `net.fetch` 的 `hosts` 收紧到实际调用的域名；除非地址由用户提供，否则不要使用 `*`。
- 所有令牌、密钥和密码都放在 `writeOnly: true` 设置中，切勿硬编码在源文件里。
- 不要依赖 **信任此插件** 或 `context.rewrite` 钩子：从 Git、npm 或插件市场安装的插件无法被信任。
- 在 Atd 的 **设置 › 扩展 › 添加 › 安装插件** 中实际测试已发布的 Git URL 或 npm 软件包，并像用户一样通读安装审阅。

## 兼容的外部格式

除了原生 Atd 插件，Atd 的安装器还支持规范化三种外部格式。所有无法安全导入的部分都会被跳过，并在安装审阅和插件页面的 **未导入的部分** 中列出；被跳过的代码绝不会被执行。

| 格式              | 识别依据                                  | 导入到 Atd 的内容                                    | 跳过并报告（绝不执行）                              |
| ----------------- | ----------------------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| Agent Plugins 1.0 | 带 `agent-plugins.org` 的 `plugin.json`   | `skills/`、`mcp.json`、`extensions["best.atd"]`      | 其他 `extensions` 命名空间与反向域名目录            |
| Claude Code 插件  | `.claude-plugin/plugin.json` 或其目录     | `skills/`、`agents/`、`commands/`、`.mcp.json`、配置 | Claude `hooks`、`bin/`、LSP、输出样式、`` !`cmd` `` |
| pi 软件包         | 带 `pi` 或 `pi-package` 的 `package.json` | 文件夹形式的 `skills`（`SKILL.md`）、`prompts`       | pi `extensions`、`themes`、独立 Markdown 技能       |
| 独立 Agent Skill  | 根目录 `SKILL.md`                         | 单个技能（保留原始裸技能名）                         | 内联 `` !`cmd` `` shell 块（保留为纯文本）          |

### Agent Plugins 1.0

当 `plugin.json` 声明 `https://agent-plugins.org/schemas/1.x.y/plugin.schema.json` 的 `$schema` 时触发。Atd 会导入 `skills/`、`mcp.json`（在 stdio 的 `args`、`env` 和 `cwd` 中替换 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}`）以及 `extensions["best.atd"]`。其他 `extensions` 条目和反向域名目录（如 `com.example/`）会作为诊断记录并忽略。

### Claude Code 插件

通过 `.claude-plugin/plugin.json` 识别，或通过不含清单但包含标准目录（`commands/`、`agents/`、`skills/` 或 `.mcp.json`）的文件夹识别。

- 导入 `skills/`、`agents/`（作为子代理）、`commands/`（把从 0 开始的 `$ARGUMENTS[0]` 和 `$0` 占位符转换为 Atd 从 1 开始的 `$1`）、`.mcp.json`（或内联 `mcpServers`）以及 `userConfig`（替换 `${CLAUDE_PLUGIN_ROOT}`、`${CLAUDE_PLUGIN_DATA}`、`${user_config.KEY}` 和 `${VAR:-default}`）。
- 报告为诊断且绝不执行：Claude 的 `hooks`、`bin/`、`.lsp.json` 与 `lspServers`、`output-styles` 与 `outputStyles`、`workflows`、`channels`、`settings` 与 `settings.json`、`themes`、`monitors`、`dependencies`、`experimental`，以及技能或命令中的内联 `` !`cmd` `` shell 执行块。

### pi 软件包

通过包含 `pi` 对象或 `pi-package` 关键词的 `package.json` 识别。

- 导入包含 `SKILL.md` 的技能目录以及 `prompts` 下列出的提示词文件，遵循 `pi` 配置中的通配符和 `!` 排除规则。
- 报告为诊断且绝不执行：pi 的 `extensions`、`themes`，以及不在 `SKILL.md` 目录中的独立 `.md` 技能文件。

### 独立 Agent Skill 文件夹

当文件夹根目录包含 `SKILL.md` 且没有插件清单时触发。Atd 会导入这一个技能，并保留它原本的裸技能名（而不是加上 `<plugin>:<skill>` 前缀）。其中的内联 `` !`cmd` `` shell 命令块会在 **未导入的部分** 下报告，仅保留为纯文本且绝不执行。

## 提交到官方插件市场

官方插件市场 [atd.best/zh/plugins](/zh/plugins) 由 [GitHub 上的 Atd 仓库](https://github.com/JUNERDD/Atd) 中的 `apps/website/plugins/<slug>/` 维护。提交收录完全可选，通过拉取请求（PR）审阅后合并。

### 插件市场条目包含什么

每个插件位于 `apps/website/plugins/<slug>/`，其中 `<slug>` 必须与 `plugin.json` 中的 `name` 一致（仅含小写字母、数字和单个连字符，不能含点号，也不能是 `app-` 开头的用户应用 ID）：

```text
apps/website/plugins/<slug>/
  bundle/
    plugin.json           构建好的 Agent Plugins 1.0 清单，包含非空 version
    runtime/index.mjs     构建好的运行时（如有代码）
    surfaces/             构建好的自定义界面（如有界面）
    locales/              本地化文件（如有）
  market.yaml             插件市场元数据与中英文展示文案
```

- `bundle/` 必须是已构建好的 Agent Plugins 1.0 插件包，具有非空 `version`、零错误和零警告诊断；如果包含主题，主题定义也必须校验通过。
- `market.yaml` 需要声明 `category`（`safety`、`productivity`、`integrations` 或 `appearance`）、唯一正整数 `order`、`updated` 日期（`YYYY-MM-DD`），以及 `en` 和 `zh` 两套完整字段（`title`、`tagline`、`summary`、`overview`、3 到 4 条带 `title` 与 `text` 的 `uses`，以及 `demo` 交互演示——若插件提供主题，配色会自动预览，可省略 `demo`）。

```text title="apps/website/plugins/my-plugin/market.yaml (outline)"
category: productivity
order: 10
updated: '2026-12-05'

en:
  title: My Plugin
  tagline: One-line pitch for the card.
  summary: Short explanation shown in the hero.
  overview: Longer description of how it behaves in Atd.
  uses:
    - title: First workflow
      text: First concrete workflow it enables.
    - title: Second workflow
      text: Second concrete workflow it enables.
    - title: Third workflow
      text: Third concrete workflow it enables.
  demo:
    surface: panel
    caption: Short description of the preview.
    steps:
      - user: Example prompt or action.
      - agent: How Atd responds with the plugin on.

zh:
  title: 我的插件
  tagline: 卡片上的一句话介绍。
  summary: 详情页顶部的简短说明。
  overview: 插件在 Atd 中的详细行为说明。
  uses:
    - title: 第一个场景
      text: 第一个具体使用场景。
    - title: 第二个场景
      text: 第二个具体使用场景。
    - title: 第三个场景
      text: 第三个具体使用场景。
  demo:
    surface: panel
    caption: 预览场景的简短说明。
    steps:
      - user: 示例输入或操作。
      - agent: 开启插件后 Atd 的回应。
```

`demo` 的 `surface` 可选 `panel`、`desktop` 或 `home`，包含 1 到 7 个单键步骤，支持 `user`、`agent`、`tool`、`ask`、`blocked`、`command`、`notification`、`status` 和 `list`。

### 校验并提交拉取请求

提交拉取请求前，在 Atd 仓库本地运行网站构建来校验你的条目：

```sh
pnpm --filter @atd/website build
```

构建过程会规范化 `bundle/`、对照插件市场 schema 校验 `market.yaml` 与主题文件、打包确定性的 `.tar.gz` 归档、为 `catalog.json` 计算 SHA-512 SRI 哈希，并预渲染中英文插件页面。构建通过后，向 `JUNERDD/Atd` 提交包含 `apps/website/plugins/<slug>/` 目录的拉取请求，并简要说明插件的功能。
