Generate a concise Feishu/Lark daily or weekly standup brief using the local `lark-cli`.

Date range or focus: $ARGUMENTS

Follow the `lark-calendar-and-meetings` skill and its `references/lark-workflow-standup-report.md` guide:

1. Verify `lark-cli auth status` first.
2. Fetch upcoming calendar agenda (`lark-cli calendar +agenda`) and open tasks (`lark-cli task +get-my-tasks`).
3. Summarize schedule highlights, overdue or due-soon tasks, and suggested priorities cleanly.
