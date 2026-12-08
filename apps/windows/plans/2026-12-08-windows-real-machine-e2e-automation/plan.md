# Windows Real-Machine Automated Testing And Visual Evidence Pipeline

Status: Draft - awaiting approval
Created: 2026-12-08
Approval: Awaiting user approval

## Summary

在 `feat/windows-port` 分支建设一套面向**独立 Windows 11 真机**的自动化测试与视觉取证流水线，核心目标为**最少人工干预、完全不依托开发 Agent 的电脑操作能力、全自动截图与 MP4 录屏取证**。在独立真机上通过专用一次性测试账号 + Autologon + 物理/虚拟显示输出 + VB-Cable 虚拟声卡维持常驻解锁的 **Session 1 交互桌面**，在 `Atd.exe` 进程外挂独立 FFmpeg 录屏（自动探测真机硬编或降级软编）与关键节点截图，统一编排仓库既有的 9 套原生测试夹具 + 新增的确定性 **WebView2 CDP（复用 `playwright-core`）+ Windows UIA** 真实应用 E2E，并支持从**开发机终端一条命令**或 **GitHub Actions `workflow_dispatch`** 直接触发真机执行并自动拉回离线自包含 `index.html` 视觉证据包。

## Plan Artifacts

- [plan.md](./plan.md) - Entrypoint plan, todos, and approval state
- [research.md](./research.md) - Codebase traces, constraints, and supporting evidence
- [design.md](./design.md) - Architecture, data/API contracts, diagrams, and migration details
- [decisions.md](./decisions.md) - Settled architectural tradeoffs, rejected options, and Q&A conclusions
- [tasks/01-windows-host-bootstrap.md](./tasks/01-windows-host-bootstrap.md) - Execution shard: Unattended Windows 11 Session-1 Host Bootstrap
- [tasks/02-visual-evidence-recorder.md](./tasks/02-visual-evidence-recorder.md) - Execution shard: External Visual Evidence Recorder And Report Bundle
- [tasks/03-unified-e2e-orchestrator.md](./tasks/03-unified-e2e-orchestrator.md) - Execution shard: Unified Real-Machine Orchestrator And Deterministic UI E2E
- [tasks/04-remote-trigger-and-ci.md](./tasks/04-remote-trigger-and-ci.md) - Execution shard: Remote Trigger, Session Agent, And CI Integration

## Clarifying Questions

- [x] 目标分支与规划范围 -> 基于 `feat/windows-port` 分支制定完整真机自动化测试计划（含自动截图与录屏），规划阶段仅写计划目录，不修改项目代码或变更 Git 状态。
- [x] 测试宿主形态 -> 直接面向**独立 Windows 真机**，已完全移除国内外云虚拟机/建机/Spot 生命周期相关内容。
- [x] 自动化驱动方式约束 -> 必须最少人工干预，且**严禁依托开发 Agent 的电脑操作能力**；全部改用确定性脚本、工作区既有 `playwright-core`（WebView2 loopback CDP）、Windows UIA 与现有 PowerShell/Rust 夹具。
- [x] 触发入口 -> 同时支持**开发机内网/Tailscale 一键 CLI**（日常 3–6 分钟快测）与 **GitHub Actions `workflow_dispatch`**（PR/发版归档并直接对接既有 `atd-windows-rehearsal` 交互式真机 Runner 组）。

## File And Code References

- `apps/windows/AGENTS.md`（`feat/windows-port`） - Windows 架构匹配、隔离测试账号、Velopack/MSIX 与发布演练规范
- `apps/windows/package.json`（`feat/windows-port`） - 现有 `test`、`smoke`、`test:native`、`test:attended` 与打包脚本入口
- `apps/windows/test/windows-ci.mjs`（`feat/windows-port`） - 4 个跨包原生正例套件（AppContainer、Job Object、Credential Manager、DACL）
- `apps/windows/scripts/smoke.mjs`（`feat/windows-port`） - 真实 `Atd.exe` + Fastify/WS fixture 的 15 项 WebView2 桥接与单实例验证
- `apps/windows/crates/ai-win-driver/tests/run-signed-fixture.mjs`（`feat/windows-port`） - 签名 P-256 `atd-computer-driver.exe` 真窗口 WGC/UIA/SendInput 测试
- `apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/windows.ps1`（`feat/windows-port`） - 31 条真实 Win32/DWM/MediaFoundation/OCR/热键/长图拼接原生夹具
- `apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/native-delivery.ps1`（`feat/windows-port`） - 9 条截屏/录屏交付与恢复夹具
- `apps/windows/crates/ai-win-chrome-host/tests/run-browser-products.ps1`（`feat/windows-port`） - 真实 Chrome/Edge Native Messaging Host 测试
- `apps/windows/test/m7-native.ps1` 与 `apps/windows/test/release/board-native.ps1`（`feat/windows-port`） - External-Location MSIX、Explorer 扩展、OCR 与 Widgets Board 原生验证
- `apps/windows/test/attended-release.ps1` 与 `apps/windows/test/rehearse-r2-update.ps1`（`feat/windows-port`） - 硬校验 `ProductType == 1` 与 `[Environment]::UserInteractive` 的安装与演练脚本
- `apps/windows/crates/ai-win-relay/src/environment.rs`（`feat/windows-port`） - WebView2 环境创建入口（CDP 端口实测与按需 Debug-only 门控位置）
- `apps/agent-service/package.json`（`feat/windows-port`） - 已声明 `playwright-core` `1.65.1`（直接复用，不新增重型浏览器依赖）
- `.github/workflows/ci.yml` 与 `.github/workflows/windows-update-rehearsal.yml`（`feat/windows-port`） - 既有 Windows CI 与 `atd-windows-rehearsal` 交互式 Runner 组配置

## Plan Todos

- [ ] **Shard 1 — 独立 Win11 真机 Session-1 初始化与洁净复位**（详见 [tasks/01-windows-host-bootstrap.md](./tasks/01-windows-host-bootstrap.md)）：交付真机一键初始化与复位脚本（复用 `native-tools.ps1`，配置专用测试账号、Autologon、防锁屏/防休眠、物理/虚拟显示输出、VB-Cable 虚拟声卡、`reset-test-account.ps1` 与 `health-probe.ps1`）。
- [ ] **Shard 2 — 独立外部录屏、截图与视觉报告模块**（详见 [tasks/02-visual-evidence-recorder.md](./tasks/02-visual-evidence-recorder.md)）：新建解耦于 `Atd.exe` 的 FFmpeg MP4 录屏器（自动探测真机 NVENC/AMF/QSV 硬编并支持 `libx264` 降级、分段 moov 防崩溃损坏）、Session-1 PNG 截图助手、VB-Cable 音频回环探针、日志脱敏器与离线单文件 `index.html` + `report.json` 报告生成器。
- [ ] **Shard 3 — 统一真机编排器与确定性 UI/原生 E2E**（详见 [tasks/03-unified-e2e-orchestrator.md](./tasks/03-unified-e2e-orchestrator.md)）：新建 `apps/windows/e2e/run.mjs`（`quick` / `full` / `release-rehearsal` 三档 Profile），无缝编排既有 9 套原生测试（Tier A），复用工作区 `playwright-core` + 轻量 `uia.ps1` 实现真实 `Atd.exe` + `agent-service` 的全链路 UI/划词/Toast/音频 E2E（Tier B）并对接 R2 更新演练（Tier C）。
- [ ] **Shard 4 — 独立真机远程触发与 GitHub Actions 集成**（详见 [tasks/04-remote-trigger-and-ci.md](./tasks/04-remote-trigger-and-ci.md)）：交付常驻真机 Session 1 的内网 `session-agent.mjs`、开发机一键触发与证据拉回脚本 `ops/windows-e2e/trigger-from-mac.mjs`、以及运行在独立真机交互式 Runner 上的 `.github/workflows/windows-real-machine-e2e.yml`。

## Grill-Me Outcome

- Transcript: Not run
- Outcome: Not run
- Summary: Skipped because standalone real-machine scope, branch target, and zero-agent-computer-use constraints are already settled in the conversation and codebase evidence.

## Build From Plan

- Ready to build: Yes
- Selected todos: All after approval (ordered Shard 1 -> Shard 2 -> Shard 3 -> Shard 4; Shard 2 and Shard 3 can be developed in parallel on `feat/windows-port` once contracts in `design.md` are approved)
- Execution notes: 审批通过后需在 `feat/windows-port` 分支（或基于该分支的新建 worktree）实施；所有新增 `.ts`/`.tsx`/`.rs` 文件严格遵守仓库 350 行上限与 `oxfmt`/`oxlint` 规则，且不在 Release 构建中引入任何测试后门。

## Validation

- 跨平台静态与逻辑校验：`pnpm format:check && pnpm lint && node --test apps/windows/e2e/test/*.test.mjs`
- 独立真机就绪校验：真机重启无人干预进入 Session 1 后运行 `pwsh -NoProfile -File ops/windows-e2e/host/health-probe.ps1`（断言 `productType == 1`、`sessionId > 0`、`userInteractive == true`、`isLocked == false`、显示分辨率 ≥ 1920×1080 且音频/FFmpeg 编码器就绪）
- 快速真机闭环：`node ops/windows-e2e/trigger-from-mac.mjs --host <win-ip> --profile quick`（跑通 `smoke.mjs` + Tier B 核心 UI E2E 并自动拉回 `index.html` + PNG + 可播放 MP4）
- 全量真机闭环：`node ops/windows-e2e/trigger-from-mac.mjs --host <win-ip> --profile full` 与 GitHub Actions `workflow_dispatch`（`.github/workflows/windows-real-machine-e2e.yml`），验证 Tier A + Tier B 全绿、故障注入可自动抓拍失败图与故障录像、Artifacts 完整归档

## Risks

- **人工排障后误锁屏或无显示器休眠**：若人工临时连 RDP 排障后直接关闭窗口或真机拔掉显示器会导致桌面锁屏/DWM 停止渲染；通过 `disconnect-keep-console.ps1`（`tscon`）、HDMI/DP 假负载或虚拟显示器驱动、以及 `health-probe.ps1` 启动前强校验缓解。
- **WebView2 环境变量被覆盖**：若 `ai-win-relay` 在特定 WebView2 运行时版本下未自动生效 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`，需在 Shard 3 启用 `#[cfg(debug_assertions)]` 门控方案并验证 Release 构建零变更。
- **多轮测试积累脏状态或撑爆磁盘**：通过每轮前后幂等执行 `reset-test-account.ps1`（清理残留进程、MSIX、开发证书与临时目录）与 `session-agent.mjs` 自动滚动清理旧录像目录（默认保留最近 10 次）兜底。
- **OS 安全弹窗不可程序代点**：Windows `GraphicsCapturePicker`、UAC 安全桌面与 `Win+W` 视觉排版受系统安全边界限制无法纯脚本绕过；本方案将其从日常回归剥离，压缩为仅发版前执行一次的 2 分钟极简人工尾项清单。

## Approval

- Status: Draft - awaiting approval
