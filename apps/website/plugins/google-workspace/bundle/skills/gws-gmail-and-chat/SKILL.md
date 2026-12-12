---
name: gws-gmail-and-chat
description: 'Triage, read, reply, forward, filter, watch, and automate Gmail threads plus Google Chat messaging workflows.'
---

# gmail (v1)

> **PREREQUISITE:** Read `../gws-shared/SKILL.md` for auth, global flags, and security rules. If missing, run `gws generate-skills` to create it.

```bash
gws gmail <resource> <method> [flags]
```

## Helper Commands

| Command                                           | Description                                              |
| ------------------------------------------------- | -------------------------------------------------------- |
| [`+send`](references/gws-gmail-send.md)           | Send an email                                            |
| [`+triage`](references/gws-gmail-triage.md)       | Show unread inbox summary (sender, subject, date)        |
| [`+reply`](references/gws-gmail-reply.md)         | Reply to a message (handles threading automatically)     |
| [`+reply-all`](references/gws-gmail-reply-all.md) | Reply-all to a message (handles threading automatically) |
| [`+forward`](references/gws-gmail-forward.md)     | Forward a message to new recipients                      |
| [`+read`](references/gws-gmail-read.md)           | Read a message and extract its body or headers           |
| [`+watch`](references/gws-gmail-watch.md)         | Watch for new emails and stream them as NDJSON           |

## API Resources

### users

- `getProfile` — Gets the current user's Gmail profile.
- `stop` — Stop receiving push notifications for the given user mailbox.
- `watch` — Set up or update a push notification watch on the given user mailbox.
- `drafts` — Operations on the 'drafts' resource
- `history` — Operations on the 'history' resource
- `labels` — Operations on the 'labels' resource
- `messages` — Operations on the 'messages' resource
- `settings` — Operations on the 'settings' resource
- `threads` — Operations on the 'threads' resource

## Discovering Commands

Before calling any API method, inspect it:

```bash
# Browse resources and methods
gws gmail --help

# Inspect a method's required params, types, and defaults
gws schema gmail.<resource>.<method>
```

Use `gws schema` output to build your `--params` and `--json` flags.

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/gws-chat.md`](references/gws-chat.md) — Google Chat: Manage Chat spaces and messages.
- [`references/gws-chat-send.md`](references/gws-chat-send.md) — Google Chat: Send a message to a space.
- [`references/gws-gmail-forward.md`](references/gws-gmail-forward.md) — Gmail: Forward a message to new recipients.
- [`references/gws-gmail-read.md`](references/gws-gmail-read.md) — Gmail: Read a message and extract its body or headers.
- [`references/gws-gmail-reply.md`](references/gws-gmail-reply.md) — Gmail: Reply to a message (handles threading automatically).
- [`references/gws-gmail-reply-all.md`](references/gws-gmail-reply-all.md) — Gmail: Reply-all to a message (handles threading automatically).
- [`references/gws-gmail-send.md`](references/gws-gmail-send.md) — Gmail: Send an email.
- [`references/gws-gmail-triage.md`](references/gws-gmail-triage.md) — Gmail: Show unread inbox summary (sender, subject, date).
- [`references/gws-gmail-watch.md`](references/gws-gmail-watch.md) — Gmail: Watch for new emails and stream them as NDJSON.
- [`references/recipe-create-gmail-filter.md`](references/recipe-create-gmail-filter.md) — Create a Gmail filter to automatically label, star, or categorize incoming messages.
- [`references/recipe-create-vacation-responder.md`](references/recipe-create-vacation-responder.md) — Enable a Gmail out-of-office auto-reply with a custom message and date range.
- [`references/recipe-draft-email-from-doc.md`](references/recipe-draft-email-from-doc.md) — Read content from a Google Doc and use it as the body of a Gmail message.
- [`references/recipe-email-drive-link.md`](references/recipe-email-drive-link.md) — Share a Google Drive file and email the link with a message to recipients.
- [`references/recipe-forward-labeled-emails.md`](references/recipe-forward-labeled-emails.md) — Find Gmail messages with a specific label and forward them to another address.
- [`references/recipe-label-and-archive-emails.md`](references/recipe-label-and-archive-emails.md) — Apply Gmail labels to matching messages and archive them to keep your inbox clean.
- [`references/recipe-save-email-attachments.md`](references/recipe-save-email-attachments.md) — Find Gmail messages with attachments and save them to a Google Drive folder.
- [`references/recipe-save-email-to-doc.md`](references/recipe-save-email-to-doc.md) — Save a Gmail message body into a Google Doc for archival or reference.
- [`references/recipe-send-team-announcement.md`](references/recipe-send-team-announcement.md) — Send a team announcement via both Gmail and a Google Chat space.

---

_Adapted from googleworkspace/cli (Apache-2.0 License)._
