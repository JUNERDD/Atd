# Task Shard: Remote Trigger, Session Agent, And CI Integration

Shard: 04-remote-trigger-and-ci

## Objective And Scope

打通从**开发机一键命令行触发**与 **GitHub Actions `workflow_dispatch` 触发**到**独立 Windows 11 真机 Session 1 无人值守执行 -> 自动回收视觉证据包（`index.html` + 截图 + MP4）**的完整远程闭环，同时让仓库既有的 `.github/workflows/windows-update-rehearsal.yml` 直接接入该独立真机的交互式 Self-Hosted Runner。

本分片不引入任何云平台建机或开关机逻辑，专注于独立真机的稳定内网通信、任务调度、证据回传与磁盘滚动清理。

## Target Files And Contracts

- `apps/windows/e2e/host/session-agent.mjs` - 常驻于独立真机 Session 1 桌面的轻量 HTTP 控制服务（≤ 350 行，拒绝绑定 `0.0.0.0`，仅监听显式局域网/Tailscale IP 或 `127.0.0.1`，强制 Bearer Token 鉴权）：
  - 提供 `GET /health`、`POST /runs`、`GET /runs/:runId/stream`（SSE 实时日志流）、`GET /runs/:runId/bundle.zip`；
  - 接单后自动在隔离工作副本中 `git fetch` + 检出目标 commit/branch，调用 `apps/windows/e2e/run.mjs`，结束后打包证据并按策略滚动清理旧 run（默认保留最近 10 次，防止录屏文件撑爆磁盘）。
- `ops/windows-e2e/host/install-session-agent-startup.ps1` - 将 `session-agent.mjs`（以及可选的交互模式 GitHub Actions Self-Hosted Runner `.\run.cmd`）注册为测试账号登录 Session 1 时的自启任务（严禁注册为 Windows Service），确保真机开机后 30 秒内即处于待命状态。
- `ops/windows-e2e/trigger-from-mac.mjs` - 供 macOS / Linux 开发机一行命令驱动独立真机全流程（如 `node ops/windows-e2e/trigger-from-mac.mjs --host <win-lan-or-tailscale-ip> --profile quick --ref HEAD`）：
  1. 先请求 `GET /health` 确认真机处于已解锁 Session 1 且硬件/显示/音频就绪；
  2. 提交 `POST /runs` 并通过 SSE 在本地终端实时输出 Windows 端测试进度与日志；
  3. 测试结束后自动下载并解压 `bundle.zip` 到本地 `tmp/windows-e2e/<runId>/`，在终端打印汇总结果与可直接打开的 `index.html` 路径（支持 `--open` 自动用默认浏览器打开）；
  4. 按真机返回结果透传标准退出码（`0` 全部通过，非 `0` 失败）。
- `.github/workflows/windows-real-machine-e2e.yml` - 新增手动触发（`workflow_dispatch`）工作流：
  - 输入参数：`profile`（`quick` / `full` / `release-rehearsal`）、`arch`（`x64` / `arm64`）、`record_video`（`always` / `on-failure` / `per-scenario`）；
  - 直接调度到独立真机的交互式 Self-Hosted Runner（可复用 `group: atd-windows-rehearsal` 或独立 `atd-windows-e2e` 标签），在 Session 1 中运行 `apps/windows/e2e/run.mjs` 并通过 `if: always()` 上传完整视觉证据包 Artifact（`index.html`、`report.json`、`screenshots/`、`videos/`）。
- `ops/windows-e2e/README.md` - 独立真机运维与排障手册：首次真机初始化流程、无显示器假负载/虚拟屏指引、开发机单命令速查表、交互式 GitHub Runner 注册步骤与发版前 2 分钟极简人工尾项核对表。

## Task Todos

- [ ] 实现 `apps/windows/e2e/host/session-agent.mjs` 与 `ops/windows-e2e/host/install-session-agent-startup.ps1`（新建；严格绑定内网/Tailscale IP 与 Bearer Token 鉴权，支持单并发互斥、SSE 实时日志流与自动滚动清理旧录像，单文件 ≤ 350 行）。
- [ ] 实现开发机一键远程触发入口 `ops/windows-e2e/trigger-from-mac.mjs`（新建；支持多真机配置、实时日志打印、自动拉回解压证据包与退出码透传）。
- [ ] 新增 `.github/workflows/windows-real-machine-e2e.yml`（新建；不破坏既有 `ci.yml` 与 `windows-update-rehearsal.yml`，直接运行在独立真机交互式 Runner 上并强制 `if: always()` 上传视觉证据 Artifact）。
- [ ] 编写 `ops/windows-e2e/README.md` 并为 `session-agent` / `trigger-from-mac` 补齐本地 mock 集成测试（`apps/windows/e2e/test/session-agent.test.mjs`）。

## Verification

- 本地运行 `node --test apps/windows/e2e/test/session-agent.test.mjs`、`pnpm format:check`、`pnpm lint`，并校验 `.github/workflows/windows-real-machine-e2e.yml` YAML 语法。
- 独立真机重启无人干预实测：真机重启自动进 Session 1 后，在开发机执行 `node ops/windows-e2e/trigger-from-mac.mjs --host <win-ip> --profile quick`，全程人工零点击完成健康探针 -> 测试执行 -> 自动录屏截图 -> 自动拉回 `tmp/windows-e2e/<runId>/index.html`。
- 触发一次 `workflow_dispatch` 运行 `.github/workflows/windows-real-machine-e2e.yml`（`profile: full`），确认 GitHub Actions Artifacts 中可直接下载包含 `index.html`、`report.json`、`screenshots/` 与可播放 `videos/*.mp4` 的完整证据包。
