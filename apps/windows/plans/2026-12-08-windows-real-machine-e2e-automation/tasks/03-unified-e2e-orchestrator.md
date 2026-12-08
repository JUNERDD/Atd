# Task Shard: Unified Real-Machine Orchestrator And Deterministic UI E2E

Shard: 03-unified-e2e-orchestrator

## Objective And Scope

建立统一的真机 E2E 编排器（`apps/windows/e2e/run.mjs`），以**完全确定性、零 AI Agent 电脑操作依赖**的方式，把 `feat/windows-port` 现有的全部原生 Windows 测试套件（Tier A）与新增的真实应用 WebView2 CDP + Windows UIA 端到端场景（Tier B）和安装更新演练（Tier C）串联成单入口流水线，并为每个场景自动挂接 Shard 2 的外部录屏与截图取证。

同时明确将 Windows OS 安全边界强制人工确认的 2–3 项剥离为独立的极简尾项清单，确保常规回归 100% 无人值守。

## Target Files And Contracts

- `apps/windows/e2e/run.mjs` - 统一编排入口，支持 `--profile quick|full|release-rehearsal`、`--record always|on-failure|per-scenario`、`--scenarios <csv>`、`--out <dir>`：
  - 执行前置校验（调用 `health-probe.ps1` 强制断言 Session 1 + `ProductType == 1` + 未锁屏）；
  - 调用 `reset-test-account.ps1` 清理残留状态；
  - 按 Profile 顺序执行注册的场景列表，逐场景控制 `recorder.mjs`、抓拍前后检查点与失败瞬时截图、收集退出码与日志、最终产出 `report.json` + `index.html` 并按总结果返回标准进程退出码（`0` 全部通过，非 `0` 存在失败）。
- `apps/windows/e2e/lib/uia.ps1` - 轻量原生 Windows UI Automation 助手（内嵌 C# `System.Windows.Automation` + Win32 P/Invoke）：提供按进程 PID/标题查找 HWND、读取窗口边界与 `GetWindowDisplayAffinity`、点击原生控件、驱动合成 Edit 窗口完成划词与写回验证、检查托盘与单实例唤起，统一返回结构化 JSON。
- `apps/windows/e2e/lib/cdp.mjs` - 复用工作区已有 `playwright-core`（从 `apps/agent-service/package.json` 解析，不新增重复依赖）通过 `chromium.connectOverCDP` 连接 `Atd.exe` 的 WebView2 loopback 调试端口；封装页面附着、`console`/`pageerror` 采集、DOM 截图与确定性交互断言。
- `apps/windows/e2e/lib/app-harness.mjs` - 隔离态真实应用启停器：使用独立临时 `AI_AGENT_DATA_DIR` / `AI_ATD_HOME` 启动真实 `@atd/agent-service` 与真实 Debug `Atd.exe`（加载预构建的 `apps/desktop/dist-native` 或 loopback Vite），配置 loopback CDP 端口并保证退出时零孤儿进程。
- `apps/windows/e2e/scenarios/tier-a-existing.mjs` - 零重写复用封装现有 9 个真实套件：
  1. `pnpm check:windows`（含 `windows-ci.mjs` 的 AppContainer / Job Object / Credential Manager / DACL / file-index 正向验证）
  2. `apps/windows/scripts/smoke.mjs`（真实 WebView2 15 项桥接 + 单实例激活）
  3. `apps/windows/crates/ai-win-driver/tests/run-signed-fixture.mjs`（签名 P-256 WGC/UIA/SendInput 套件）
  4. `apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/windows.ps1`（31 条真实 Win32/DWM/MediaFoundation/OCR/热键/拼接夹具）
  5. `apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/native-delivery.ps1`（9 条交付与恢复夹具）
  6. `apps/windows/crates/ai-win-chrome-host/tests/run-browser-products.ps1`（Chrome/Edge Native Host）
  7. `apps/windows/test/m7-native.ps1`（External-Location MSIX、Explorer 动词、AUMID/PackageFullName、OCR）
  8. `apps/windows/test/release/board-native.ps1`（Windows App SDK 2.1.3 + Widgets Board MSIX）
  9. `apps/windows/scripts/verify-app.mjs`（完整打包与签名布局校验）
- `apps/windows/e2e/scenarios/tier-b-real-app.mjs` - 真实 `Atd.exe` + 真实 `agent-service` 确定性交互 E2E（每步自动截图 + 场景录屏）：
  1. **冷启动、单实例与主面板渲染**：启动真实应用，UIA 校验主窗口可见尺寸，CDP 断言 Panel 首屏无白屏、零 `pageerror`、服务健康连接并截图。
  2. **设置窗口与中英文热切换（i18n）**：CDP 打开 Settings，切换 `en` <-> `zh-CN`，断言 Panel 与 Settings 文案同步更新且无重载报错，分别截图留证。
  3. **真实原生选择与保护窗口矩阵（自动化替代 `attended-release.ps1` 的 Edit 项）**：复用 `apps/windows/test/selection-sample.ps1` 拉起 `ordinary` / `layered` / `protected`（`WDA_EXCLUDEFROMCAPTURE = 0x11`）三个合成原生 Edit 窗口，由 `uia.ps1` 确定性验证保护错误与普通写回。
  4. **Toast 冷启动激活 & Desktop Pins 持久化**：触发测试通知与桌面固定项，验证关闭应用后冷启动单实例拉起与目标还原。
  5. **VB-Cable 音频回环 + 录屏产物校验**：结合 `audio-probe.ps1` 注入合成音频并断言视频+非静音音频轨有效。
- `apps/windows/e2e/scenarios/tier-c-rehearsal.mjs` - 封装现有 `rehearse-r2-update.ps1`、`installation-smoke.ps1`、`uninstall-reinstall.ps1` 与外部录屏，并在报告末尾自动输出剩余 2–3 项 OS 安全边界人工核对项（`GraphicsCapturePicker` 弹窗、`Win+W` 视觉确认、UAC）。
- `apps/windows/crates/ai-win-relay/src/environment.rs`（仅在实测确认 WebView2 忽略 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 时按需微调）- 严格限定 `#[cfg(debug_assertions)]` 且仅当 `ATD_WINDOWS_ISOLATED_TESTS=1` 与合法 `ATD_WINDOWS_WEBVIEW2_CDP_PORT`（`1024..=65535`）存在时附加 `--remote-debugging-port=<port>`；Release 二进制完全不含此分支。
- `apps/windows/package.json` - 新增脚本入口 `e2e:quick`、`e2e:full`、`e2e:rehearsal`。

## Task Todos

- [ ] 核查并确认 `apps/windows/crates/ai-win-relay/src/environment.rs` 对 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 的实测行为；如环境变量未生效，仅在 `#[cfg(debug_assertions)]` 路径下添加受 `ATD_WINDOWS_ISOLATED_TESTS=1` 门控的 loopback CDP 端口支持（确保文件不超过 350 行且 Release 零影响）。
- [ ] 实现 `apps/windows/e2e/lib/uia.ps1`、`apps/windows/e2e/lib/cdp.mjs`（直接复用工作区 `playwright-core`）与 `apps/windows/e2e/lib/app-harness.mjs`（严格控制单文件 ≤ 350 行）。
- [ ] 实现 `apps/windows/e2e/scenarios/tier-a-existing.mjs`、`tier-b-real-app.mjs` 与 `tier-c-rehearsal.mjs`，为每个场景接入统一检查点 PNG 截图、失败瞬间抓拍与分段 MP4 录屏。
- [ ] 实现统一编排入口 `apps/windows/e2e/run.mjs`，并在 `apps/windows/package.json` 注册 `e2e:quick` / `e2e:full` / `e2e:rehearsal`。
- [ ] 为编排器参数解析、Profile 路由与场景状态聚合补齐单元测试（`apps/windows/e2e/test/orchestrator.test.mjs`），确保可在非 Windows 机器上快速校验逻辑回归。

## Verification

- 非 Windows / 本机执行：`node --test apps/windows/e2e/test/*.test.mjs`、`pnpm format:check`、`pnpm lint`、`pnpm typecheck`。
- Windows 11 Session 1 真机执行：
  - `ATD_WINDOWS_ISOLATED_TESTS=1 pnpm --filter @atd/windows e2e:quick`（5–8 分钟内全绿，产出完整 `index.html` + 场景 MP4 + Panel/Settings 截图）；
  - `ATD_WINDOWS_ISOLATED_TESTS=1 pnpm --filter @atd/windows e2e:full`（Tier A + Tier B 全绿，且无任何孤儿 `Atd.exe` / MSIX 残留）；
  - 刻意注入一处 UI 断言失败，确认编排器返回非 `0` 退出码、自动抓拍 `*-FAILURE.png` 并完整保存可播放的故障瞬间 MP4。
