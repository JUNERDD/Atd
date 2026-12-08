# Architectural Decisions: Windows Real-Machine Automated Testing And Visual Evidence Pipeline

## Confirmed Decisions

1. **目标分支与规划边界**：
   - 目标代码基线为 `feat/windows-port`；本阶段仅编写并校验计划目录（`apps/windows/plans/2026-12-08-windows-real-machine-e2e-automation/`），不修改业务代码、不切换或变更 Git 状态。
2. **完全面向独立 Windows 真机**：
   - 去除所有云虚拟机建机、Spot 生命周期与国内外云厂商适配逻辑；直接面向用户自己的独立 Windows 11 真机设计一次性初始化、Session-1 守护、幂等复位与远程触发链路。
3. **零开发 Agent 电脑操作依赖（Deterministic Automation Only）**：
   - 全部 E2E 控制流由版本化的脚本、工作区既有 `playwright-core`（WebView2 loopback CDP）、Windows UI Automation（PowerShell/.NET UIA）与仓库既有 PowerShell/Rust 夹具确定性驱动，**不依赖任何 AI 代理的视觉点屏或宿主机电脑操作能力**。
4. **独立外部录屏与截图取证（External FFmpeg + HTML/JSON Evidence Bundle）**：
   - 在 `Atd.exe` 进程树外部使用 FFmpeg（自动探测 `h264_nvenc` / `h264_amf` / `h264_qsv`，无硬编回退 `libx264`，分段 moov 防损坏）录制 Session 1 桌面 MP4，并结合检查点 PNG 与 WebView2 DOM 截图生成自包含 `index.html` + `report.json`。
   - 即使 `Atd.exe` 崩溃、卡死或在 Velopack 更新时重启，录屏与故障证据依然完整保留。
5. **交互桌面 Session 1 强制执行协议**：
   - 禁止通过普通 SSH Session 0 或 Windows Service 跑 GUI/桌面测试。独立真机通过专用测试账号 + Sysinternals Autologon + 物理显示器/虚拟显示器 + VB-Cable 虚拟声卡维持常驻解锁 Session 1，由 Session 1 内的轻量 Task Agent（局域网/Tailscale 直连）或交互模式 GitHub Runner（`.\run.cmd`）接单执行。
6. **最大化复用既有仓库资产（Build vs. Reuse）**：
   - **直接复用**：`playwright-core`（已在 `apps/agent-service/package.json` 声明）、`pnpm check:windows`、`windows-ci.mjs`、`smoke.mjs`、`run-signed-fixture.mjs`、`windows.ps1`、`native-delivery.ps1`、`m7-native.ps1`、`board-native.ps1`、`run-browser-products.ps1`、`verify-app.mjs`、`rehearse-r2-update.ps1` 及 `windows-update-rehearsal.yml`。
   - **最小化新建**：仅新增四块薄胶水——① 独立真机初始化与复位脚本（`ops/windows-e2e/host/`）；② 外部录屏/截图与 HTML 报告生成器（`apps/windows/e2e/lib/recorder.mjs`、`report.mjs`）；③ Session-1 任务接收器与统一编排入口（`apps/windows/e2e/host/session-agent.mjs`、`apps/windows/e2e/run.mjs`）；④ 真实应用 WebView2 CDP + UIA 场景脚本（`apps/windows/e2e/scenarios/*.mjs`）与开发机/CI 触发脚本。

## Rejected Alternatives

1. **云端建机 / 远程公有云虚拟机方案（已按用户明确指示移除）**
   - _拒绝理由_：用户已明确将在独立 Windows 真机上进行自动化测试，无需云平台建机、弹性开关机、Spot 驱逐处理或云磁盘快照编排，去掉云层可大幅简化运维复杂度并直接使用真机物理 GPU 与本地高速编译性能。
2. **使用开发 Agent 的电脑操作 / 视觉点击能力遥控测试机**
   - _拒绝理由_：用户明确要求不依托开发 Agent 的电脑操作能力；且视觉点屏非确定性高、成本高、难以接入 CI、无法做精确 DOM/IPC/进程退出码断言。
3. **复用 `Atd.exe` 内部的 `mf_writer.rs` 给自己录屏**
   - _拒绝理由_：被测程序与取证程序耦合，一旦 `Atd.exe` 崩溃、死锁或升级重启，最关键的故障瞬间会直接丢失。
4. **直接用 SSH (`sshd`) 或 Windows Service 模式 GitHub Runner 执行桌面测试**
   - _拒绝理由_：受 Windows Session 0 隔离限制，`[Environment]::UserInteractive` 为假且无活跃 DWM 桌面，所有图形/UIA/安装交互测试都会失效。
5. **引入全新的重型桌面测试框架（如 Appium / WinAppDriver / SikuliX）**
   - _拒绝理由_：引入 Java/独立驱动服务等沉重维护负担；WebView2 侧直接复用仓库已有的 `playwright-core`（CDP），原生侧仅需薄 PowerShell/.NET `System.Windows.Automation` 助手即可覆盖全部原生断言。

## Deferred Or Scoped-Out Items

1. **OS 安全边界强制人工确认的极少数项（保留为 2 分钟发版前尾项）**：
   - Windows `GraphicsCapturePicker` 系统级截屏授权选择器（OS 刻意阻断普通 UIA/模拟点击防止静默偷录）；
   - UAC 安全桌面弹窗；
   - `Win+W` Widgets Board 系统面板最终排版肉眼确认。
   - _处理方式_：所有前置构建、安装、注册与非安全弹窗断言均自动化完成，并在报告末尾自动输出剩余 2–3 项人工核对清单与快捷命令。
2. **单台真机上的可选本地 Hyper-V 多系统矩阵（Win10 / 洁净快照）**：
   - 本期主链路直接跑在独立 Windows 11 真机的专用测试账号上，确保最快落地与真实物理硬件直测；若后续需要在同一台 Win11 Pro 真机上增加 Win10 21H2/22H2 或操作系统级秒回滚快照，可作为后续增量扩展复用同一套 `apps/windows/e2e/` 套件。
