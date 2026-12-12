Run an exploratory QA dogfooding session against the web app URL below using `agent-browser`.

Target URL & focus: $ARGUMENTS

Follow the `browser-dogfooding` and `agent-browser` skills:

1. Verify `command -v agent-browser` is available, open the target URL, and inspect interactive elements with `agent-browser snapshot -i`.
2. Exercise primary user journeys, check console/network errors, verify responsive layout, and capture screenshots for every issue found.
3. Produce a structured QA report classified by severity using `templates/dogfood-report-template.md`, then close the browser session cleanly.
