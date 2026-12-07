---
title: Install and set up
description: Check requirements, install Atd, grant macOS permissions, check system health in Diagnostics, and see how updates and local data work.
section: start
order: 2
updated: 2026-12-05
---

Atd installs like most Mac apps: download the installer for your Mac, drag Atd to Applications and open it. A welcome guide then sets up the shortcut, the permissions and a model with you. This page also covers the menu bar icon, updates and where Atd keeps your data.

## Requirements

- macOS 15 or later.
- A Mac with Apple silicon or an Intel processor. Each has its own installer. To see which one you have, choose Apple menu › About This Mac: a Mac with Apple silicon lists a Chip, an Intel Mac lists a Processor.
- A model to connect: an account sign-in with a provider, an API key, or a local model. Atd has no account of its own.
- Nothing else. Atd includes everything it needs to run, so you don't install Node.js. Only the outside tools a task uses must already be on your Mac.

## Download and install

1. Download the installer for your Mac: [Apple silicon](https://downloads.atd.best/latest/Atd-arm64.dmg) or [Intel](https://downloads.atd.best/latest/Atd-x64.dmg). It saves as `Atd-<version>-arm64.dmg` or `Atd-<version>-x64.dmg`.
2. Open the downloaded file and drag Atd to the Applications folder.
3. Open Atd from Applications.

Releases are signed with an Apple Developer ID certificate and notarized by Apple, so macOS verifies Atd when you first open it. The same installers are on the [GitHub releases page](https://github.com/JUNERDD/Atd/releases).

If you install the Intel build on a Mac with Apple silicon, Atd moves to the Apple silicon build with its next update.

## Windows installation and updates

The download section lists Windows installers when a release is available. Windows 10 requires version 21H2 or later, and Windows 11 requires 22H2 or later. Find **System type** in Settings → System → About, choose x64 or ARM64, and run Setup.exe for your user account. The app uses WebView2. Press Ctrl + Shift + Space to open the panel.

The release stores app data in `%LOCALAPPDATA%\AgentService` and personal skills under `%USERPROFILE%\.atd`. Development builds use a separate data directory. Let active tasks finish before installing an update. Uninstalling preserves user data.

## The welcome guide

The first time you open Atd, the Welcome to Atd window opens. Choose Get Started, or press Return, and go through its steps:

| Step              | What you do                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Welcome           | See what the guide sets up, and choose Atd's language under Language: English or 简体中文.                                                                                                  |
| Shortcut          | Press ⌘ ⇧ Space to show the task panel, and again to hide it. To use other keys, click the keys under Panel shortcut and press a new combination, or double-tap a modifier key.             |
| Selection toolbar | Choose Open System Settings and allow Device Control and Data Access (Accessibility on earlier macOS versions). Then hold ⌥ Option and select some of the practice text to see the toolbar. |
| Screen capture    | Choose Open System Settings and allow Screen Recording. The step also shows the Take screenshot (⌘ ⇧ 2) and Record screen (⌘ ⇧ 3) shortcuts, and what confirming a screenshot does.         |
| Models            | Choose Connect a Provider…, and Settings › Models opens on top of the guide. Add an API key, sign in to a provider or connect a local model, and choose a default model.                    |
| More features     | A short look at computer use, extensions and memory, apps and views, and automations and the mini panel.                                                                                    |
| All set           | See which steps are done, and choose Do it now for any that are still open. Turn on Open Atd at login to start Atd when you log in to your Mac, then choose Start Using Atd.                |

Continue stays unavailable until a step is done. Choose Later to move on without it, or Back to return to the previous step. Everything the guide sets up can also be done later in Settings.

Closing the guide ends it. If you quit Atd before you finish, the guide picks up where you left off the next time Atd opens. To go through it again, choose Welcome Guide… in the menu bar icon's menu.

## Permissions

Atd asks for a macOS permission when a feature first needs it. Each one unlocks something specific:

| Permission in System Settings                                            | What it unlocks                                                                                                             | When Atd asks                                                           |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Device Control and Data Access (Accessibility on earlier macOS versions) | The selection toolbar reading the text you select and putting answers back; computer use reading and operating app controls | In the welcome guide, or when you first use a feature that needs it     |
| Screen & System Audio Recording                                          | Screenshots, long screenshots and screen recordings; pictures of the apps computer use works in                             | In the welcome guide, or the first time you take a screenshot or record |
| Microphone                                                               | Sound and narration in a screen recording                                                                                   | The first time you record the screen with the microphone on             |
| Speech Recognition                                                       | Transcribing what you say in a screen recording, on your Mac                                                                | The first time Atd transcribes a recording's narration                  |
| Notifications                                                            | Alerts when a task finishes or needs you, and from automations                                                              | The first time Atd has something to notify you about                    |
| Files & Folders                                                          | Reading a file you attach from Desktop, Documents or Downloads                                                              | When you attach a file from one of those folders                        |

### Grant or change a permission later

When a permission is missing, Atd shows Open System Settings next to the feature that needs it: in the welcome guide, under Selection toolbar in Settings › General, and in Settings › Computer use. System Settings opens at the right list, with a small card below its window. Drag Atd from the card into the list above it. Atd notices within a few seconds, though macOS may ask you to reopen Atd before Screen Recording takes effect.

If notifications are off, Settings › General says Notifications are turned off and offers Open System Settings. If you turn on Open at login there and macOS wants your approval, Atd asks you to approve it in System Settings › Login Items.

To check every permission at once, open [Diagnostics](#diagnostics-and-troubleshooting) in Settings. To take a permission back, turn Atd off in its list in System Settings › Privacy & Security. The feature that needs it stops working until you allow it again.

## The menu bar icon

Atd has no Dock icon unless you turn on Show in Dock in Settings › General. The Dock icon also shows while Settings or the welcome guide is open. The menu bar icon is always there:

- Click it to show or hide the task panel.
- Right-click it, or click it while you hold Control or Option, to open Atd's menu.
- Point at it to see how many tasks are running or waiting for you. If Atd's service isn't running, it says Service unavailable.

| Menu item                              | What it does                                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Show task panel, Hide task panel       | Shows or hides the task panel.                                                                                        |
| Show Mini Panel                        | Shows or hides the mini panel on the edge of the screen.                                                              |
| Settings…                              | Opens Atd Settings.                                                                                                   |
| Welcome Guide…                         | Opens the welcome guide again.                                                                                        |
| Check for Updates…                     | Checks for a new version now.                                                                                         |
| Restart Agent Service                  | Restarts the local service that runs your tasks.                                                                      |
| Show Service Logs, Export Diagnostics… | Help with troubleshooting.                                                                                            |
| Quit Atd                               | Quits Atd. If tasks are running, Atd asks first: quitting stops them, and queued tasks start the next time Atd opens. |

When the selection toolbar is set to come up when you press keys twice, the menu also has Show Toolbar for Selections.

## Diagnostics and troubleshooting

Open Diagnostics from the icon beside About at the bottom of the Settings sidebar to inspect permissions, the local agent service, shell tools, network settings and extension channels in one place. Even if the background service is offline, shell-side checks and support bundle export stay available.

### System checks

Choose Run checks to run a 7-layer Doctor check across your setup:

| Layer                         | What it checks                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| App placement & signing       | Whether Atd runs from Applications with a valid signature, native architecture and working updater   |
| macOS permissions & keychain  | Device Control and Data Access, Screen Recording, Input Monitoring, Secure Keyboard Entry, Keychain  |
| Agent service & local storage | Background service process, lock recovery, writable data directory, disk space and host lock         |
| Shell profile & CLI tools     | Login shell `PATH` resolution, bundled Node.js, `ripgrep` (`rg`) and host CLIs (`git`, `uv`, `npx`)  |
| Proxy, TLS & system clock     | System proxy alignment, child-process proxy and custom root CA trust, and local loopback IPC         |
| Add-ons, MCP & file index     | Native file index, memory index health, browser add-on, MCP/WPS bridges and Chrome extension channel |
| External connectivity         | Update mirror TLS, system clock skew and model provider endpoints (including local network access)   |

External connectivity checks are opt-in: turn on Include network & clock check before choosing Run checks. Every check reports Healthy, Attention, Failed or Skipped, and failed or warning checks offer inline actions such as Open Device Control and Data Access…, Move to Applications, Restart service or Run 10s probe.

### Interactive live probes

When the selection toolbar, a global shortcut or screen capture isn't firing as expected, run an interactive live probe in Settings › Diagnostics. Each probe listens for 10 seconds and traces the gating decision without recording your selected text, typed characters or screen pixels:

- **Selection toolbar:** select text in another app to trace the gesture, activation rule and app control permission.
- **Shortcuts & modifier handoff:** press a registered shortcut or double-tap a modifier key to verify key routing.
- **Screen capture & display arbiter:** inspect display topology, screen freeze readiness and capture lock state.

Choose Start 10s probe next to the probe you need, then trigger the action within 10 seconds.

### Export a redacted support bundle

To share troubleshooting details or inspect logs yourself, choose Export diagnostics… in Settings › Diagnostics (or Export Diagnostics… in the menu bar icon's menu). Atd opens a preview of every file to be included, showing its status and how many items were scrubbed, before anything is written to disk.

- Personal file paths, API keys, tokens and conversation content are automatically excluded or scrubbed.
- Turn on Include recent crash summaries if you want to add process names and symbol offsets from recent crashes.
- Choose Save archive… to save the redacted `.zip` support bundle.

## Updates

Atd updates itself:

- Every hour, it checks for a new version on its own and downloads it in the background. The task panel's header shows the download's progress.
- The update installs when you quit Atd. To install it right away, choose Update in the panel's header, and Atd restarts into the new version. If tasks are running, Atd asks first.
- To check now, choose Check for Updates… in the menu bar icon's menu, or Check for updates in Settings › About.
- After an update to a new stable version, Release notes in the panel's header opens what changed.

## Where Atd keeps your data

Everything Atd keeps is on your Mac. Its local agent service starts when you open Atd and stops when you quit it, so tasks and automations run only while Atd is open.

| What                                                    | Where                                        |
| ------------------------------------------------------- | -------------------------------------------- |
| Task history, settings, memories and each task's folder | `~/Library/Application Support/AgentService` |
| Your personal skills and subagents                      | `~/.atd`                                     |
| Model provider and MCP server credentials               | Your Mac's keychain                          |
| Sign-ins in computer use's browser environments         | Separate browser profiles on your Mac        |

To remove Atd, choose Quit Atd in the menu bar icon's menu, then move Atd from Applications to the Trash. That removes the app only: the folders and keychain items above stay until you delete them.

## Next steps

- [Connect a model](/docs/models), if you skipped that step in the welcome guide.
- [Your first task](/docs/first-task): ask, follow along and approve.
