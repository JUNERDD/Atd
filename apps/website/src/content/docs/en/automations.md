---
title: Automations
description: Have Atd run a prompt or a saved command on its own, on a schedule, when files change in a folder, when your Mac is idle or after another automation.
section: use
order: 3
updated: 2026-12-03
---

An automation is work that Atd starts by itself. You choose what starts it and what each run does, and Atd runs it as a new task while you do something else or are away. This page shows how to set one up, what a run may do, and where its results go.

## How automations work

An automation has four parts, and the editor in Settings › Automations has a section for each:

- **When it runs:** a schedule, files arriving or changing in a folder, your Mac being idle, or another automation finishing.
- **What it does:** a prompt you write for it, one of your saved commands, or consolidating your memory.
- **Permissions:** what a run may do and read on its own.
- **Results:** when Atd notifies you, and whether the next run sees the last result.

Runs start on their own only while Atd is open. Each run starts a new task in the task panel, with nobody there to answer. A run can't ask you anything, and any action that its approval setting would ask you about is declined instead. So you settle everything a run needs when you create the automation.

## Ask Atd to set one up

The quickest way is to describe the automation in the task panel, as you would any task:

```text
Every weekday at 8:30, look through the invoices in my Downloads folder
and list the ones that still need paying.
```

Atd's agent works out the schedule, the instructions each run follows and what a run may do. It asks you only about what your request leaves open and would change the result, such as when it runs, what a run should report, or whether runs may change files. Then it shows a summary of what it will save, with the next run times, and saves only when you confirm. Afterwards it offers to run the automation once, so you can see what a run produces.

- For work on files that arrive in a folder, attach that folder to your message in the panel. Atd can watch only a folder attached to the conversation.
- To change an automation, name it in a task and say what to change. Atd asks you to confirm every save, deletion, switch and run.
- A task that an automation started can't change or run automations.

In Settings › Automations, Create with AI in a new automation's editor, and Edit with AI in an existing one, open a new task in the panel that does the same.

## Create one in Settings

1. Open Settings › Automations and choose New automation.
2. Enter a Name you will recognize.
3. Under When it runs, choose What starts it and when. For a schedule, Next runs lists the coming run times.
4. Under What it does, choose the Action: Prompt, Command or Consolidate memory. Write a prompt for a run that starts fresh: what to do, what a good result looks like, and when there is nothing to report.
5. Check Permissions and How it runs. The defaults suit most automations; [What a run may do](#what-a-run-may-do) explains each setting.
6. Under Results, choose when Notify me sends a notification.
7. Choose Create automation, or Save and run to try it right away.

To automate one of your saved commands, choose Automate… from its More menu in Settings › Commands. The new automation is named after the command and runs it. A command that reads the selected text, the clipboard or a screenshot needs you there, so it can't run as an automation, and a command that works on files needs a folder trigger.

## Triggers and schedules

What starts it offers four kinds of trigger:

| Trigger            | A run starts                                         |
| ------------------ | ---------------------------------------------------- |
| Schedule           | At the times you set                                 |
| Folder             | When files are added to or change in a folder        |
| Mac is idle        | At most once a day, while you are away from your Mac |
| Another automation | After a run of another automation ends               |

### Schedule

Repeat offers these schedules:

- **Once:** on a date and time. After its run, the automation turns itself off.
- **At an interval:** every 15 minutes up to once a week, counted from the last run or from when you turned it on.
- **Daily**, **Weekly** on the days you choose, or **Monthly** on a day from 1 to 28 or the Last day. Days 29 to 31 aren't offered because some months don't have them.
- **Custom (cron):** a cron expression with five fields: minute, hour, day of the month, month and day of the week.

Times are read in the Time zone you choose, this Mac's unless you pick another, so a run set for 09:00 stays at 09:00 when daylight saving time begins or ends. Runs are always at least 15 minutes apart.

### Folder

Choose folder… picks the folder to watch. Then set:

- **Run when files are:** Added, Changed, or both.
- **Only files named:** patterns such as `*.pdf`, separated by commas, up to 10. Leave it empty for every file.
- **Include subfolders:** looks up to 4 levels down.

Hidden files and unfinished downloads never count. Each run is told which files changed, and a command gets them as its files. An automation can't watch your whole home folder or Atd's own data.

### Mac is idle

Choose how long under Idle for, from 5 to 120 minutes. A run starts at most once a day: the first time your Mac has had no keyboard, mouse or trackpad input for that long while none of your tasks is running. A day without such a moment has no run, and the time zone decides when each day begins.

### Another automation

Under After, choose the automation to follow. Under When its run, choose which results start this one: Has a result, Finds nothing new, Needs you or Fails. Automations can't follow each other in a loop.

## What a run may do

Permissions and How it runs decide what an unattended run may do. A new automation starts with these settings:

| Setting             | Starts as                               | What it decides                                                                                        |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Approval            | Auto approval                           | What happens to an action that would need your approval                                                |
| Allowed tools       | Read files, Create files and Edit files | The tools a prompt run has. A command run uses the command's own.                                      |
| Use memory          | On, or the command's own setting        | Whether runs can use what Atd remembers about you. Runs never add to your memory.                      |
| Folders it can read | None                                    | More folders every run may read. A watched folder is always readable.                                  |
| Model               | App default, or the command's model     | The model each run uses                                                                                |
| Stop after          | 30 minutes                              | How long a run may take, from 5 minutes to 4 hours. A run still going is stopped and counts as failed. |
| Missed runs         | Run once when Atd is back               | What happens to runs missed while Atd was closed or your Mac was asleep                                |

Approval means something different when nobody is there:

- **Manual approval:** every file change and terminal command is declined. Runs can still read and report.
- **Auto approval:** a model checks each action against the automation. Safe actions run, and anything it would ask you about is declined.
- **Always allow:** every action runs without asking, including terminal commands and files outside the task folder. Use it only for automations you trust; Atd asks you to confirm before you switch to it.

Missed runs appears for a schedule or a folder. Run once when Atd is back runs the latest missed run once, marked Late. Skip them drops missed runs, and for a folder it starts watching from now.

> [!NOTE]
> A run that uses a ChatGPT plan connection needs Allow background use, turned on for that connection in Settings › Models. It's off by default and separate from signing in.

## Limits

- Scheduled runs are at least 15 minutes apart.
- An automation starts at most 12 runs an hour on its own. Further runs in that hour are skipped; Run now doesn't count toward the limit.
- While an automation's run is still going, its next run is skipped. A folder keeps its files for the run after.
- At most two automation runs go at once, across all your automations. The others wait their turn.
- A chain stops after three automations have followed the run that started it.
- Three failed runs in a row turn an automation off. A run that runs out of time counts as failed.
- You can have up to 100 automations of your own.

## Where results appear

- **Notifications.** Notify me decides when a finished run notifies you: When there's something new, After every run, or Only when something goes wrong. Runs that fail or need you always notify. Opening a notification shows the run's task in the panel.
- **Settings › Automations.** Each automation's row shows its next run, its last run and how it went, and how many results you haven't opened.
- **Run history.** Choose Run history from an automation's More menu to see its last 100 runs: when each started, how long it took and how many actions were declined. Open task opens a run's conversation, and Mark all as read clears the New marks.
- **The task panel.** Every run is a task. In task history, the Automated tab lists the tasks that automations and apps started.

![The run history of a scheduled automation in Settings › Automations: its schedule, buttons to edit it, mark every run as read or run it now, and its recent runs, each with how it turned out, when it started and how long it took.](/media/docs/automations/automation.en.webp)

Pass on the previous result, under Results, gives each run the last result, so it can report only what changed. It's on for a new automation. A run ends with one of these outcomes:

| Outcome         | Meaning                                                                    |
| --------------- | -------------------------------------------------------------------------- |
| Result ready    | The run finished with something to report.                                 |
| Nothing new     | The run finished with nothing to report.                                   |
| Needs you       | It declined actions or left questions unanswered because nobody was there. |
| Failed          | The run failed.                                                            |
| Ran out of time | It was still going after Stop after, so it was stopped.                    |
| Stopped         | You stopped it, or Atd quit while it ran.                                  |
| Interrupted     | Atd's service restarted during the run.                                    |
| Skipped         | No run started, for example because the previous run was still going.      |

## Run, pause and delete

- **Run now:** the play button on an automation's row, or Run now in its editor, starts a run at once, even while the automation is off or paused. It can't start while a run is going.
- **Turn on or off:** use the switch on the automation's row.
- **Pause all automations:** the switch at the bottom of Settings › Automations. Nothing starts on its own while it's on, but Run now still works.
- **Edit:** click the row, or choose Edit from its More menu.
- **Duplicate:** makes a copy that starts turned off.
- **Delete:** from the More menu. The automation stops and its run history is removed. Tasks it already started stay in your task history.

Atd also turns an automation off by itself in two cases. After repeated failures, its row says Turned off after repeated failures and Atd notifies you: check its run history, then turn it on to try again. After a one-time run, it says Done: its one-time run finished: choose a new time and turn it on to run it again.

## Built-in and plugin automations

Atd starts you with one automation, Consolidate memory. Once a day, after your Mac has been idle for two hours, it merges duplicate memories and rewrites outdated ones without starting a task. Memories it would remove become suggestions you confirm in Settings › Memory › Suggestions, and while automatic learning is off it changes nothing. It's yours to edit, turn off or delete.

An automation from a plugin shows the plugin's name. The plugin decides when it runs and what it does; you choose what its runs may do and how results reach you. Until you set it up, it can't run: open it, choose its permissions, and save. You can't delete it, but you can turn it off, or turn off the plugin. To change when it runs or what it does, choose Duplicate as personal automation.

## Automations on websites

Atd can repeat work it did with you on a website. Do the work once in a task, then ask Atd to turn that task into an automation. Its steps appear under Computer use in the automation's editor. Check them, choose Run trial, and once the trial passes, choose Save and authorize. Until then, its runs can't act on websites, and any later change to its steps, targets, trigger or action needs a new trial and authorization.

Unattended runs work only on websites in a browser environment, a target you add in Settings › Computer use. Websites need the browser engine, which you install there under Engines. Sites in your own Chrome can't be used by automations, and neither can apps on your Mac, whose engine isn't qualified for runs without you. [Computer use](/docs/computer-use) explains targets and the engine.

## Related

- [Commands and shortcuts](/docs/commands): the saved commands an automation can run.
- [Memory](/docs/memory): what runs can use, and the suggestions Consolidate memory makes.
- [Automations](/features/automations): an overview with ideas to start from.
