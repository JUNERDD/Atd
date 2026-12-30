---
title: Your first task
description: Open the task panel and home screen, send a task with files or screenshots, approve actions, then follow up, stop, retry or find earlier tasks.
section: start
order: 4
updated: 2026-12-05
---

A task is a conversation with Atd's agent. You ask; the agent works on it with tools on your Mac, asks before actions your permission level doesn't cover, and answers. You can follow up for as long as you like. Before you start, [connect a model](/docs/models).

## Open the task panel

Press ⌘ ⇧ Space in any app to show the task panel, and press it again to hide it. You can also click the Atd icon in the menu bar. Right-click it, or Control-click it, for Atd's menu, which has Show task panel and Settings….

To use other keys, record a new shortcut for Show or hide panel in Settings › General › Keyboard shortcuts. New conversation in the panel's header, or ⌘ N, starts a new conversation.

### The home screen

When you open a new conversation, the home screen gives you quick access to ongoing work and saved commands:

- **Active tasks:** Above the message box, the Active section shows cards for tasks that are running, waiting for your approval or answer (with a Review button and a header count of how many need you), or finished with unread results. Click the Active header to collapse or expand the list; your choice stays across launches. Each card's More menu, or a right-click on it, lets you Stop a running task, pin, rename or delete it.
- **Command pills:** Directly above the message box sits a single horizontally scrollable row of your enabled commands. Point at or focus a pill to see its description and first shortcut.
- **Keyboard navigation:** From an empty message box, press ↑ to step up into the command row and through the Active task cards, ↓ to return toward the message box, ← and → to move across command pills, and Esc from any home control to jump back to the message box (where Esc hides the panel).
- **Panel header:** While no conversation is open, the panel header shows My apps beside Tasks and Settings. You can hide, reorder or replace home screen views and header entries in Settings › General › Interface layout, as [Commands and shortcuts](/docs/commands#customize-menus-and-layout) explains.

## Ask for something

Type in the message box and press Return to send. Shift-Return starts a new line. Say what you want and where, as you would brief a colleague, for example _Find the five largest files in my Downloads folder and list them with their sizes_.

Sending starts the task. Atd gives the conversation a title, and the agent gets to work.

Under the message box sit two controls for this task: the permission level on the left, explained in [Approve actions](#approve-actions), and the model on the right, explained in [Connect a model](/docs/models#change-the-model-for-a-task).

Type `/` in the message box for quick commands such as `/model` and `/history`, and for your skills. Type `@` to mention a file, an earlier conversation, a tool or one of your saved commands.

## Add files and screenshots

Give the agent material to work on with Attach context, the button in the message box:

- **Screenshot or recording** captures part of your screen and attaches the image with what it shows. ⌘ ⇧ 2 does the same from any app.
- **Upload files** picks files in a file dialog. You can also drop files on the panel or paste them.
- **Add folder…** lets the task read a folder. It reads the files in it without asking; writing still follows your permission level.
- **Mention files, conversations or tools…** does what typing `@` does.

A message takes up to 10 files of any type, 64 MB each at most, and up to 10 folders. A long paste, over 5,000 characters or 100 lines, attaches as a text file. Attach files before you send: while the agent works, wait for its run to finish.

The agent receives what it can read: text, the text of documents, and images. Other files are described to it, so it can still inspect them with its tools. Images reach only models that accept image input; the message box warns you when the chosen model can't see them.

## Watch it work

The conversation shows the agent's work as it happens: its thinking, then each step, such as Read file, Run command or Search the web, with what it did. Finished steps fold into groups; open one with Show … steps. When the agent keeps a to-do list, the progress above the message box counts it, as in Step 2 / 5.

The agent may ask you a question. Answer it above the message box, or choose Skip.

You don't have to watch. Hide the panel and keep working: Atd notifies you when the task needs your approval or an answer, and when it finishes while you're not looking. Choose when it does under Notifications in Settings › General.

## Approve actions

When the agent wants to do something your permission level doesn't cover, the task waits, and the request appears above the message box. It says what the agent wants to do, such as Run a terminal command, and shows the details, such as the command itself.

![The task panel during a task: your request at the top, the agent's steps below it, and above the message box a request waiting for your approval, with buttons to allow or decline it.](/media/docs/first-task/task.en.webp)

Choose one:

- **Allow once**, or Return, runs this action.
- **Allow this tool**, or Shift-Return, where offered, also allows this kind of action for the rest of the task. For a terminal command the second choice is **Always allow “…”** instead: it adds the start of the command to your Shell allowlist, so matching commands run without asking from then on.
- **Decline**, or **Deny** for a terminal command, or Esc, refuses the action. The agent is told you declined.

You can also type a message instead: sending it declines the request and gives the agent your message now.

### Permission levels

The permission level decides which actions ask first. At every level, the agent reads files in the task's own folder without asking.

| Level                   | What happens                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manual approval         | Every file and terminal action asks first, and so do others, such as web access.                                                                   |
| Auto approval (default) | A model checks each action against your request. Safe actions run; risky ones still ask. Work in the task's folder and web searches need no check. |
| Always allow            | Actions run without asking, terminal commands and files outside the task's folder included, apart from the few below.                              |

Some actions ask at every level, such as saving an automation or an MCP server, because they keep acting after the task ends. In your own Chrome, Atd for Chrome also asks before every submission.

Change the level for this task with the button under the message box. In a new conversation, the same button sets the default for new tasks, which you also find in Settings › Permissions. Choosing Always allow asks you to confirm first.

Settings › Permissions also holds the Shell allowlist. Commands that start with an entry run right away: without asking under Manual approval, and without a check under Auto approval. Commands that chain, redirect or substitute always ask.

## Follow up, stop and retry

When the agent answers, the conversation stays open. Type a follow-up in the message box and the agent continues with the whole conversation in mind.

You can send a message while the agent still works, too. It waits under Queued messages above the message box and reaches the agent when it finishes; Send now hands it over before the agent's next step.

To stop, use the stop button where the send button was. While a request waits for you, it is Stop and decline. The conversation notes Stopped, and queued messages come back to the message box. Send another message to carry on.

To try again:

- **Regenerate**, under the last answer, runs your last message again.
- **Edit message**, on one of your messages, lets you change it. Sending replaces that message and everything after it.
- **Fork into new task**, under an answer, starts a new task from the conversation up to that point.

If a request to the model fails, Atd retries it a few times on its own and shows Request failed · Retrying. If the task still can't go on, the conversation says The task could not finish, with the reason. A message that never reached Atd shows Message not sent, with Retry and Discard.

## Find earlier tasks

Every task is kept. Choose Tasks in the panel's header, or type `/history`, to see them, grouped by date with the most recently updated first.

- **Search tasks and conversations…** finds words in titles and in the conversations themselves.
- The tabs filter the list. Active shows tasks that are running or waiting for you, Failed those whose last run failed. Command runs, Captures, Browser extension and Automated hold tasks started those ways.
- View options changes how the list is grouped and sorted.

Each task's More menu, or a right-click on it, offers Pin to top, Rename, Copy session ID, Stop while it runs, and Delete. Deleting a task removes its conversation and the files in its task folder. Files saved elsewhere and your memories remain.

## Next

- [Commands and shortcuts](/docs/commands): save a prompt you repeat and run it with a shortcut.
- [Selected text and screenshots](/docs/selection-and-capture): start a task from what's on your screen.
- [Automations](/docs/automations): run a task on a schedule.
- [Memory](/docs/memory): what Atd remembers between tasks.
- [Computer use](/docs/computer-use): let the agent work in apps and websites.
