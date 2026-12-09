---
name: gws-workflows-and-personas
description: 'Cross-app Google Workspace automation workflows (meeting prep, standups, digests, email-to-task) and 10 role playbooks.'
---

# workflow (v1)

> **PREREQUISITE:** Read `../gws-shared/SKILL.md` for auth, global flags, and security rules. If missing, run `gws generate-skills` to create it.

```bash
gws workflow <resource> <method> [flags]
```

## Helper Commands

| Command                                                        | Description                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| [`+standup-report`](references/gws-workflow-standup-report.md) | Today's meetings + open tasks as a standup summary                |
| [`+meeting-prep`](references/gws-workflow-meeting-prep.md)     | Prepare for your next meeting: agenda, attendees, and linked docs |
| [`+email-to-task`](references/gws-workflow-email-to-task.md)   | Convert a Gmail message into a Google Tasks entry                 |
| [`+weekly-digest`](references/gws-workflow-weekly-digest.md)   | Weekly summary: this week's meetings + unread email count         |
| [`+file-announce`](references/gws-workflow-file-announce.md)   | Announce a Drive file in a Chat space                             |

## Discovering Commands

Before calling any API method, inspect it:

```bash
# Browse resources and methods
gws workflow --help

# Inspect a method's required params, types, and defaults
gws schema workflow.<resource>.<method>
```

Use `gws schema` output to build your `--params` and `--json` flags.

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/gws-workflow-email-to-task.md`](references/gws-workflow-email-to-task.md) — Google Workflow: Convert a Gmail message into a Google Tasks entry.
- [`references/gws-workflow-file-announce.md`](references/gws-workflow-file-announce.md) — Google Workflow: Announce a Drive file in a Chat space.
- [`references/gws-workflow-meeting-prep.md`](references/gws-workflow-meeting-prep.md) — Google Workflow: Prepare for your next meeting: agenda, attendees, and linked docs.
- [`references/gws-workflow-standup-report.md`](references/gws-workflow-standup-report.md) — Google Workflow: Today's meetings + open tasks as a standup summary.
- [`references/gws-workflow-weekly-digest.md`](references/gws-workflow-weekly-digest.md) — Google Workflow: Weekly summary: this week's meetings + unread email count.
- [`references/persona-content-creator.md`](references/persona-content-creator.md) — Create, organize, and distribute content across Workspace.
- [`references/persona-customer-support.md`](references/persona-customer-support.md) — Manage customer support — track tickets, respond, escalate issues.
- [`references/persona-event-coordinator.md`](references/persona-event-coordinator.md) — Plan and manage events — scheduling, invitations, and logistics.
- [`references/persona-exec-assistant.md`](references/persona-exec-assistant.md) — Manage an executive's schedule, inbox, and communications.
- [`references/persona-hr-coordinator.md`](references/persona-hr-coordinator.md) — Handle HR workflows — onboarding, announcements, and employee comms.
- [`references/persona-it-admin.md`](references/persona-it-admin.md) — Administer IT — monitor security and configure Workspace.
- [`references/persona-project-manager.md`](references/persona-project-manager.md) — Coordinate projects — track tasks, schedule meetings, and share docs.
- [`references/persona-researcher.md`](references/persona-researcher.md) — Organize research — manage references, notes, and collaboration.
- [`references/persona-sales-ops.md`](references/persona-sales-ops.md) — Manage sales workflows — track deals, schedule calls, client comms.
- [`references/persona-team-lead.md`](references/persona-team-lead.md) — Lead a team — run standups, coordinate tasks, and communicate.

---

_Adapted from googleworkspace/cli (Apache-2.0 License)._
