# Task Shard: External Visual Evidence Recorder And Report Bundle

Shard: 02-visual-evidence-recorder

## Objective And Scope

构建独立于 `Atd.exe` 之外的**全自动桌面录屏、关键节点截图与离线 HTML/JSON 证据报告生成模块**，确保每次真机测试自动产出可回放的 MP4 视频、清晰 PNG 截图、WebView2 控制台/错误日志与结构化 `report.json`，拉回开发机后直接双击 `index.html` 即可在 30 秒内完成全流程视觉审阅。

所有新增 JS/MJS/TS 模块均严格控制在 350 行以内并遵循仓库 `oxfmt` / `oxlint` 规范。

## Target Files And Contracts

- `apps/windows/e2e/lib/recorder.mjs` - 外部 FFmpeg 录屏生命周期管理：
  - 自动探测真机可用编码器与采集方式（优先硬件编码 `h264_nvenc` / `h264_amf` / `h264_qsv`，无硬编自动降级 `libx264`；采集优先 `ddagrab` / `gdigrab`）；
  - 支持 `startScenarioVideo(scenarioId)` / `stopScenarioVideo()` 与可选全程低帧率总录像 `00-full-session.mp4`；
  - 使用 `-movflags +frag_keyframe+empty_moov` 与优雅 `q` 退出，保证测试异常中断或强杀后 MP4 依然可正常播放；
  - 停录后调用 `ffprobe` 校验产物文件非空且包含有效视频帧（防止黑屏/0 帧假录像）。
- `apps/windows/e2e/lib/screenshot.ps1` - 零外部依赖的 Session-1 桌面截图助手（基于 .NET `System.Drawing` + Win32 `BitBlt` / `GetSystemMetrics` 多屏边界），支持全虚拟桌面截图、指定 HWND 窗口区域截图与失败瞬时抓拍，直接输出无损 PNG。
- `apps/windows/e2e/lib/audio-probe.ps1` - 生成 3 秒合成测试 WAV、投放到 VB-Cable 播放端点，并调用 `ffprobe` / FFmpeg `volumedetect` 验证录屏产出的 MP4 同时包含有效视频轨与非静音音频轨（平均音量 > -60 dB）。
- `apps/windows/e2e/lib/redact.mjs` - 对日志与 `report.json` 执行统一脱敏（清除 `Bearer <token>`、endpoint auth token、临时敏感路径段）。
- `apps/windows/e2e/lib/report.mjs` - 汇总 `metadata.json`、`report.json`（严格符合 `design.md` Schema v1）并生成零外链静态网页 `index.html`（展示总体通过率、真机硬件/GPU/编码器/DPI 信息、逐场景耗时/状态徽章、内嵌 `<video controls>` 播放器、可点击放大的检查点与失败截图画廊、折叠式 stdout/WebView2 console 日志）。
- `apps/windows/e2e/test/report-and-redact.test.mjs` - 跨平台 Node 单元测试（可在 macOS/Linux/Windows 上直接运行），验证 `report.json` Schema、脱敏规则、相对路径绑定与静态 HTML 渲染。

## Task Todos

- [ ] 实现 `apps/windows/e2e/lib/recorder.mjs`（新建；复用系统 FFmpeg 进程，严禁耦合 `Atd.exe` 内部 `mf_writer.rs`；确保多品牌显卡硬编自动探测/软编降级、优雅停录、片段防损坏与 `ffprobe` 非空帧校验完备）。
- [ ] 实现 `apps/windows/e2e/lib/screenshot.ps1` 与 `apps/windows/e2e/lib/audio-probe.ps1`（新建；支持全屏与指定窗口 PNG 截图、合成音频注入与音频轨非静音断言）。
- [ ] 实现 `apps/windows/e2e/lib/redact.mjs` 与 `apps/windows/e2e/lib/report.mjs`（新建；产出相对路径自包含的 `report.json` + `index.html`，确保压缩传回开发机解压后无需本地 HTTP 服务或公网 CDN 即可离线浏览全部截图与 MP4）。
- [ ] 编写 `apps/windows/e2e/test/report-and-redact.test.mjs`（新建；用合成 fixture 测试报告生成、脱敏与失败截图高亮逻辑）。

## Verification

- 跨平台执行 `node --test apps/windows/e2e/test/report-and-redact.test.mjs` 与 `pnpm format:check` / `pnpm lint` 全部通过。
- 在独立 Windows 11 Session 1 真机上独立运行 10 秒录屏 + 2 张截图 + 音频探测自检：确认产出的 `.mp4` 经 `ffprobe` 检查帧数 > 100 且画面非全黑、在 macOS QuickTime 与 Chrome 中均可直接流畅播放，双击 `index.html` 全部缩略图与视频正常加载。
