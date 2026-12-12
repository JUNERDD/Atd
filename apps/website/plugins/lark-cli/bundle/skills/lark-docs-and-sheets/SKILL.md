---
name: lark-docs-and-sheets
description: 'Create, read, update, and export Feishu/Lark Docs, Sheets, Slides, native Markdown files, and embedded Whiteboards via lark-cli.'
---

# docs

## 场景与 Shortcut 路由

**CRITICAL：先判断场景，再读取该场景的参考文件；不要在任务开始时一次性读取全部参考文件。每个文件只在首次进入对应阶段时读取一次。**

**身份：文档操作推荐显式指定 `--as user`。**

**本地文件引用统一遵循文件访问权限：CWD 内优先使用 `@./相对路径`，其他目录使用 `@绝对路径`。XML 内的相对资源路径先查 CWD；仅文件不存在时再查源 XML 文件所在目录，同名文件以 CWD 为准。内联内容、stdin、在线文档没有源文件目录，不执行回退。**

### 文档内容

- **读取 / 摘要 — `+fetch`**：运行 `lark-cli docs +fetch --help` 确认参数后再获取文档。
- **创建 / 导入 — `+create`**：用 XML 或 Markdown 内容创建文档，或创建空文档（`lark-cli docs +create --help`）。
- **编辑 / block 直达链接 — `+update`**：语义改写、润色、重组、补写或排版均按 `lark-cli docs +update --help` 参数完成。

### 辅助能力

- **草稿初始化、解析与统计 — `+script`**：支持解析文档 URL / token 与本地 XML，统计字数并返回字符诊断；不支持 Markdown 输入（`lark-cli docs +script --help`）。
- **历史版本 — `+history-list` / `+history-revert` / `+history-revert-status`**：查询、回滚文档历史版本或检查回滚任务状态（`lark-cli docs +history-list --help`）。

### 资源、画板与思维笔记

- **插入本地素材 — `+media-insert`**：在文末插入本地图片或文件（`lark-cli docs +media-insert --help`）。
- **预览素材 — `+media-preview`**：预览文档或评论中的图片、附件或素材（`lark-cli docs +media-preview --help`）。
- **下载素材 — `+media-download`**：下载文档中的图片、附件、素材或画板缩略图（`lark-cli docs +media-download --help`）。
- **Docx 封面 — `+resource-download` / `+resource-update` / `+resource-delete`**：下载、更新或删除 Docx 封面（`lark-cli docs +resource-update --help`）。
- **画板 — [`lark-whiteboard.md`](references/lark-whiteboard.md)**：创建或更新画板时先读取画板指南；更新已有画板必须复用现有 token，禁止新建空白画板；使用 `whiteboard +update` 写入。
- **思维笔记 — `mindnotes`**：已有思维笔记使用 `lark-cli docs` 思维笔记命令（`lark-cli docs --help`）；新建思维笔记参考 [`lark-whiteboard.md`](references/lark-whiteboard.md)。

### 认证与 Scope

执行 Shortcut 时，不预读 [`lark-auth-and-workspace`](../lark-auth-and-workspace/SKILL.md) 或预跑 `auth status --verify`；仅遇到未认证、token / 身份或 scope 错误时读取该 Skill，修复后重试。认证、身份或 scope 管理请求则直接使用该 Skill。

## 不在本 Skill 范围

- **Drive 文件级操作**：找文档、导入导出、云空间文件上传 / 下载 / 权限管理 → [`lark-drive`](../lark-auth-and-workspace/references/lark-drive.md)。复制文档、创建副本或另存为副本时，按其指引使用 `lark-cli drive files copy`；不要用 `docs +fetch` + `docs +create` 重建正文。
- **独立评论操作**：添加、分页查看、回复评论或增删 reaction → [`lark-drive`](../lark-auth-and-workspace/references/lark-drive.md)；只需紧凑评论上下文时，直接使用默认 JSON 响应的 `docs +fetch`。

## Consolidated Related Domain Guides

Always ensure `lark-cli` auth status is verified (`lark-cli auth status`) and follow `lark-auth-and-workspace` for scope or identity rules.

- [`references/lark-sheets.md`](references/lark-sheets.md) — `lark-sheets` CLI guide
- [`references/lark-slides.md`](references/lark-slides.md) — `lark-slides` CLI guide
- [`references/lark-markdown.md`](references/lark-markdown.md) — `lark-markdown` CLI guide
- [`references/lark-whiteboard.md`](references/lark-whiteboard.md) — `lark-whiteboard` CLI guide
