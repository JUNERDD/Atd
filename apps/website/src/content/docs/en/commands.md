---
title: Commands and shortcuts
description: Save prompts as commands, run them from the panel, shortcuts, selections or screenshots, and customize menus in Interface layout.
section: use
order: 1
updated: 2026-12-05
---

A command is a prompt you save once and run whenever you need it: translate this, summarize that, explain this screenshot. It can read the text you selected, the clipboard or a screenshot, ask you for a few values, and put its answer where you want it, even back into the app you are working in. This page shows how to run commands, create your own and give them shortcuts.

## What a command is

A command has instructions, the prompt each run follows, and settings for what it reads, where its answer goes and how you start it. You find all your commands in Settings › Commands.

Atd starts you with a set of commands. They are yours from the start: edit them, turn them off or delete them, and Atd won't bring them back. None has a shortcut until you give it one.

| Commands                                                       | What they do                                                     |
| -------------------------------------------------------------- | ---------------------------------------------------------------- |
| Translate, Polish writing                                      | Rework the selected text and write the result over it.           |
| Summarize, Explain, Extract action items, Review code          | Answer about the selected text in a conversation.                |
| Summarize files                                                | Summarizes files you attach.                                     |
| Explain screenshot, Translate screenshot, Summarize screenshot | Answer about a screenshot in a card over the app you took it in. |
| Screenshot to Markdown                                         | Copies a screenshot's content as Markdown.                       |

Commands from a plugin have a group of their own, named after the plugin. You can run them and turn them off, but not change them: choose Duplicate to Personal from a plugin command's More menu to get a copy of your own.

## Run a command

### From the task panel

- **The home screen.** In a new conversation, your enabled commands sit in a single horizontally scrollable row of pills directly above the message box (press ↑ from an empty box and ← / → to move across them, or Esc to return to the box). Click one to open its Command input, fill in the text and any values it asks for, then choose Run command.
- **Settings › Commands.** Run, the play button on a command's row, opens the same input in the task panel.
- **Inside a conversation.** Type `@` in the message box and pick a command under Commands. It joins your message, and the agent follows the command's instructions with what you write.

Every command run is a task. In the task panel's Tasks, the Command runs tab lists them.

### With a shortcut

Give a command a shortcut, as [Shortcuts](#shortcuts) explains, and press it in any app.

- A command that reads selected text takes what you have selected in the app in front. With nothing selected, a card asks you to type the text to use.
- The run shows its progress on the island, a small floating card. Press Esc to cancel it.
- When the answer is ready, it goes where the command says, as [Where the answer goes](#where-the-answer-goes) explains. If the command still needs something from you, its input opens in the task panel first.

A tap runs the command with the values you used last, or its defaults. Hold the shortcut instead to choose first: pick a value for each option and, under When done, where the answer goes, then choose Run. Fill in Atd opens the command's input in the task panel instead.

### From other places

Show in, in a command's editor, decides where else it is offered:

| Show in                            | Where you run it                                      |
| ---------------------------------- | ----------------------------------------------------- |
| Selection toolbar in other apps    | On text you select in another app                     |
| Screenshot toolbar                 | On a screenshot you take with the screenshot shortcut |
| Text in a screenshot               | On text you pick in a screenshot, which stays open    |
| Selection toolbar in conversations | On text you select in an answer                       |
| Turn actions                       | On a turn's answer, from its More actions menu        |

A new command whose Input source is Selected text starts on the selection toolbar in other apps and on text in a screenshot, and one whose Input source is Screenshot starts on the screenshot toolbar. None shows in conversations until you choose it. [Selected text and screenshots](/docs/selection-and-capture) shows the toolbars at work.

The mini panel on the edge of your screen has a Commands button too. It lists your commands, and clicking one runs it as its shortcut would.

> [!NOTE]
> Only plugin commands can go in the task panel's header, a conversation's menu or the menu bar. If you need a command there, or one that runs code, [a plugin](/docs/plugins) is the bigger tool.

## Where the answer goes

When the answer is ready, under Input and result in a command's editor, decides what happens to the answer:

| Choice                         | What happens                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------ |
| Show in the conversation       | The answer stays in the conversation in the task panel.                        |
| Show in a card                 | A card over the app you ran it from shows the answer, to copy, insert or open. |
| Replace the selected text      | The answer is written over the text you selected.                              |
| Insert after the selected text | The answer is written after the text you selected, which stays.                |
| Mark the selected text         | On text picked in a screenshot, what matters is highlighted and numbered.      |
| Insert at the cursor           | The answer is typed where the cursor was.                                      |
| Copy to the clipboard          | The answer is also put on the clipboard.                                       |

A few rules decide what really happens:

- Writing into an app and showing a card work only when the command runs from another app, through its shortcut or a toolbar. Run anywhere else, the answer stays in the conversation.
- If the app can't take text where you were, the answer shows in a card for you to copy.
- Replace, insert after and mark need a command that reads the selected text.
- Writing into other apps needs Device Control and Data Access, as [Selected text and screenshots](/docs/selection-and-capture#permissions) explains.

Turn on Review before applying to check an answer before it is written in. It waits on the island, where you can regenerate or adjust it. Adjustment suggestions adds quick options to that card, up to 8 of up to 40 characters each, and you can pick several and run them together. Translate and Polish writing come with a few, such as _More formal_.

At the bottom of Settings › Commands, Typing effect sets how answers go into other apps. With Type answers in on, they appear a few characters at a time; turn it off to paste them at once.

## Create a command in Settings

![The Commands page in Settings: the commands Atd starts you with and commands of your own in one list, each row with its shortcut, or Set shortcut where it has none, and a switch that turns it on or off.](/media/docs/commands/commands.en.webp)

1. Open Settings › Commands and choose New command.
2. Enter a Name and, if you like, a Description.
3. Write the Instructions: what to do and what to return. Type `{{` to insert a variable, such as `{{input}}` for the text the command reads. Type `/` to load a skill, and `@` to mention a subagent, an MCP server or a conversation.
4. Under Parameters, choose Add parameter for each value you want to set per run. A parameter is Text, Number, Choice or Switch, with a Default value, and adds a variable such as `{{argument.language}}`. A command can have up to 20.
5. Under Input and result, choose the Input source (Manual input, Selected text, Clipboard, Screenshot or No text input) and When the answer is ready.
6. Under Launch, add Shortcuts and choose Show in.
7. Under Run settings, choose the Model, the Effort, whether the run uses Memory, and its Allowed tools.
8. Choose Create command.

For example, a translation command with a Choice parameter whose key is `language` could have these instructions:

```text
Translate {{input}} into {{argument.language}}. Keep the formatting.
Reply with the translation only.
```

> [!TIP]
> A command answers fastest with no allowed tools and no skills or mentions in its instructions. Add them only when the instructions need them.

## Ask Atd to create one

You can also describe the command in the task panel, as you would any task:

```text
Make a command that rewrites the selected text in a friendlier tone
and replaces it.
```

Atd's agent writes the command. It asks you at most three questions, and only about what your request leaves open: where the text comes from, where the answer goes, and which values stay fixed or are chosen each run. Saving follows the task's permission level: under Manual approval Atd asks you first, and under Auto approval a model checks the save and asks you if it looks risky.

- To change a command, name it in a task and say what to change.
- The agent can set shortcuts, but not the model, where the command is shown or whether it is turned on. Set those in Settings › Commands.
- The agent can't change a plugin's commands.

In a command's editor, Create with AI for a new command and Edit with AI for an existing one open a new task in the panel that does the same.

## Shortcuts

To give a command a shortcut, click Set shortcut on its row in Settings › Commands and press the keys. In its editor, Launch › Shortcuts › Add shortcut does the same.

- A shortcut combines Command, Control or Option with another key. You can also tap Command, Option, Control or Shift twice quickly; such double-tap shortcuts need Device Control and Data Access.
- A command can have up to 8 shortcuts, each with its own name and its own settings under When this shortcut runs: the values of its parameters, where the answer goes, the model and the effort. One shortcut can translate into French and another into Japanese. A setting left on Follow command changes when the command does.
- The instructions, the input and the tools stay the command's own. To change those, duplicate the command from its More menu.
- Only commands that are turned on respond to their shortcuts.

If the keys are taken by one of Atd's own shortcuts, another command or the selection toolbar's double-tap, the command's row says so. If a shortcut does nothing, another app may hold the combination: choose a different one. To remove a shortcut, choose Remove shortcut from the More menu, or Edit shortcuts… when the command has several.

### Atd's own shortcuts

Settings › General › Keyboard shortcuts lists Atd's own shortcuts under Global shortcuts, which work in any app, and In-app shortcuts. Click one to record new keys.

| Global shortcut    | Starts as |
| ------------------ | --------- |
| Show or hide panel | ⌘ ⇧ Space |
| Take screenshot    | ⌘ ⇧ 2     |
| Record screen      | ⌘ ⇧ 3     |

The in-app shortcuts include New conversation (⌘ N), Open settings (⌘ ,) and Switch model alias (⌘ ⇧ M). Restore default shortcuts puts them all back. Record screen and Switch model alias start without keys if another of your shortcuts already used theirs when they were added.

## Turn off, edit or delete

Each row in Settings › Commands has, from left to right, its shortcut, Run, a switch and More.

- **Turn off:** the switch. A command that is off keeps its settings but disappears from the panel, the toolbars and the mini panel, and its shortcuts stop working.
- **Edit:** click the row, or choose Edit from its More menu. Then choose Save changes.
- **Duplicate:** makes a copy you can change on its own.
- **Automate…:** makes an automation that runs the command, as [Automations](/docs/automations) explains. It is offered for commands that don't read selected text, the clipboard or a screenshot, since those need you there.
- **Delete:** removes the command and its shortcuts. Tasks it already ran keep the version they used. Plugin commands can't be deleted; turn them off instead.

To reorder your commands, press and hold one and drag it into place, or move the focused one with ⌥ ↑ and ⌥ ↓. The order is the one the task panel and the mini panel show.

## Customize menus and layout

Settings › General › Interface layout lets you decide what appears and in what order across Atd's menus and panel chrome, including entries added by plugins:

| Surface           | Where it appears                                                            |
| ----------------- | --------------------------------------------------------------------------- |
| Quick commands    | The list that opens when a message starts with `/`                          |
| Turn actions      | The More menu in the actions under each answer                              |
| Task panel header | The buttons at the top of the task panel                                    |
| Session menu      | A task's menu in Tasks, opened from its More button or by right-clicking it |

Each section shows a live preview of that surface. Toggle entries on or off (core entries marked Always shown stay visible), drag the handle—or focus it and press ↑ or ↓—to reorder them, and choose Restore plugin defaults to reset plugin entries without unhiding built-in entries you turned off.

Under Home screen on the same page, choose what a new task shows before you send anything: the Built-in welcome, or a View or Page offered by an installed plugin.

## Related

- [Selected text and screenshots](/docs/selection-and-capture): the toolbars that run commands on what's on your screen.
- [Automations](/docs/automations): run a command on a schedule or when files change.
- [Plugins overview](/docs/plugins): commands that live in Atd's header, menus and menu bar, or run code.
