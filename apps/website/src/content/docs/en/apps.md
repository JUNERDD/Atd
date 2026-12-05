---
title: Apps
description: Ask Atd to build a small app of your own, open it from My apps, pin its widgets to your desktop, and change, revert or delete it whenever you like.
section: use
order: 4
updated: 2026-12-05
---

An app is a small tool that Atd builds for you and keeps, such as a habit tracker or a budget sheet. It opens in its own window, can keep data and use AI through a backend that runs on your Mac, and can put widgets on your desktop. You describe what you want, Atd writes, builds and tests it, and you change it later by asking again.

## Ask Atd for an app

1. In the task panel's header, choose My apps, then Create app. A new task opens, ready for your description.
2. Describe the tool: what it's for, what it keeps, and what you do with it.
3. Answer Atd's questions, if it has any. It asks at most three, and only about what would change what the app does, such as what it keeps or whether it needs AI or the web. It chooses the name, look and layout itself.
4. Wait while Atd writes, builds and tests the app. Its last message says what the app does, what it checked and what it couldn't check, such as the window itself.
5. Choose Open on the app's card in the conversation.

```text
Build me a reading list. I add a book with its title and author, mark it
as reading or finished, and see how many books I finished this year.
```

You can also start from Settings › Extensions › Add, choosing App under Create, or simply describe the tool in any task. Ask for the smallest version that does the job: each later change becomes a new version, and a small first version is ready sooner.

Building is an action like any other in a task. With Manual approval, Atd asks before each build is published, and the request lists what the app may use, with its reasons, and the internet sites its backend may reach. With Auto approval, Atd's default, or Always allow, builds are published without asking. Either way, the app asks for each permission the first time it uses it.

## Open an app

- **My apps.** The task panel's header shows My apps while no conversation is open. It lists every app, most recently updated first. Click a card to open the app in its own window. If the window is already open, it comes to the front.
- **Settings › Extensions.** Choose the Apps filter above the list to see only your apps. An app's More menu offers Open and View details.
- **A widget.** Clicking an app's widget opens the app.

### Widgets on your desktop

Some apps offer widgets in small, medium or large sizes, such as today's items or a count you check often. To put one on your desktop:

- Drag the app's card from My apps onto the desktop, or choose Pin to Desktop on the card. The pin shows the app's first widget, or its icon, name and description when it has none. You can resize it within the sizes the widget supports.
- Or add App Widget from Atd in the macOS widget gallery, then choose the app.

Widgets need Atd in the Applications folder. Pinned widgets show while Atd runs; to keep them after a restart, turn on Open at login in Settings › General.

## What an app can use

An app keeps its own data on your Mac, in its own data folder, and needs no permission for that or for its logs. Beyond its own data, it can ask for these permissions:

| Permission           | What it allows                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| AI models            | Sends prompts to the model provider you set up in Atd. Usage is billed to that provider account.  |
| Agent                | Runs tasks with tools, skills and subagents. Steps with side effects still ask for your approval. |
| Memory               | Searches, reads and saves entries in your long-term memory.                                       |
| MCP servers          | Lists and calls tools on the MCP servers you connected in Atd.                                    |
| Web search and fetch | Runs web searches and fetches pages through Atd.                                                  |

The first time an app uses one of them, Atd shows the request in the task panel with the app's reason, and you choose Allow or Deny. Atd remembers your choice for this app, and you can change it later on the app's page in Settings › Extensions.

An app's backend can also reach sites on the internet, but only the network hosts the app declares (shown under Hosts it may reach when you review it). Atd asks you before it first connects, and again whenever a later version declares a new host.

Tasks an app starts appear in task history under the Automated tab, marked with the app's name.

> [!NOTE]
> If you use a ChatGPT plan connection, an app's AI requests need Allow background use, turned on for that connection in Settings › Models.

## What an app cannot do

- Its window can't reach the network. Only its backend can, and only the sites the app names.
- Its backend can't start other programs, listen for network connections, or reach your local network or the services on it. It writes only inside the app's own data folder.
- It lives in its own window. To add something to Atd itself, such as a button in the task panel's header, a menu bar item or a theme, build a [plugin](/docs/plugins) instead.

## Change an app

1. Open the task that built the app, or choose Continue editing on its card in My apps. Continue editing starts a task with the app's latest source; Edit in the app's More menu in Settings › Extensions does the same.
2. Describe the change, or what is wrong. Atd can read the app's diagnostics, such as errors in its window, backend crashes and widgets it couldn't show.
3. Atd builds the change. Everything it builds while answering one message becomes one version, however many builds that takes.

If a version has type errors, its card in the conversation says so. That version still runs; ask Atd to fix them. To rename an app, choose Rename from its More menu in My apps.

## Manage an app in Settings

Each app has a page in Settings › Extensions: choose View details from its More menu, or Versions from its More menu in My apps. The page has these sections:

- **Versions:** every version with when it was built. Revert makes an older version current again, as the newest version, while newer versions stay listed. Atd keeps an app's last 20 versions.
- **Widgets:** the widgets the app offers, their sizes and how often they refresh.
- **Permissions:** each permission the app uses, marked Allowed, Denied or Not asked yet. Use the switch to allow or deny it, or Ask again to have the app ask next time.
- **Data:** Clear data… and Delete app….

Revert to previous version is also in the app's More menu in Settings › Extensions.

> [!WARNING]
> Reverting doesn't roll back the app's data. Every version shares the same data, so data saved by a later version may not work with an older one.

## Remove an app

- **Clear data…** deletes everything the app saved, its database, files and browser storage, and closes its window. The app, its versions and its permissions stay.
- **Delete app…** removes the app, every version, its data and its widgets, and closes its window. Delete in the app's More menu in My apps does the same. This can't be undone.

## Related

- [Plugins overview](/docs/plugins): when a plugin is the better tool.
- [Automations](/docs/automations): let Atd start work on its own.
- [Personal apps](/features/apps): an overview of what apps can be.
