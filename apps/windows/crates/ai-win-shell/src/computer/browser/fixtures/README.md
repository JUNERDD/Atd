# 托管浏览器回归

在 Windows 10 21H2 或 Windows 11 22H2 以上、x64 或 arm64、已解锁的标准用户桌面运行。需要 PowerShell 7.4、已安装的正式签名 Chrome 或 Edge，以及匹配此架构的 Windows Atd 打包制品。使用该制品打包的 `node.exe` 和从发行锁固定的归档解包得到的 `computer-browser`。输入未通过签名或摘要核对时，runner 会在启动任何夹具进程前退出。

从仓库根目录运行以下命令。三个摘要必须来自可信的制品记录。浏览器参数使用签名叶证书 DER 的 SHA-256，Node 参数使用最终已签名文件的 SHA-256，清单参数使用通过同一构建的归档摘要校验后从归档提取的原始 `addon.json` 字节的 SHA-256。

```powershell
pwsh -NoProfile -File apps/windows/crates/ai-win-shell/src/computer/browser/fixtures/run-worker.ps1 `
  -ChromiumExe "<Chrome 或 Edge 的绝对路径>" `
  -ChromiumPublisherSha256 "<可信发布者证书的 SHA-256>" `
  -NodeExe "<制品目录>\resources\node\node.exe" `
  -NodeSha256 "<最终签名 Node 文件的 SHA-256>" `
  -AddonRoot "<已核验并解包的 computer-browser 目录>" `
  -ManifestSha256 "<归档内原始 addon.json 的 SHA-256>"
```

成功退出码为 0。Runner 使用两台仅绑定 `127.0.0.1` 的短时 HTTP 夹具、全新的临时 Chromium profile 和正式打包的 MCP worker。两台夹具使用不同端口。Runner 核对新浏览器进程的映像、创建时间、回环监听归属和 profile 返回的调试端点，并在每次 MCP 调用前后重查归属。

- `list_pages` 找到唯一的独立夹具页面，`observe` 读到可用的 **Add marker** 按钮，报告有效文档代次，且快照中无明文密码。
- `press` 报告已派发，随后 `wait` 在同一文档看到新出现的整行 **Marker added**。
- 向第二个回环 origin 发送 `open_page` 时，worker 报 `unsupported` 且 `dispatched: false`。复查页面列表后，第二台服务器收到的页面请求仍为 0。
- worker 拒绝未知工具，既有页面标识和 URL 保持一致。
- 加上 `-VerifyInputsOnly` 用同一签名和摘要验证单独检查夹具输入。这一模式不会启动子进程。首先验证正确制品退出码为 0，再把任一摘要替换为其他 64 位十六进制值，或在测试副本中修改清单所列的任一个文件，断言命令非零退出并报对应校验失败。

这条 runner 覆盖打包 worker 的真实入口。M6 壳额外的同源页面路径、run/task 归属、旧文档引用和回环监听校验由 Windows Rust 夹具覆盖。

```powershell
cargo test -p ai-win-shell --bin atd-shell -- computer::provider::browser
```
