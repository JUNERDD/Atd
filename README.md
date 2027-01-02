# Atd

<img src="packages/ui/src/assets/brands/atd/app-icon.png" width="96" alt="Atd app icon" />

**A quiet, open-source AI desktop agent for macOS** — _anything, anytime, anywhere, to do._

Select text, capture your screen, ask about a page in Chrome, or press **⌘ ⇧ Space** to start a conversation. Use your choice of cloud or local models, connect tools from the built-in plugin marketplace, and pick up tasks from the desktop panel.

**macOS 15+ · Apple silicon and Intel · Signed and notarized by Apple**

[![Download Atd for Apple silicon](https://img.shields.io/badge/Download_for_Mac-Apple_silicon-111111?style=for-the-badge&logo=apple&logoColor=white)](https://downloads.atd.best/latest/Atd-arm64.dmg) [![Download Atd for Intel](https://img.shields.io/badge/Download_for_Mac-Intel-111111?style=for-the-badge&logo=apple&logoColor=white)](https://downloads.atd.best/latest/Atd-x64.dmg)

[Atd Website (atd.best)](https://atd.best) · [Features](https://atd.best/features) · [Plugins](https://atd.best/plugins) · [Docs](https://atd.best/docs) · [FAQ](https://atd.best/faq) · [Blog](https://atd.best/blog) · GitHub download mirror: [Apple silicon](https://github.com/JUNERDD/Atd/releases/latest/download/Atd-arm64.dmg), [Intel](https://github.com/JUNERDD/Atd/releases/latest/download/Atd-x64.dmg) · [Release notes](https://github.com/JUNERDD/Atd/releases/latest) · [Interface previews](#interface-previews) · [Report an issue](https://github.com/JUNERDD/Atd/issues)

[![Atd main panel on the desktop: the home screen of a new task with three active tasks (one waiting for an answer with Review, one completed, one running), command pills above the composer, its approval mode and the model, and My apps, Tasks and Settings in the header](.github/readme/main-panel.jpg)](.github/readme/main-panel.jpg)

_Interface preview of the main panel._

## Get started

1. Download the latest DMG for your Mac — [Apple silicon](https://downloads.atd.best/latest/Atd-arm64.dmg) (saved as `Atd-<version>-arm64.dmg`) or [Intel](https://downloads.atd.best/latest/Atd-x64.dmg) (saved as `Atd-<version>-x64.dmg`); both need macOS 15 or later. Open it and drag **Atd** to **Applications**.
2. Open **Atd** from **Applications**. Releases are signed with an Apple Developer ID certificate and notarized by Apple; if you are upgrading from a pre-0.11 self-signed build, macOS may ask once to reconfirm permissions or Keychain access.
3. Open **Settings → Models**, add a provider connection, and choose your default provider and model. Connect with a supported account sign-in, API key, or local endpoint.
4. Press **⌘ ⇧ Space** to open the panel. Ask a question, attach a file, or start from selected text, a screenshot, or a screen recording.

The selection toolbar asks for Accessibility access; screen capture and recording ask for Screen Recording access. Grant these in macOS when you use those features.

Atd includes what it needs to run; you do not need to install Node.js. If a task needs an external tool, that tool must be available on your Mac.

### Shortcuts

| Action                 | Default shortcut |
| ---------------------- | ---------------- |
| Show or hide the panel | ⌘ ⇧ Space        |
| Open Clipboard History | Unassigned       |
| Take a screenshot      | ⌘ ⇧ 2            |
| Record the screen      | ⌘ ⇧ 3            |
| Switch model alias     | ⌘ ⇧ M            |
| New conversation       | ⌘ N              |
| Open settings          | ⌘ ,              |
| Send a message         | Enter            |
| Insert a new line      | Shift + Enter    |

Change these in **Settings → General → Keyboard shortcuts**. You can also set the panel shortcut under **Window & startup**, the clipboard shortcut in **Clipboard History**, and both capture shortcuts in **Screenshots & recording**. The menu bar icon is another way to open the panel. In Chrome, **⌘ ⇧ K** asks Atd about the current page once [Atd for Chrome](#atd-for-chrome) is set up; change it at `chrome://extensions/shortcuts`.

## What you can do

- **Bring the right context.** Use selected text, annotated screenshots, attachments, `@` mentions for files or earlier conversations, or drag files onto the Mini Panel.
- **Capture and annotate your screen.** Mark up screenshots with shapes, arrows, Smart Shapes, spotlight, step numbers, and mosaic; pin any capture as a floating window across Spaces; stitch scrolling pages into a long screenshot; record your screen with detected steps and on-device narration (without sending the video file to the model); or run commands directly on text inside a screenshot.
- **Follow the work.** Streamed conversations show tool activity, file diffs, terminal output, web results, todo lists, and subagent activity. Continue a task with a follow-up, or stop an active run.
- **Pick up where you left off.** A new conversation opens on a home screen that lists the tasks running, waiting on you, or holding a result you haven't read, with **Review** on any that waits. Your enabled commands sit in a row above the composer.
- **Use your models.** Connect cloud, local, and custom providers—including ChatGPT plan sign-in, API keys, cloud services, and local runtimes such as Ollama, LM Studio, llama.cpp, and vLLM. Save reusable **Model aliases** that bundle a connection, model, context window, and reasoning effort, and switch them with `⌘ ⇧ M` or `/model`. For providers that report it, see how much of a coding plan or prepaid balance is left in **Settings → Models** and the composer's model menu.
- **Make work reusable.** Save commands with parameters and up to eight shortcuts. Add skills, subagents, and MCP servers individually or through plugins.
- **Explore and connect plugins.** In **Settings → Extensions → Explore**, search the [plugin marketplace](https://atd.best/plugins) for a service, skill, or theme. Follow the plugin's setup steps to sign in, enter an API key, or connect a local tool. Use **Installed** to manage connections and review updates. In a task, type `@` and select an installed plugin under **Extensions** to point Atd to its available tools or skills.
- **Build and share plugins.** Plugins can supply skills, commands, subagents, and MCP servers, as well as tools, hooks, views, color themes, menu bar items, and automations. Start from **Settings → Extensions → Add → Create → Plugin**, or use the bundled `atd` command in your own project. Share the built `.atd/build` bundle (or `plugin/` for a declarative-only plugin) via Git or npm, or submit it to the curated marketplace. See the [plugin development guide](https://atd.best/docs/plugins).
- **Answer in place.** Run a command from the selection toolbar or its shortcut: tap to use the options you picked last, or hold to choose them. Its answer can replace the selected text, go in after it or at the cursor, be copied, show in a floating Markdown card, or open in a conversation.
- **Reuse a copy.** Enable recording in **Settings → General → Clipboard History** or in **History and privacy** from the clipboard window. Open that window from the menu bar or the settings page. Click outside to dismiss it. Atd keeps the window ready for the next invocation and checks the paste target each time it opens. Press ⌘ ⇧ F to filter by type, or use ⌘ 1 through ⌘ 8 to pick a filter directly. Use ↑ and ↓ to preview a record. Press Return, double-click a record, or click **Quick paste** to paste into the original field. If Accessibility access or the destination prevents pasting, Atd copies the item. Use Copy in the menu to copy without pasting. ⌘ Return adds the record to your draft. ⌘ K opens commands for the selected text.
- **Build personal apps.** Describe a small tool and open it again from **My apps** in the task panel header. Apps can have their own window, backend, and desktop widgets. Return to the task to refine them, or open an app under **Settings → Extensions → Installed → Apps** to manage permissions and read earlier change notes in **Version history** before reverting.
- **Work across websites and apps.** Let a task request access to the websites and Mac apps it needs. Websites run in your own signed-in Chrome through **Atd for Chrome**, or in a separate browser environment. Manage that access, Atd for Chrome, browser environments, and computer-use controls in **Settings → Computer use**.
- **Run work automatically.** Schedule prompts or saved commands, react to folder changes, run when your Mac is idle, or chain work after another automation. Inspect status and run history, and pause automations from settings.
- **Keep control.** Set permissions per task, manage the shell allowlist, review stored memories, and pause memory learning.

Automations run while Atd is running. Unattended tasks decline actions that require approval instead of waiting for a response. Missed schedules can run once on return or be skipped. New installations include an editable **Consolidate memory** automation that runs at most once a day after two hours of Mac inactivity.

### Computer use

Ask Atd to work in a website or Mac app from a conversation. It requests access to the apps and sites the task needs. Open **Settings → Computer use** to review saved access, add a website or app yourself, and grant the macOS app-control and Screen Recording permissions.

Mac app control is included with Atd; choose **Add application** to make an app available. Websites need the optional browser engine from **Engines**, which works in one of two places: your own Chrome through [Atd for Chrome](#atd-for-chrome), or a browser environment for automations and sites you'd rather keep apart. For a browser environment, choose **Add browser environment**, sign in to the separate Chrome profile Atd opens, and choose which sites it may use.

Atd works in the background where the website or app supports it. In a task you start, a step that needs the foreground can briefly bring a Mac app forward, send clicks or keys without moving your pointer, and then return to the app you were using. Computer actions in automations need separate authorization and work only on websites in a browser environment—never in Mac apps or your own Chrome.

Use **Stop all** in Computer use settings to stop computer actions across tasks and automations. Disconnecting a website or app revokes its saved access; browser sign-in data is kept.

### Atd for Chrome

Atd for Chrome connects Atd to the Chrome you use every day, or another Chromium browser such as Arc. On any page, click Atd in the toolbar or press **⌘ ⇧ K** to ask about it: include the page or leave it out, and pick up to five elements on it. A card on the page shows each step and the answer as it is written; reply there to continue the task, or open the side panel to see every run in that browser. Tasks started from Chrome are listed under **Browser extension** in Tasks.

When a task needs a website, Atd can work in your signed-in Chrome, but only in the tabs it puts in its **Atd** tab group, and it asks before every submission whatever the permission level. **Take over** a tab at any point and **Hand back** when you're done; on a sign-in page, Atd asks you to sign in yourself. A site you allowed there opens in your Chrome without you naming a browser.

The extension isn't in the Chrome Web Store: Atd keeps it in a folder on your Mac and updates it with each release, and the extension reloads itself. To set it up, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick that folder, then choose **Connect…** in the extension and confirm the same code in Atd. The task panel walks you through it once, and **Settings → Computer use → Atd for Chrome** keeps the steps and lists your paired profiles.

## Interface previews

These illustrations show Atd's interfaces with sample data. Click an image to open it at full size.

### In place

<table>
  <tr>
    <th width="50%">Selection toolbar</th>
    <th width="50%">Write-back</th>
  </tr>
  <tr>
    <td width="50%"><a href=".github/readme/selection-toolbar.jpg"><img src=".github/readme/selection-toolbar.jpg" width="100%" alt="Selection toolbar above selected text, with Fix grammar's answer destinations open" /></a></td>
    <td width="50%"><a href=".github/readme/write-back.jpg"><img src=".github/readme/write-back.jpg" width="100%" alt="Selected draft text above a Fix grammar review card, with the original, rewritten answer, adjustment suggestions, and Insert and Replace actions" /></a></td>
  </tr>
  <tr>
    <td>Ask or run a command from a text selection, and choose where its answer goes.</td>
    <td>Review and refine the answer, then replace the selection or insert it after the original.</td>
  </tr>
</table>

[![Screenshot of a report with arrows, step numbers, a note, a mosaic, and the annotation toolbar](.github/readme/screenshot.jpg)](.github/readme/screenshot.jpg)

_Screenshot tool: capture an area and mark the details that matter._

### Panel and conversation

<table>
  <tr>
    <th width="50%">Conversation</th>
    <th width="50%">Mini Panel</th>
  </tr>
  <tr>
    <td width="50%"><a href=".github/readme/chat.jpg"><img src=".github/readme/chat.jpg" width="100%" alt="Conversation with a follow-up message, tool activity, response actions, and composer" /></a></td>
    <td width="50%"><a href=".github/readme/mini-panel.jpg"><img src=".github/readme/mini-panel.jpg" width="100%" alt="Mini Panel with Active tasks open: a file write waiting for approval and two tasks in progress" /></a></td>
  </tr>
  <tr>
    <td>Read the result and keep working in the same task.</td>
    <td>Follow running tasks and answer approvals from the edge of the screen.</td>
  </tr>
</table>

### Apps and connections

<table>
  <tr>
    <th width="50%">Atd for Chrome</th>
    <th width="50%">Plugin marketplace</th>
  </tr>
  <tr>
    <td width="50%"><a href="apps/website/public/media/blog/0.13.0/atd-for-chrome.en.webp"><img src="apps/website/public/media/blog/0.13.0/atd-for-chrome.en.webp" width="100%" alt="Atd’s prompt on a page in Chrome with a selected table attached to the question" /></a></td>
    <td width="50%"><a href="apps/website/public/media/blog/0.13.1/explore.en.webp"><img src="apps/website/public/media/blog/0.13.1/explore.en.webp" width="100%" alt="The Explore tab in Atd’s Extensions settings, with plugin search and categories" /></a></td>
  </tr>
  <tr>
    <td>Ask about a page in your own browser and point Atd to a specific part of it.</td>
    <td>Find a plugin in Atd, see what it adds, and follow its connection steps.</td>
  </tr>
</table>

[![Atd's live pointer filling in an expense form in its own browser profile, with the Mini Panel at the edge of the screen](.github/readme/computer-use.jpg)](.github/readme/computer-use.jpg)

_Computer use: with your permission, Atd works websites and apps with a pointer of its own._

[![My apps with Create app at the top of its app cards, alongside an independent Notes application window](.github/readme/apps.jpg)](.github/readme/apps.jpg)

_My apps: turn an idea into an app you can open again._

[![Automations settings showing memory consolidation, a folder-triggered invoice workflow, scheduled tasks, and pause controls](.github/readme/automations.jpg)](.github/readme/automations.jpg)

_Automations: scheduled tasks, folder workflows, and idle-time memory consolidation, with run status and a shared pause control._

[![Plan usage shown alongside model connections in Settings and at the top of the model picker](apps/website/public/media/blog/0.13.0/plan-usage.en.webp)](apps/website/public/media/blog/0.13.0/plan-usage.en.webp)

_Models: see the remaining plan allowance or prepaid balance for providers that report usage._

## Data and permissions

- **Local storage.** The installed app stores task history, settings, and memories in `~/Library/Application Support/AgentService`. Personal skills and agents live in `~/.atd` by default. Browser environments keep their sign-in data in separate profiles on your Mac; in your own Chrome, Atd for Chrome uses only the tabs in its Atd group, never your other tabs, bookmarks, history, or cookies.
- **Clipboard history.** Recording starts off. When enabled, Atd saves new copies locally in the `Clipboard/History` subfolder, including images and file paths. A successful copy from Atd’s screenshot, long screenshot, or recording tools is attributed to Atd. Saving or attaching without copying does not add a record. Atd stores history in SQLite and keeps images and supplied file snapshots in separate PNG files. Text of at least 1 KiB uses lossless LZFSE compression when it saves at least 10%. A local SQLite FTS5 index covers item text, file paths, types and source applications without storing a separate normalized copy of each item. Searches for single characters and pairs use the index directly. Longer searches can verify candidates against the original. The window pages through summaries, requests the selected content on demand and discards offscreen previews. Repeating the same text or image from the same source reuses its stored content. Atd can regenerate image thumbnails and display previews from the saved image. A copied recording refers to the exported video file and stops working if macOS removes that temporary file.
- **Automatic cleanup.** History has no time, item or storage limit by default. In **Clipboard History → Automatic cleanup** or the clipboard window’s **History and privacy**, set any combination of retention period, item count and storage limits. Storage counts text after compression, file paths, images and saved file snapshots. It excludes database overhead, indexes and temporary caches. Atd gradually returns unused database pages to the filesystem after large deletions. Pins count toward both limits and are exempt from automatic cleanup. Atd removes the oldest unpinned records first and asks before applying a change that would delete items. Individual capture limits and available disk space still apply. There is no separate limit on the total searchable text.
- **Clipboard privacy.** Atd skips marked secrets and some common credentials, but unmarked sensitive content can still be saved. Running a command sends the selected record to the configured model and creates a task. Adding a record to a draft waits for you to send it. Clearing history leaves the system clipboard, drafts, and tasks intact.
- **File previews.** Atd keeps the file reference for copy, paste, and task attachments. Under **Save file previews**, choose **Off**, **Supplied only** for a thumbnail included with a single copied file, or **Include recording covers** to also save the first frame of a recording copied from Atd. The last option is the default once you enable history. Snapshots count toward the same storage and retention limits and can outlive a temporary file. A snapshot cannot replace a missing original. Recording and scrolling never open files copied from other apps. When you select a file without a snapshot, Atd checks read access without requesting permission and automatically previews supported, readable local files. If access is denied on macOS 27 or later, **Allow preview** opens **System Settings → Privacy & Security → Files & Folders**. A guide follows System Settings. If Accessibility is already enabled, the guide checks for this build’s entry in Files & Folders while the page is in front. If the entry isn’t visible, use ＋ to add the running app. For the development build, press ⇧⌘G in the picker, go to `~/Applications`, and select `Atd Dev.app`. Use the info button for an existing entry. When macOS asks for a folder and the file belongs to the source app’s private container, click **Copy Folder Path** in the guide. In the picker, press ⇧⌘G, paste with ⌘V and press Return. Confirm only that app’s **Data** folder. This button replaces the system clipboard with the folder path without recording it in history. A list entry alone doesn’t confirm file access. While the guide is visible, Atd checks the selected file’s read permission without opening it. When Atd detects that the file has become readable, the guide closes and the clipboard returns to the selected record to retry the preview. If macOS doesn’t report the change, click **Return to Clipboard** to retry manually. Closing the guide stops the checks. To grant access to one file, choose **Just this file** in the clipboard window. On earlier systems, use the picker to select the file or confirm the matching source app’s **Data** folder until Atd quits. Atd only previews selected records, never scans the folder, and keeps up to eight temporary previews in memory until you close the panel.
- **Clipboard icons.** Atd reuses source app icons by bundle ID and prepares both sizes of macOS file and folder icons by type without opening the files. **Fetch website icons online** is off by default. Atd checks the local icon cache first. **When shown** fetches icons for visible links. **On copy** can also fetch them in the background as new links are recorded. Atd requests `/favicon.ico` over HTTPS directly from the public site. The site can see your IP address and the request time. Atd sends no clipboard path, query, or credentials. Turning the option off or clearing history removes the icon cache.
- **Model and tool access.** Requests go to the model providers you configure. Tools and MCP servers can access the files or external services allowed by their configuration and the task's permissions.
- **Credentials.** Provider and MCP credentials are stored in your Mac’s keychain.
- **Approval controls.** Each task can use Manual approval, Auto approval, or Always allow; new installations start on Auto approval, which still asks when an action looks risky. Always allow still asks for a few actions, such as saving an automation or an MCP server. Settings also owns the shell allowlist and memory-learning controls.
- **Plugins.** When a plugin requires review, Atd shows its contents and requested access before installation. New plugins that go through review start switched off and ask for their permissions when enabled. Some marketplace plugins can be used after their connection steps. An update gains additional access after you accept it. Plugin code runs in a sandbox and reaches only declared hosts, unless you choose **Trust this plugin** for a plugin you installed from your Mac or built in Atd.
- **Lifecycle and diagnostics.** Atd starts its local agent service when you open the app and stops it when you quit. To troubleshoot permissions, toolchains, or network issues, open **Diagnostics** beside **About** in Settings to run the 7-layer Doctor, test live probes without recording text or pixels, or preview and export a redacted support bundle (it includes a redacted tail of Atd for Chrome's log); **Export Diagnostics…** and **Show Service Logs** are also available from the menu bar menu.

## Local development on macOS

Use one Xcode that runs on your Mac. The build and formatting baseline is Xcode 26.3
(`.xcode-version`). Xcode 27.3 is the compatibility target. Open Xcode once to install its
components. With multiple copies installed, set `DEVELOPER_DIR` for the current shell before
running any commands, for example `export DEVELOPER_DIR=/Applications/Xcode_27.3.app/Contents/Developer`.
Use the actual app path on your Mac. This leaves the system default unchanged.

Install Node.js (`.node-version`), the pnpm version in `package.json` (or enable Corepack),
Rust via rustup, and XcodeGen. SwiftLint is needed for the full Swift checks. Run these commands
from the repository root.

```sh
rustup toolchain install
pnpm install --frozen-lockfile
pnpm run doctor
pnpm dev
```

For a read-only check before installing dependencies, run `node scripts/doctor.mjs`. Missing
workspace packages are expected at that stage. After installation, `pnpm run doctor` checks
the active toolchain, Rust target for your Node architecture, and key workspace dependencies.
Plain `pnpm doctor` runs pnpm's own diagnostics.

`pnpm dev` starts the service and renderer and opens Atd Dev. Use the native app for the UI.
Stop the development session with Control-C. The first build uses a local development
certificate and keeps its data separate from the installed app.

### Toolchain checks

CI runs `pnpm check:swift` on the baseline and runs the same Swift tests and Debug build
on the [Xcode 27 runner](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md).
While that image lacks 27.3, automatic runs use 27.2 with a warning and record the selected
version in the job summary. To require both exact versions, run the CI workflow manually with
`require_exact_xcode` enabled. Keep formatting and generated Swift changes on the baseline.
The WebKit selection test requires Accessibility access for the process running the tests.

## Contributing

Read the [contributor guidelines](AGENTS.md) before making changes, and submit a pull request targeting `main`. Include reproduction steps and the expected result when [reporting an issue](https://github.com/JUNERDD/Atd/issues).

## License

Atd is released under the [MIT License](LICENSE). Code adapted from other projects keeps its own license: the [AI Elements](packages/ui/src/components/ai-elements/LICENSE) components (Apache-2.0), the memory engine's files from [pi-hermes-memory](licenses/pi-hermes-memory-LICENSE) (MIT), and the background computer-use driver (`apps/macos/Sources/AIComputerDriver`), written in Swift after recipes from [open-computer-use](licenses/open-computer-use-LICENSE), [yabai](licenses/yabai-LICENSE), [Peekaboo](licenses/peekaboo-LICENSE) and [Cua Driver](licenses/cua-driver-LICENSE) (all MIT). The PDF character maps in `apps/agent-service/vendor/pdfjs-cmaps`, taken from pdf.js, keep Adobe's [BSD-3-Clause license](apps/agent-service/vendor/pdfjs-cmaps/LICENSE). Third-party library licenses and notices shipped with the macOS app are collected in [`licenses/`](licenses/).

The license covers the code, not the Atd name and logo, nor the logos of other companies and services in `packages/ui/src/assets/brands`, which remain their owners' trademarks.

Developer setup: [macOS signing, notarization and migration to a new Mac](apps/macos/SIGNING.md).
