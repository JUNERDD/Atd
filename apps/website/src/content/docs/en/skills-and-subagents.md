---
title: Skills and subagents
description: Teach the agent a kind of work you hand it again and again with a skill, and give it specialists to delegate to with subagents.
section: use
order: 5
updated: 2026-12-05
---

Skills and subagents help the agent with work that comes back. A skill is a procedure the agent loads into the task it is working on when the work matches. A subagent is a separate specialist the agent hands part of the work to: it works on its own and reports back. You manage both in Settings › Extensions.

## Skills

A skill is a folder with a `SKILL.md` file: a name, a description of the work it is for, and the steps to carry it out, such as how your team writes release notes or what a review must check.

Every task lists the skills that are turned on, by name and description. When a task matches a description, the agent loads that skill's instructions, and the conversation shows a Load skill step.

### Where skills come from

Settings › Extensions lists skills from four places:

| Source        | Where it lives                                    |
| ------------- | ------------------------------------------------- |
| System        | Ships with Atd, listed under Built-in             |
| Personal      | `~/.atd/skills`, the skills you make              |
| Shared skills | `~/.agents/skills`, shared with other agent tools |
| Plugins       | An installed plugin, named `<plugin>:<skill>`     |

Only Personal skills can be changed in Atd. The others are read-only: you can turn them off, or copy one to Personal and change the copy.

The built-in skills include the ones Atd uses when you ask it to make a skill, a subagent, an MCP server, a command, a memory, an automation, an app or a plugin. Keep them on: Create with AI needs the matching one.

### Add a skill

The simplest way is to ask in any task. Describe the recurring work, for example "make a skill for writing our release notes". The agent asks at most three questions, about where the skill stops and about steps of your own it can't guess, then saves it as `~/.atd/skills/<name>/SKILL.md`. Depending on the task's permission level, Atd may ask you before it writes the file. The skill is listed from your next message.

You can also start from Settings:

1. Open Settings › Extensions and click Add.
2. Under Create, choose Skill.
3. Atd opens a new session in the task panel with its skill-writing skill loaded. Describe the work there.

To use a skill someone published, choose Install plugin in the same Add menu: it fetches a folder, a Git repository or an npm package, including a single skill in the Agent Skills format. See [Install, share and publish plugins](/docs/plugin-publishing).

Memory can suggest a skill too. When learning notices a procedure, it may offer a New skill in Settings › Memory › Suggestions, which you accept or dismiss. See [Memory](/docs/memory#review-suggestions).

### Write a skill by hand

Create a folder in `~/.atd/skills` and put a `SKILL.md` in it. The folder's name and the `name` field match: letters, digits, `-` and `_`, starting with a letter or digit.

```text title="~/.atd/skills/release-notes/SKILL.md"
---
name: release-notes
description: Release notes from merged pull requests. Not for blog posts.
---

1. List the pull requests merged since the last release tag.
2. Group them under New, Improved and Fixed.
3. Write one plain sentence per change, from the user's side.
```

Keep the description to one line and put the kind of work first: the agent sees only its first 250 characters when it decides whether a skill applies. To make the skill start only when you pick it, add `disable-model-invocation: true` to the frontmatter.

### Use a skill

The agent loads a skill on its own when a task matches. To pick one yourself, type `/` in the composer and choose it from the list. It appears as a Skill chip in your message, and the agent applies it to that request.

At the start of a message, `/` lists quick commands and skills; anywhere else in the message it lists skills only.

### Manage skills

In Settings › Extensions, choose the Skills filter. Each skill's switch turns it on or off for later tasks. Click a skill to open its page, which shows its source, its location, its Invocation (The model can load it when relevant, or Only when you pick it) and its files.

- A Personal skill offers Edit with AI, which opens a task panel session to change it, and Delete, which removes its files and can't be undone.
- A built-in, shared or plugin skill is read-only. Duplicate to Personal copies it into `~/.atd/skills` under its own name, with `-copy` added when that name is taken. Turn the original off if both would do the same work.

## Subagents

A subagent is a specialist the agent can hand a kind of work to, such as reviewing code or checking facts. It has a name, a description of when to delegate to it, the tools it may use, and instructions. Personal subagents are files in `~/.atd/agents`.

### How a subagent works

- **It starts fresh each time.** It sees its own instructions and the work it is handed, not your conversation, your project's context or your skills.
- **It runs on the task's model.** A subagent uses the model of the task that delegates to it, with reasoning off. The Model field in Settings is saved in the file for other tools; Atd doesn't use it.
- **It stays inside the task.** Whatever tools it has, it writes only inside the task's folder, and its actions are approved the way the task's are, or more strictly if you set that.
- **It reports back.** It can't delegate further or save memories. It returns its result to the agent, which checks it before using it.

### When the agent delegates

Every subagent that is turned on is available in every task, from your next message. The agent delegates work that splits into independent parts, bulky work whose details would crowd the conversation, and independent reviews. Small or strictly step-by-step work it does itself.

One delegation runs up to 8 subagents, at most 3 at the same time, and the task waits until they finish. Above the composer, Atd counts the subagents of the latest reply, such as 3 subagents. Click the count to list them, and click one to read its conversation; Back to task returns you.

To point the agent at a subagent, type `@` in the composer and pick it. The agent then prefers that subagent for work that suits it.

When no saved subagent fits, the agent can define one for the current task only, marked Temporary in the list. To keep it for later tasks, open its conversation and choose Save as my subagent… from the More menu.

### Create a subagent

Ask in any task, for example "make a subagent that reviews my drafts for tone". The agent asks what the subagent may do, recommending the least access the work needs. Saving always shows you the whole file to approve, whatever permission level the task uses.

To fill in the form yourself:

1. Open Settings › Extensions, click Add, and under Create choose Subagent.
2. On Add subagent, enter a Name and a Description that says when the agent should hand it work.
3. Under Tools, turn on what it needs: Read files, Create files, Edit files, Terminal or Saved commands. With none on, it can use every tool the task allows.
4. In System prompt, describe its role, how it works and what it reports back.
5. Click Create subagent.

The same page offers Create with AI, which opens a task panel session to write it with you.

### Manage subagents

In Settings › Extensions, choose the Subagents filter. Each subagent's switch turns it on or off. On a Personal subagent's page you can edit its fields and click Save changes, use Edit with AI, or Delete it, which removes its file and saved permissions.

Permissions… in a subagent's More menu, or Edit permissions… on its page, sets two things from the next run:

- **Limit tools** narrows the tools it may use, by group: Read & search, Change files, Run and Web.
- **Approval** keeps Same as task or chooses a stricter one. A subagent never gets more than the task itself allows.

A plugin's subagent is read-only, but you can still set its permissions. To change its description or instructions, open it and choose Duplicate to Personal.

## Skill, subagent, command or plugin

- **A skill** is a procedure the agent follows inside the current task.
- **A subagent** is a separate specialist that does part of the work and reports back.
- **A command** is a prompt you run yourself, from the panel, a shortcut or selected text. See [Commands and shortcuts](/docs/commands).
- **A plugin** is the bigger option: several pieces that belong together and are reviewed, turned off and removed as one. A plugin can bring its own skills and subagents. See [When a plugin is the wrong tool](/docs/plugins#when-a-plugin-is-the-wrong-tool).

## Related

- [MCP servers](/docs/mcp-servers): tools from other programs and services.
- [Memory](/docs/memory): what the agent remembers about you across tasks.
- [Plugins overview](/docs/plugins): bundle skills, subagents and more.
