---
title: Memory
description: What Atd remembers about you across tasks, how memories are learned or added, and how to review, edit, pause and delete them in Settings.
section: use
order: 7
updated: 2026-12-03
---

Memory is what Atd keeps about you from one task to the next: who you are, preferences that last, facts about your setup and mistakes it shouldn't repeat. The agent treats memories as background, and your current request always comes first. Memories stay on your Mac, and you can read, change and delete each one in Settings › Memory.

## What Atd remembers

Each memory has a type, which Settings › Memory also uses to group them:

| Type                      | What it holds                                                                   |
| ------------------------- | ------------------------------------------------------------------------------- |
| User profile              | Who you are: your role, your language, how you like answers.                    |
| Preferences and facts     | A lasting preference or convention, or a fact about your tools and environment. |
| Corrections and learnings | Something the agent got wrong and what to do instead.                           |

A correction can also have a category: Failure, Correction, Insight, Preference, Convention or Tool preferences. The filters at the top of Settings › Memory show All, the three types, and Tool preferences on its own.

Every memory has a Name, a one-line Description of what it holds and when it applies, and its Content.

Memory is not for one-off instructions, file contents or secrets. Atd refuses to save text that looks like a password, token or key, or like instructions planted for the agent. A procedure with several steps belongs in a skill: see [Skills and subagents](/docs/skills-and-subagents).

## How the agent uses memory

How it's used, on a memory's page, decides when a task sees it:

- **In the memory index**, the usual choice: every run lists the memory's name and description, and the agent reads the content when it applies.
- **Always**: every run includes its content, or only its description when the content is over 600 characters. Always-on memories share 3,000 characters; any that don't fit are listed in the index instead.
- **Search only**: the agent finds it only when it searches memory.

Only you put a memory in Always, on its page or by accepting a suggestion. When the agent thinks a memory should apply to every task, it leaves an Always include suggestion for you.

To hand the agent a particular memory, type `@` in the composer and pick it. It joins your message as a Memory chip.

Some runs use memory differently:

- Subagents can read memory but never save to it.
- A command can turn memory off for the task it starts. See [Commands and shortcuts](/docs/commands).
- An automation can use memory, but its runs never add to it. See [Automations](/docs/automations).

## How memories are saved

### Learned as you work

With Learn automatically on, which it is to begin with, Atd reviews your conversations and saves stable preferences and clear corrections. A review runs when you correct the agent, every so often during a long task, before a long conversation is compacted, and when a conversation goes quiet or closes.

A review reads only what you and the agent wrote. It leaves out attachments, tool results, and the runs of commands and automations. Learning uses your configured model, so it may make additional model calls to your provider.

A memory learned this way shows New in the list until you open it.

### Ask the agent

Tell the agent in any task, for example "remember that I use pnpm, not npm". If you gave the wording, it saves the memory right away; otherwise it shows you what it will save and asks once. It updates a memory that already covers the subject instead of adding a second one. Ask it to forget something the same way.

### Add one yourself

1. Open Settings › Memory and click Add.
2. Choose New memory to fill in the form, or Create with AI to open a task panel session that writes it with you.
3. In the form, enter a Description and the Content, and choose the Type and How it's used. Name is optional: lowercase letters, numbers and hyphens, made from the description when you leave it empty.
4. Click Create memory.

## Review suggestions

Turn on Ask before saving, next to Learn automatically at the bottom of Settings › Memory, and learned memories wait in Suggestions instead of being saved right away. Each suggestion says what it would do:

| Suggestion     | What accepting it does                              |
| -------------- | --------------------------------------------------- |
| New memory     | Saves a new memory.                                 |
| Update memory  | Changes a memory you have.                          |
| Remove memory  | Deletes a memory.                                   |
| Always include | Puts a memory in Always.                            |
| New skill      | Turns a procedure it noticed into a Personal skill. |

Click Show text to read a suggestion in full, then Accept or Dismiss. A suggestion marked Outdated was made before its memory changed.

## View, edit and delete memories

Settings › Memory lists every memory, with search and the filters at the top.

- **Turn one off** with its switch. A memory that is off is never read, and it stays until you delete it.
- **Edit** a memory by clicking it. Its page shows its Source (You, Agent, Learned or App), the task it came from, and when it was created and updated. Change the fields and click Save changes; later reads use the new text.
- **Delete** a memory from its More menu, or with Delete memory on its page. Conversations that already used it keep their text.

Deleting a task doesn't delete the memories learned from it.

## Pause learning

Turn off Learn automatically at the bottom of Settings › Memory. While it is off:

- Nothing new is saved, neither by learning nor when you ask the agent to remember something.
- The agent still uses the memories you have.
- You can still add, edit and delete memories in Settings.

Ask before saving only matters while learning is on. To keep a single memory out of every task, turn its switch off instead.

An automation can also tidy your memory: its Consolidate memory action merges duplicates and rewrites outdated memories, keeping their history. Memories it would remove become suggestions. While learning is off, it changes nothing.

## Related

- [Skills and subagents](/docs/skills-and-subagents): procedures and specialists for recurring work.
- [MCP servers](/docs/mcp-servers): tools from other programs and services.
- [Automations](/docs/automations): runs on a schedule, including memory upkeep.
