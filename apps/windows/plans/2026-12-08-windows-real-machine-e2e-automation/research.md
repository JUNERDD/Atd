# Research Notes: Windows Real-Machine Automated Testing And Visual Evidence Pipeline

## Scope And Questions

本调研基于 `feat/windows-port` 分支的真实代码（通过只读 `git show` / `git ls-tree` 核查，未切换分支或变更 Git 状态），完全聚焦于**独立 Windows 真机**场景，回答四个核心工程问题：

1. `feat/windows-port` 当前已经具备哪些 Windows 自动化测试、夹具、安装演练与 CI 能力，哪些可以直接复用？
2. 独立 Windows 真机在无人值守自动化测试时，对系统版本、交互桌面会话（Session 1）、显示输出与音频端点有哪些硬性前提？
3. 如何在**不依托开发 Agent 的电脑操作能力（LLM 视觉点屏）**的前提下，对 WebView2 前端与 Win32 原生壳实现确定性、可重复、带自动截图/录屏的端到端自动化？
4. 如何把人工干预压缩到绝对最低（仅保留 Windows OS 安全边界强制拦截的极少数交互），并实现局域网/内网一键触发、自动回传证据包与幂等干净态复位？

## Codebase Findings

### 1. 现有可直接复用的测试与验证资产（`feat/windows-port`）

| 资产路径                                                                                                                                           | 已覆盖能力                                                                                                                                                                                                         | 运行前提 / 现状                                                         | 复用结论                                                                                 |
| :------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------- | :--------------------------------------------------------------------------------------- |
| `package.json` (`check:windows`)                                                                                                                   | `pnpm check:rust` + `@atd/windows` 的 `codegen:check` / `test` / `build`                                                                                                                                           | 原生 Windows x64/ARM64；已在 `.github/workflows/ci.yml` 运行            | **直接复用**为 Tier A 底座检查                                                           |
| `apps/windows/test/windows-ci.mjs`                                                                                                                 | 强制执行 4 个跨包套件（`@atd/agent-contracts`、`@atd/plugin-kit`、`@atd/app-kit`、`@atd/agent-service`）并断言 Windows 正向用例：AppContainer 沙箱、Job Object 进程回收、Windows Credential Manager、当前用户 DACL | 需 `ATD_WINDOWS_ISOLATED_TESTS=1` 与先构建 `atd-sandbox-helper.exe`     | **直接复用**                                                                             |
| `apps/windows/scripts/smoke.mjs`                                                                                                                   | 启动真实 `Atd.exe`，连接本地 Fastify + WebSocket mock service 与本地 loopback renderer（`AI_RENDERER_DEV_ORIGIN` + `AI_AGENT_DATA_DIR`），验证 15 项 WebView2 bridge 契约与单实例激活                              | 需交互 Windows 桌面；无已有 dev 实例互斥锁冲突                          | **直接复用**并外挂录屏/截图采集                                                          |
| `apps/windows/crates/ai-win-driver/tests/run-signed-fixture.mjs`                                                                                   | 签名 P-256 `atd-computer-driver.exe` 真实窗口测试：WGC 截屏、`PrintWindow`、UIA 快照/操作、`SendInput`、焦点与密码框保护                                                                                           | 需真实交互桌面与 WDDM 图形管道                                          | **直接复用**                                                                             |
| `apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/windows.ps1`                                                                         | 跑 31 条 `--include-ignored` 真实 Win32/DWM/MediaFoundation/OCR/热键/编辑器/长图拼接夹具（不含 `-Interactive` 时纯自动）                                                                                           | 需 Win10 ≥ 19044 或 Win11 ≥ 22621 原生架构                              | **直接复用**（以非 `-Interactive` 模式编排）                                             |
| `apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/native-delivery.ps1`                                                                 | 跑 9 条截屏/录屏交付、64 MiB 恢复、冲突保护与取消回收夹具（含 `native-delivery.mjs`）                                                                                                                              | 同上                                                                    | **直接复用**                                                                             |
| `apps/windows/crates/ai-win-chrome-host/tests/run-browser-products.ps1`                                                                            | 真实 Chrome / Edge Native Messaging Host 与命名管道桥接测试                                                                                                                                                        | 需测试机安装 Chrome/Edge                                                | **直接复用**                                                                             |
| `apps/windows/test/m7-native.ps1`                                                                                                                  | External-Location MSIX（`AtdDev.Base.msix` / `AtdDev.Explorer.msix`）注册/注销、Explorer 动词注册表、进程 `GetApplicationUserModelId`/`GetPackageFullName`、OCR 图片测试                                           | 需干净测试账号 + `ATD_M7_ISOLATED_WINDOWS_TEST=1`                       | **直接复用**                                                                             |
| `apps/windows/test/release/board-native.ps1`                                                                                                       | 安装并验证官方签名的 Windows App SDK 2.1.3 运行时，构建并签名带 Widgets Board 声明的 Debug MSIX 并校验 `AppxManifest.xml` 与预览图哈希                                                                             | 需干净测试账号 + `ATD_WINDOWS_ISOLATED_TESTS=1`                         | **直接复用**                                                                             |
| `apps/windows/scripts/verify-app.mjs`                                                                                                              | 校验打包目录布局、签名、MSIX、add-ons 与安装包                                                                                                                                                                     | 需匹配架构与 `ATD_WINDOWS_ISOLATED_TESTS=1`                             | **直接复用**                                                                             |
| `.github/workflows/windows-update-rehearsal.yml` + `apps/windows/test/rehearse-r2-update.ps1` + `apps/windows/test/release/installation-smoke.ps1` | 已完整设计并实现从私有 R2 演练桶拉取签名的 Base -> Target Full/Delta 更新并验证真实安装结果；已声明 Runner 组 `runs-on: { group: atd-windows-rehearsal, labels: x64/arm64 }`                                       | 需要在线且已登录交互桌面的 Self-Hosted Windows 真机 Runner              | **直接复用**并补齐交互 Runner 与可视化证据                                               |
| `apps/windows/test/attended-release.ps1`                                                                                                           | 逐项验证普通/分层/受保护 Edit 窗口（`GetWindowDisplayAffinity = 0x11`）、WGC picker 允许/取消、Toast 冷启动、Explorer 右键、Win+W Widgets、Desktop Pins                                                            | 当前使用 `Read-Host` 阻塞等待人工输入，且硬校验 `$os.ProductType -eq 1` | **拆分复用**：将可确定性自动化的部分前移到无人值守 E2E，仅保留 OS 安全弹窗为最小人工尾项 |

### 2. 现有依赖与扩展点复用核查

- **WebView2 确定性前端驱动**：`apps/agent-service/package.json` 已声明 `playwright-core`（`1.65.1`），且 `apps/agent-service/src/computer/worker/connection.ts` 已在生产代码中使用 `chromium.connectOverCDP`。测试套件可直接复用工作区已有的 `playwright-core`，**无需引入新的重型浏览器自动化框架**。
- **WebView2 环境配置边界**：`apps/windows/crates/ai-win-relay/src/environment.rs` 通过 `CoreWebView2EnvironmentOptions::default()` 注册 `ai-app` / `ai-view` / `ai-userapp` 自定义协议并调用 `CreateCoreWebView2EnvironmentWithOptions`。Microsoft WebView2 运行时在未显式禁止时支持通过环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>` 开启 loopback CDP；如被默认选项或隔离环境覆盖，可在 `environment.rs` 中仅对 `#[cfg(debug_assertions)]` 且同时满足 `ATD_WINDOWS_ISOLATED_TESTS=1` + loopback 端口校验的 Debug 测试构建提供显式开关，**确保 Release 二进制零调试后门**。
- **外部桌面录屏与截图**：`apps/windows/crates/ai-win-shell/src/recording/mf_writer.rs` 属于被测应用内部；一旦 `Atd.exe` 崩溃、挂死或在 Velopack 更新时退出重启，内部录屏会中断。因此在独立真机上运行完全解耦的外部 **FFmpeg**（`ddagrab` / `gdigrab`，自动探测真机硬件编码器 `h264_nvenc` / `h264_amf` / `h264_qsv`，无硬编时回退 `libx264`）+ PowerShell/.NET 桌面截图是最稳妥、零耦合的取证方案。

### 3. 独立 Windows 真机的运行前提与常见陷阱

- **系统版本要求**：`attended-release.ps1` 明确校验 `$os.ProductType -eq 1`（Windows 客户端版）且 Win10 ≥ 19044 (21H2) 或 Win11 ≥ 22621 (22H2+)，架构需与待测产物一致（x64 或 ARM64）。独立 Win11 真机天然满足客户端内核、真 WDDM 显卡驱动、`Windows.Media.Ocr`、Widgets Board 与现代 Explorer 扩展。
- **必须运行在已解锁的 Session 1 交互桌面**：`rehearse-r2-update.ps1`、`installation-smoke.ps1`、`attended-release.ps1` 均强制要求 `[Environment]::UserInteractive`。即便在独立真机上，如果通过普通 SSH (`sshd`)、WinRM 或 Windows Service 模式 Runner 执行 GUI 测试，进程仍会落入无桌面的 **Session 0**，导致 WGC 截屏黑屏、UIA 找不到窗口、WebView2 无法渲染。
- **无显示器 / 无音箱接入时的硬件保持**：
  - 如果独立真机平时不接物理显示器，拔掉线后显卡可能停掉输出导致 DWM 暂停渲染；需插一个硬件 **HDMI/DP 显卡欺骗器（EDID 假负载）** 或安装 **Virtual Display Driver** 保持 1920×1080@60Hz 输出（亦可额外启用第二块 150% DPI 虚拟屏测混合缩放）。
  - 如果真机未接物理扬声器/麦克风，需安装 **VB-Cable 虚拟声卡** 确保 `recording/wasapi_audio.rs` 与 `process_loopback.rs` 始终存在合法的播放/录音端点。
- **人工排障断开 RDP 防锁屏**：真机若偶尔被开发机通过 RDP 连接查看，直接关闭 RDP 窗口会把桌面锁屏导致后续无人值守任务失败；需通过 `tscon` 脚本无锁把会话交还本地 Console，或使用不锁 Console 的远程观摩工具（如 Moonlight / VNC）。

## Constraints And Conventions

- **仓库硬规范（`AGENTS.md` & `apps/windows/AGENTS.md`）**：
  - 所有受维护的 `.ts` / `.tsx` / `.swift` / `.rs` 文件不得超过 **350 行**（含空行与注释），测试脚本同样受限；必须按职责拆分模块。
  - 代码格式遵循 `.oxfmtrc.json` / `.oxlintrc.json` / `rustfmt` / `clippy`，禁用 `any` 与静默兜底。
  - 测试数据目录与正式/开发数据隔离：测试运行必须显式设置 `ATD_WINDOWS_ISOLATED_TESTS=1` 与独立的临时 `AI_AGENT_DATA_DIR` / `AI_ATD_HOME`，并在独立真机上使用专用一次性测试账号（如 `atd-e2e`），绝不污染个人日常账号或 `%LOCALAPPDATA%\AgentService`。
  - 正式签名凭证严格留在受保护的 GitHub Environments，日常自动化 E2E 使用 `apps/windows/scripts/development-signing.mjs` 生成的临时开发签名，**绝不依赖生产签名私钥**。
- **零 Agent 电脑操作依赖约束**：
  - 严禁把“让 LLM 视觉代理通过屏幕截图点击界面”作为自动化执行手段；所有 UI 操作必须由确定性的 Playwright CDP（DOM/ARIA 定位）、Windows UI Automation（AutomationId/Name/ControlType）与既有 PowerShell/Rust 夹具驱动。
  - 录屏与截图的定位是**事后可审计证据与视觉回归验收材料**，而非控制回路的传感器。

## Open Unknowns

1. **WebView2 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 在 `ai-win-relay` 中的实测行为**：需要在 Shard 3 首次在独立真机上验证 CDP 端口是否通过环境变量直接监听 `127.0.0.1:<port>`；若被 WebView2 忽略，则按预设方案在 `ai-win-relay/src/environment.rs` 增加仅限 `#[cfg(debug_assertions)]` 的受控测试开关。
2. **独立真机的 GPU 品牌与物理显示连接状态**：不同真机可能配备 NVIDIA / AMD / Intel 显卡，且可能接实体显示器或不接显示器；Shard 1 与 Shard 2 通过 `health-probe.ps1` 与 `recorder.mjs` 自动探测硬件编码器（`h264_nvenc` / `h264_amf` / `h264_qsv` / `libx264`）与显示器分辨率，屏蔽硬件差异。
3. **发版前全洁净系统的复位粒度**：日常 `quick`/`full` 回归在独立真机专用测试账号上通过 `reset-test-account.ps1` 做秒级状态清理即可；若发版前演练需要操作系统级绝对洁净回滚，可选择在真机内额外创建一个一次性本地测试账号或在 Win11 Pro 上启用本地 Hyper-V 快照（保持为可选增强项，不阻塞主链路）。
