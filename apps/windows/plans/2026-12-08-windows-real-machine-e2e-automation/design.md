# Design Spec: Windows Real-Machine Automated Testing And Visual Evidence Pipeline

## Architecture Overview

本方案面向**独立 Windows 11 真机**，采用**“触发层与 Session-1 执行层解耦 + 外部独立录屏取证 + 确定性双层驱动（Playwright CDP + Windows UIA）”**四层架构，全部落地于 `feat/windows-port` 分支：

1. **Trigger & Retrieval Layer（远程一键触发与证据回传层）**：
   - 支持双入口：**开发机一键 CLI**（局域网 IP 或 Tailscale 内网直连真机，日常改完代码秒级起测）与 **GitHub Actions `workflow_dispatch`**（PR/发版前统一归档 Artifacts，并直接承接现有 `windows-update-rehearsal.yml`）。
   - 零手工拷贝代码或手动拉日志：自动触发真机检出目标 commit、执行指定 Profile、流式打印实时日志，结束后自动压缩并拉回完整证据包。
2. **Real-Machine Session-1 Desktop Layer（独立真机无人值守桌面层）**：
   - 在独立 Windows 真机上创建专用测试账号（如 `atd-e2e`），配置 Sysinternals Autologon 开机免密进入 **Console Session 1**，并禁用锁屏、屏保与系统睡眠。
   - 通过真机物理显示器（或 HDMI/DP 假负载 / Virtual Display Driver）保持持续 1920×1080@60Hz DWM 输出；配装 **VB-Cable 虚拟声卡** 确保音频与进程回环测试不依赖物理音箱/麦克风。
   - 在 Session 1 开机自启轻量 **Session-1 Task Agent**（仅绑定内网/Tailscale IP + Bearer Token）与/或**交互模式 GitHub Self-Hosted Runner**（`.\run.cmd`，严禁安装为 Windows Service）。
3. **External Visual Evidence Layer（独立外部录屏与截图取证层）**：
   - 运行于 `Atd.exe` 进程树之外，由测试编排器生命周期托管。
   - 自动探测真机可用编码器（`h264_nvenc` -> `h264_amf` -> `h264_qsv` -> `libx264`），按场景录制 **MP4 视频**（及可选全程总览录像），并在每个场景前后检查点与任意失败瞬间自动采集 **全桌面 PNG + WebView2 DOM PNG**。
   - 运行结束自动生成自包含的 **`evidence/index.html` + `evidence/report.json`**（内嵌时间轴、通过率、硬件/DPI 元数据、截图画廊、MP4 播放器与脱敏日志），拉回开发机双击即可在 30 秒内完成视觉回放。
4. **Deterministic Test Suite Layer（零 Agent 电脑操作的确定性测试套件）**：
   - **Tier A（既有底座与原生夹具编排）**：统一编排 `check:windows`、`smoke.mjs`、`run-signed-fixture.mjs`、`windows.ps1`、`native-delivery.ps1`、`run-browser-products.ps1`、`m7-native.ps1`、`board-native.ps1`、`verify-app.mjs`。
   - **Tier B（真实应用全链路 UI + 原生 E2E）**：启动真实 `agent-service` + 真实 `Atd.exe`（加载真实 `apps/desktop` React 渲染器），通过工作区既有 `playwright-core`（CDP）驱动前端面板/设置/i18n/Composer，配合 Windows UI Automation（PowerShell/.NET UIA 辅助模块）驱动原生窗口、划词写回、保护窗口矩阵、Toast 冷启动、Explorer 上下文菜单与 VB-Cable 音频回环录屏校验。
   - **Tier C（发版前安装与更新演练）**：无缝对接现有 `rehearse-r2-update.ps1` + `installation-smoke.ps1` + `uninstall-reinstall.ps1`，外挂全流程录屏取证。
   - **Tier D（极简人工尾项，仅发版前执行）**：仅保留 Windows OS 安全边界强制拦截的 2–3 项（`GraphicsCapturePicker` 系统授权弹窗、`Win+W` Widgets Board 视觉确认、UAC），其余全部无人值守自动完成。

```mermaid
flowchart TD
  trigger["Dev Machine CLI Or GitHub Actions"] --> healthCheck["Check Real-Machine Session-1 Health Over LAN Or Tailscale"]
  healthCheck --> syncCode["Sync Target Git Ref Into Isolated Workspace"]
  syncCode --> cleanReset["Reset Disposable Test Account State And Temp Data Dir"]
  cleanReset --> startRec["Start External FFmpeg MP4 Recorder In Session 1"]
  startRec --> tierA["Tier A: Existing Native Suites (smoke, driver, capture, m7, chrome)"]
  tierA --> tierB["Tier B: Real App E2E (Playwright CDP + Windows UIA + VB-Cable)"]
  tierB --> tierC["Tier C: Optional Installed R2 Full/Delta Update Rehearsal"]
  tierC --> stopRec["Stop Recorder And Collect Logs, Screenshots, MP4"]
  stopRec --> buildReport["Generate Self-Contained HTML And JSON Evidence Bundle"]
  buildReport --> pullBack["Download Evidence Bundle To Dev Machine Or CI Artifacts"]
```

## Contracts And Data Flow

### 1. Session-1 Task Agent 接口契约（仅限局域网 / Tailscale / Loopback）

为彻底规避 SSH Session-0 隔离问题，在独立真机的 Session 1 开机自启一个极简、无公网暴露的 HTTP 控制服务（`apps/windows/e2e/host/session-agent.mjs`，显式绑定内网/Tailscale IP，校验预共享 Bearer Token）：

- `GET /health` -> `{ ok: true, sessionId: number, userInteractive: boolean, isLocked: boolean, desktopWidth: number, desktopHeight: number, dpiScale: number, gpuName: string, encoders: string[], audioEndpoints: string[], activeRunId: string | null }`
  - 任何测试开始前强制校验 `userInteractive === true && sessionId > 0 && !isLocked && desktopWidth >= 1280`，不满足立即快速失败并给出明确诊断。
- `POST /runs` -> 请求体 `{ ref, profile: "quick" | "full" | "release-rehearsal", recordVideo: "always" | "on-failure" | "per-scenario", scenarios?: string[] }` -> 返回 `{ runId }`；同一时间仅允许 1 个活跃运行，防止桌面焦点与单实例互斥锁冲突。
- `GET /runs/:runId/stream` -> SSE 实时流式推送日志行与阶段事件（`scenario.start`、`checkpoint.screenshot`、`scenario.end`）。
- `GET /runs/:runId/bundle.zip` -> 下载完整证据归档（`report.json`、`index.html`、`videos/*.mp4`、`screenshots/*.png`、`logs/*`）。

### 2. 视觉证据包目录与 Schema 契约

每次运行在 `%TEMP%\atd-e2e-runs\<runId>\` 下产出固定结构，全部采用相对路径引用以便传回开发机后离线浏览：

```text
atd-e2e-<runId>/
├── report.json                 # 结构化机器可读结果（供 CI / 脚本断言）
├── index.html                  # 单文件零外链静态报告页（直接双击在浏览器打开）
├── metadata.json               # OS Build、架构、真机 GPU、编码器、DPI、Git SHA、耗时
├── videos/
│   ├── 00-full-session.mp4     # 可选：全程低码率概览录像（15fps H.264）
│   └── <scenario-id>.mp4       # 按场景切分录像（24-30fps，便于精准回放）
├── screenshots/
│   ├── <scenario-id>-01-before.png
│   ├── <scenario-id>-02-after.png
│   ├── <scenario-id>-webview.png
│   └── <scenario-id>-FAILURE.png
└── logs/
    ├── orchestrator.log
    ├── agent-service.log
    ├── webview2-console.jsonl
    └── <scenario-id>.stdout.log
```

`report.json` 核心字段：

```json
{
  "schemaVersion": 1,
  "runId": "20261208-183000-a1b2c3",
  "gitSha": "0123456789abcdef",
  "profile": "full",
  "host": {
    "osCaption": "Microsoft Windows 11 Pro",
    "build": 26100,
    "arch": "x64",
    "productType": 1,
    "sessionId": 1,
    "userInteractive": true,
    "gpu": "Detected Physical GPU",
    "encoder": "h264_nvenc",
    "display": "1920x1080@100%"
  },
  "summary": { "total": 14, "passed": 14, "failed": 0, "skipped": 0, "durationMs": 360000 },
  "scenarios": [
    {
      "id": "webview-real-app-panel",
      "tier": "B",
      "status": "passed",
      "durationMs": 15200,
      "video": "videos/webview-real-app-panel.mp4",
      "screenshots": ["screenshots/webview-real-app-panel-01-panel.png"],
      "logs": ["logs/webview-real-app-panel.stdout.log"],
      "error": null
    }
  ]
}
```

### 3. 确定性双层 UI 驱动契约（WebView2 CDP + Windows UIA）

```mermaid
sequenceDiagram
  participant Orch as E2E Orchestrator (Session 1)
  participant Rec as External FFmpeg Recorder
  participant App as Atd.exe + agent-service
  participant CDP as Playwright Core (CDP)
  participant UIA as Windows UIA Helper

  Orch->>Rec: Start scenario MP4 recording
  Orch->>App: Spawn isolated service + Atd.exe (loopback CDP port)
  Orch->>UIA: Wait for Atd native window HWND and verify visible bounds
  Orch->>CDP: connectOverCDP("http://127.0.0.1:<port>")
  CDP->>App: Assert Panel ready, open Settings, switch language, verify bridge
  CDP-->>Orch: Save WebView2 PNG + console/pageerror JSONL
  Orch->>Rec: Capture full-desktop PNG checkpoint
  Orch->>UIA: Verify native tray, selection edit matrix, explorer, toast activation
  UIA-->>Orch: Structured element assertions + exit status
  Orch->>App: Graceful shutdown and verify zero orphan child processes
  Orch->>Rec: Finalize scenario MP4 and flush metadata
```

- **前端驱动**：直接复用工作区已有 `playwright-core`，通过 WebView2 loopback CDP 附着到真实 `Atd.exe` 窗口，断言 React 渲染、i18n 切换（`en`/`zh-CN`）、IPC 桥接往返、零未捕获 `pageerror` 与零 5xx 请求。
- **原生驱动**：通过自包含 PowerShell 7 / C# inline `Add-Type` UIA 助手（`apps/windows/e2e/lib/uia.ps1`，零额外二进制构建依赖），基于 `System.Windows.Automation` 定位 HWND、验证窗口置顶/透明/保护属性（`GetWindowDisplayAffinity`）、驱动 `selection-sample.ps1` 合成 Edit 窗口验证普通/分层/受保护矩阵、激活 Toast 并检查托盘与单实例唤起。
- **音频回环自动验收**：由 PowerShell 播放 3 秒已知频率合成 WAV 到 VB-Cable 播放端点，驱动录屏/录音测试并用 `ffprobe` + FFmpeg `volumedetect` 断言产出 MP4 同时包含有效视频轨与非静音音频轨（平均音量 > -60 dB）。

### 4. 三档测试 Profile 设计

| Profile             | 触发频率     | 包含内容                                                                                                                                                                                       | 预计耗时（独立真机） |
| :------------------ | :----------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------- |
| `quick`             | 日常改代码后 | 增量 build + `smoke.mjs` + Tier B 核心 UI E2E（冷启动/面板/设置/i18n/自动截图与录屏）                                                                                                          | 3–6 分钟             |
| `full`              | 合并 PR 前   | Tier A 全量（含 `check:windows`、`run-signed-fixture.mjs`、`windows.ps1`、`native-delivery.ps1`、`m7-native.ps1`、`board-native.ps1`、`run-browser-products.ps1`）+ Tier B 全量 E2E + 音频回环 | 15–25 分钟           |
| `release-rehearsal` | 发版前       | 账号彻底复位 + `verify-app.mjs` + `rehearse-r2-update.ps1`（Full & Delta）+ `uninstall-reinstall.ps1` + 全程录屏 + 生成极简人工尾项清单                                                        | 20–30 分钟           |

## Migration And Compatibility

- **严格向后兼容现有脚本与 CI**：
  - 不破坏 `.github/workflows/ci.yml` 与 `.github/workflows/windows-update-rehearsal.yml` 的现有输入、输出与退出码。
  - 所有新增编排与 E2E 代码收口至独立目录 `apps/windows/e2e/` 与 `ops/windows-e2e/`，严格遵守每文件 ≤ 350 行限制，不引入新的生产运行时依赖。
  - `apps/windows/crates/ai-win-relay/src/environment.rs` 如需显式支持测试态 CDP 端口，严格置于 `#[cfg(debug_assertions)]` 条件编译下并校验 `ATD_WINDOWS_ISOLATED_TESTS=1` 与合法端口号，Release 构建零代码变更、零安全面扩大。
- **多台独立真机无缝扩展**：
  - 控制端 `trigger-from-mac.mjs` 通过 `--host` 与配置文件支持指向多台独立真机（例如 x64 Win11 真机、Win10 真机或 ARM64 设备），同一套编排与取证代码零改动复用。

## Failure Modes And Safeguards

1. **会话掉回 Session 0、锁屏或无显示输出导致黑屏/UIA 失败**：
   - _防护_：编排器启动即调用 `health-probe.ps1` 强制校验 `sessionId > 0 && userInteractive && !isLocked && desktopWidth >= 1280`；不满足直接报错中止，绝不空跑整套测试产出黑屏录像。
   - _规范_：提供 `disconnect-keep-console.ps1`（`tscon`）防止人工临时 RDP 排障后误锁屏；无实体显示器时强制配 HDMI/DP 假负载或虚拟显示器驱动。
2. **测试中断留下孤儿进程、脏 MSIX 包、临时证书或注册表残留**：
   - _防护_：每次运行前后执行幂等清理脚本 `reset-test-account.ps1`（杀 `Atd*` / `atd-*` 进程、卸载 `com.junerdd.ai.dev` / `com.junerdd.ai` Appx、删临时开发证书与测试动词、清空临时 `%TEMP%\atd-*` 与孤立数据目录）；并在任务完成后自动滚动清理旧证据目录（默认保留最近 10 次）防磁盘写满。
3. **FFmpeg 录屏文件损坏（被强杀未写 moov atom）**：
   - _防护_：使用 `-movflags +frag_keyframe+empty_moov` 与优雅发送 `q` 退出（超时 5 秒再强杀），确保即使测试崩溃也能正常在 macOS / Windows 浏览器里播放 MP4；并在停录后用 `ffprobe` 校验有效视频帧数。
4. **真机硬件编码器差异或驱动异常**：
   - _防护_：`recorder.mjs` 启动时自动探测并按 `h264_nvenc` -> `h264_amf` -> `h264_qsv` -> `libx264` 顺序做 1 秒短试录自检，硬编失败自动无感降级到 `libx264`，绝不因显卡品牌差异阻塞测试。
5. **内网控制端口误暴露与证据泄露敏感信息**：
   - _防护_：`session-agent.mjs` 拒绝绑定 `0.0.0.0`（仅允许显式内网/Tailscale IP 或 `127.0.0.1`）并强制 Bearer Token 鉴权；测试全程使用合成文档与隔离 `AI_AGENT_DATA_DIR`，`redact.mjs` 自动脱敏所有 `Authorization` / `token` 字段。
