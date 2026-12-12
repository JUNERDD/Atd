---
name: gws-calendar-meet-tasks
description: 'Check agendas, find free time, schedule Calendar events, run Google Meet spaces, manage Google Tasks, and Classroom.'
---

# calendar (v3)

> **PREREQUISITE:** Read `../gws-shared/SKILL.md` for auth, global flags, and security rules. If missing, run `gws generate-skills` to create it.

```bash
gws calendar <resource> <method> [flags]
```

## Helper Commands

| Command                                        | Description                               |
| ---------------------------------------------- | ----------------------------------------- |
| [`+insert`](references/gws-calendar-insert.md) | create a new event                        |
| [`+agenda`](references/gws-calendar-agenda.md) | Show upcoming events across all calendars |

## API Resources

### acl

- `delete` — Deletes an access control rule.
- `get` — Returns an access control rule.
- `insert` — Creates an access control rule.
- `list` — Returns the rules in the access control list for the calendar.
- `patch` — Updates an access control rule. This method supports patch semantics.
- `update` — Updates an access control rule.
- `watch` — Watch for changes to ACL resources.

### calendarList

- `delete` — Removes a calendar from the user's calendar list.
- `get` — Returns a calendar from the user's calendar list.
- `insert` — Inserts an existing calendar into the user's calendar list.
- `list` — Returns the calendars on the user's calendar list.
- `patch` — Updates an existing calendar on the user's calendar list. This method supports patch semantics.
- `update` — Updates an existing calendar on the user's calendar list.
- `watch` — Watch for changes to CalendarList resources.

### calendars

- `clear` — Clears a primary calendar. This operation deletes all events associated with the primary calendar of an account.
- `delete` — Deletes a secondary calendar. Use calendars.clear for clearing all events on primary calendars.
- `get` — Returns metadata for a calendar.
- `insert` — Creates a secondary calendar.
  The authenticated user for the request is made the data owner of the new calendar.

Note: We recommend to authenticate as the intended data owner of the calendar. You can use domain-wide delegation of authority to allow applications to act on behalf of a specific user. Don't use a service account for authentication. If you use a service account for authentication, the service account is the data owner, which can lead to unexpected behavior.

- `patch` — Updates metadata for a calendar. This method supports patch semantics.
- `update` — Updates metadata for a calendar.

### channels

- `stop` — Stop watching resources through this channel

### colors

- `get` — Returns the color definitions for calendars and events.

### events

- `delete` — Deletes an event.
- `get` — Returns an event based on its Google Calendar ID. To retrieve an event using its iCalendar ID, call the events.list method using the iCalUID parameter.
- `import` — Imports an event. This operation is used to add a private copy of an existing event to a calendar. Only events with an eventType of default may be imported.
  Deprecated behavior: If a non-default event is imported, its type will be changed to default and any event-type-specific properties it may have will be dropped.
- `insert` — Creates an event.
- `instances` — Returns instances of the specified recurring event.
- `list` — Returns events on the specified calendar.
- `move` — Moves an event to another calendar, i.e. changes an event's organizer. Note that only default events can be moved; birthday, focusTime, fromGmail, outOfOffice and workingLocation events cannot be moved.
- `patch` — Updates an event. This method supports patch semantics.
- `quickAdd` — Creates an event based on a simple text string.
- `update` — Updates an event.
- `watch` — Watch for changes to Events resources.

### freebusy

- `query` — Returns free/busy information for a set of calendars.

### settings

- `get` — Returns a single user setting.
- `list` — Returns all user settings for the authenticated user.
- `watch` — Watch for changes to Settings resources.

## Discovering Commands

Before calling any API method, inspect it:

```bash
# Browse resources and methods
gws calendar --help

# Inspect a method's required params, types, and defaults
gws schema calendar.<resource>.<method>
```

Use `gws schema` output to build your `--params` and `--json` flags.

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/gws-calendar-agenda.md`](references/gws-calendar-agenda.md) — Google Calendar: Show upcoming events across all calendars.
- [`references/gws-calendar-insert.md`](references/gws-calendar-insert.md) — Google Calendar: Create a new event.
- [`references/gws-classroom.md`](references/gws-classroom.md) — Google Classroom: Manage classes, rosters, and coursework.
- [`references/gws-meet.md`](references/gws-meet.md) — Manage Google Meet conferences.
- [`references/gws-tasks.md`](references/gws-tasks.md) — Google Tasks: Manage task lists and tasks.
- [`references/recipe-batch-invite-to-event.md`](references/recipe-batch-invite-to-event.md) — Add a list of attendees to an existing Google Calendar event and send notifications.
- [`references/recipe-block-focus-time.md`](references/recipe-block-focus-time.md) — Create recurring focus time blocks on Google Calendar to protect deep work hours.
- [`references/recipe-create-classroom-course.md`](references/recipe-create-classroom-course.md) — Create a Google Classroom course and invite students.
- [`references/recipe-create-events-from-sheet.md`](references/recipe-create-events-from-sheet.md) — Read event data from a Google Sheets spreadsheet and create Google Calendar entries for each row.
- [`references/recipe-create-meet-space.md`](references/recipe-create-meet-space.md) — Create a Google Meet meeting space and share the join link.
- [`references/recipe-create-task-list.md`](references/recipe-create-task-list.md) — Set up a new Google Tasks list with initial tasks.
- [`references/recipe-find-free-time.md`](references/recipe-find-free-time.md) — Query Google Calendar free/busy status for multiple users to find a meeting slot.
- [`references/recipe-plan-weekly-schedule.md`](references/recipe-plan-weekly-schedule.md) — Review your Google Calendar week, identify gaps, and add events to fill them.
- [`references/recipe-reschedule-meeting.md`](references/recipe-reschedule-meeting.md) — Move a Google Calendar event to a new time and automatically notify all attendees.
- [`references/recipe-review-meet-participants.md`](references/recipe-review-meet-participants.md) — Review who attended a Google Meet conference and for how long.
- [`references/recipe-review-overdue-tasks.md`](references/recipe-review-overdue-tasks.md) — Find Google Tasks that are past due and need attention.
- [`references/recipe-schedule-recurring-event.md`](references/recipe-schedule-recurring-event.md) — Create a recurring Google Calendar event with attendees.
- [`references/recipe-share-event-materials.md`](references/recipe-share-event-materials.md) — Share Google Drive files with all attendees of a Google Calendar event.

---

_Adapted from googleworkspace/cli (Apache-2.0 License)._
