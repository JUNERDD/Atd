---
title: Introduction
description: What Atd is, where it appears on your Mac, how a task runs, what stays on your Mac and what goes to your model provider, and where to read next.
section: start
order: 1
updated: 2026-12-30
---

Atd is a free, open-source AI agent for macOS. It runs on your Mac and takes on the tasks you give it with the models you connect: it answers questions, writes and rewrites text, works with files and the terminal, and, with your permission, works in websites and Mac apps.

Atd has no account of its own. You connect a model provider with an account sign-in or an API key, or connect a local model. This page shows where Atd appears, how a task runs and what stays on your Mac.

## Where Atd appears

Atd runs in the background and lives in the menu bar. It comes up where you are working:

- **The menu bar icon.** Click it to show or hide the task panel. Right-click it for Atd's menu, with Settings…, Welcome Guide…, Check for Updates… and Quit Atd.
- **The task panel.** Where you ask for things and follow your tasks. Press ⌘ ⇧ Space in any app to show it, and press it again to hide it.
- **The selection toolbar.** Hold ⌥ Option while you select text in another app, and the toolbar appears beside the selection. Choose Ask Atd, or one of your commands, to work on that text.
- **Screen capture.** Press ⌘ ⇧ 2 to capture part of the screen and attach it to a message, or ⌘ ⇧ 3 to record the screen.
- **The mini panel.** A small panel on the edge of the screen that shows running tasks and approvals waiting for you. Drop files, images or text on it to add them to a message.
- **Settings.** The Atd Settings window, where you connect models and manage permissions, commands, automations, memory and extensions. Open it with Settings… in the menu bar icon's menu.

![Where Atd appears on a Mac, each part labelled with its name: the Atd icon in the menu bar, the task panel, the selection toolbar over selected text, screen capture, and the Settings window.](/media/docs/introduction/surfaces.en.webp)

The shortcuts, the panel's position, the mini panel and when the selection toolbar appears all have their settings in Settings › General.

## How a task works

A task is one request and the work Atd does for it:

1. **You ask.** Write what you want in the task panel and press Return. You can attach files and images, or start from text you selected or a screenshot.
2. **The agent works.** It plans the steps and carries them out with tools: it reads and writes files, runs terminal commands, searches the web, and uses the skills, subagents and MCP servers you add. Each task gets its own folder on your Mac for the files it makes.
3. **You follow along.** The panel shows each step as it happens, with tool activity, file changes and terminal output.
4. **It asks when it should.** Depending on the task's permission level, it waits for your approval before steps such as running a terminal command or changing a file outside its folder. When it needs to know something, it asks you a question and waits for your answer.
5. **You carry on.** When it is done, ask a follow-up in the same task, or start a new one. To stop a task while it runs, choose Stop task.

Every task has one of three permission levels:

| Permission level | What the agent does                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Manual approval  | Asks before every action except reading the task folder.                                                                                                                                                     |
| Auto approval    | Has the task's model check each action against your request. Safe actions run; risky ones still ask. New installations start here.                                                                           |
| Always allow     | Runs actions without asking, including terminal commands and files outside the task folder; a few still ask, such as saving an automation or an MCP server. Atd asks you to confirm before you switch to it. |

Change a task's permission level from the composer. Settings › Permissions sets the level that new tasks start with.

Tasks keep running when you hide the panel. The menu bar icon's tooltip and the mini panel show what is running or waiting for you, and by default Atd sends a notification when a task finishes while you aren't looking at it, or needs your approval or an answer. [Your first task](/docs/first-task) walks through one from start to finish.

## Your data and your model provider

Atd runs a local agent service that starts when you open Atd and stops when you quit it. What it keeps stays on your Mac:

- Your task history, settings and memories, and each task's folder.
- Your personal skills and subagents.
- Provider and MCP server credentials, which go in your Mac's keychain.

[Where Atd keeps your data](/docs/install#where-atd-keeps-your-data) lists the folders.

What leaves your Mac:

- **To your model provider:** your messages, the conversation so far, and the attachments and tool results the task includes. Requests go directly from your Mac to the providers you connect. Some features call your model on their own: Auto approval's check of each action, memory learning and summary titles.
- **To the web:** the agent's web searches go to DuckDuckGo, and the pages it opens come from their own sites.
- **To your tools:** tools and MCP servers reach the files and services that their configuration and the task's permission level allow.
- **For updates:** Atd checks downloads.atd.best for new versions.
- **Optional telemetry** is off by default. Choose basic usage, performance and resources, advanced features or crash summaries independently in Settings › Privacy. Earlier consent doesn’t carry over to the new format. Each daily summary includes counts and a separate random code to prevent double counting. Summaries exclude your content and device IDs. See the [Privacy Policy](/privacy).

## Where to go next

The docs have three sections:

- **Get started.** [Install and set up](/docs/install) Atd, [connect a model](/docs/models), then [hand it your first task](/docs/first-task).
- **Using Atd.** The features you use every day, starting with [commands and shortcuts](/docs/commands), then selected text and screenshots, automations, apps, skills and subagents, MCP servers, memory and computer use.
- **Plugin development.** [Plugins](/docs/plugins) add lasting commands, panels, hooks and rules to Atd. You build one in your own project, or let Atd's agent build it.
