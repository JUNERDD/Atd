# Task Shard: Unattended Windows 11 Session-1 Host Bootstrap

Shard: 01-windows-host-bootstrap

## Objective And Scope

交付一套面向**独立 Windows 11 真机**的可重复、幂等初始化与洁净复位脚本，把一台独立的 Windows 真机一次性配置为**专用测试账号、开机直进已解锁 Session 1 交互桌面、永不锁屏休眠、具备稳定显示输出与 VB-Cable 虚拟声卡、且每轮测试前后可秒级清理残留状态**的无人值守测试宿主。

本分片只交付真机初始化与复位脚本，不包含任何云平台建机逻辑，也不修改 `Atd.exe` 业务逻辑。

## Target Files And Contracts

- `ops/windows-e2e/host/bootstrap-win11.ps1` - 独立真机幂等工具链初始化脚本：安装/校验 Git、Node 24（匹配 `.node-version`）、pnpm 12（匹配 `package.json` `packageManager`）、PowerShell 7、Rust + MSVC Build Tools + Windows SDK（直接调用 `apps/windows/packaging/release/native-tools.ps1` 保持与 CI 工具链完全一致）、FFmpeg、Chrome、VB-Cable 虚拟声卡，以及可选的 Virtual Display Driver（当真机未接实体显示器或 HDMI/DP 假负载时启用）
- `ops/windows-e2e/host/configure-session1.ps1` - 创建/配置专用本地测试账号（默认 `atd-e2e`，与日常用户隔离）、配置 Sysinternals Autologon 开机免密进入 Session 1、通过 `powercfg` 与注册表禁用锁屏/屏保/息屏/自动睡眠，并生成 `disconnect-keep-console.ps1`（人工临时连 RDP 排障后安全交还本地 Console 不锁屏）
- `ops/windows-e2e/host/reset-test-account.ps1` - 每次测试前后的幂等清理脚本：结束残留 `Atd*` / `atd-*` 进程、卸载 `com.junerdd.ai.dev` 与 `com.junerdd.ai` MSIX、移除临时开发证书（`CN=Atd Windows Local Development`）、清理测试注册表动词与 `%TEMP%\atd-*` 临时目录，确保连续多轮回归满足 `m7-native.ps1`、`board-native.ps1` 与 `installation-smoke.ps1` 的洁净账号前提
- `ops/windows-e2e/host/health-probe.ps1` - 输出结构化 JSON 诊断探针：`osCaption`、`build`、`productType`（必须为 `1`）、`arch`、`sessionId`（必须 `> 0`）、`userInteractive`（必须 `true`）、`isLocked`（必须 `false`）、`gpuName`、`displayResolution`、`dpiScale`、`audioEndpoints`、`ffmpegEncoders`

## Task Todos

- [ ] 编写 `ops/windows-e2e/host/bootstrap-win11.ps1`（新建；工具链部分复用现有 `apps/windows/packaging/release/native-tools.ps1`，支持 `-Arch x64|arm64` 与 `-InstallVirtualDisplay` 开关，不引入冗余安装逻辑）。
- [ ] 编写 `ops/windows-e2e/host/configure-session1.ps1` 与 `disconnect-keep-console.ps1`（新建；完成专用测试账号、Autologon、电源与防锁屏策略配置，保证真机重启后零人工操作即可进入已解锁的 Session 1）。
- [ ] 编写 `ops/windows-e2e/host/reset-test-account.ps1`（新建；完整覆盖进程、MSIX、临时开发证书、Explorer 注册表项与临时目录的幂等清理）。
- [ ] 编写 `ops/windows-e2e/host/health-probe.ps1`（新建；作为每次 E2E 编排与远程触发前的强制预检入口，自动识别真机显卡型号与可用 FFmpeg 硬编/软编器）。

## Verification

- 在独立 Windows 11 真机上运行 `bootstrap-win11.ps1` -> `configure-session1.ps1` -> 重启真机（不人工登录、不连 RDP）。
- 重启 60 秒后执行 `health-probe.ps1`，确认 JSON 返回：`productType === 1`、`build >= 22621`、`sessionId > 0`、`userInteractive === true`、`isLocked === false`、`displayResolution >= 1920x1080`、`audioEndpoints` 含 VB-Cable（或真实播放设备）且 `ffmpegEncoders` 非空。
- 故意创建残留进程/临时目录后执行 `reset-test-account.ps1`，确认幂等清空且退出码为 `0`。
- 在本地用 `pwsh` AST 语法解析器校验所有 `.ps1` 文件零语法错误。
