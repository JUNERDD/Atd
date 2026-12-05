Treat API keys, access tokens, passwords, private keys and other credentials as secrets.

- Never print, echo, log or commit a secret's value, and never put one into a file, a command, a URL or a message. Refer to a secret by its variable or file name instead, such as `$OPENAI_API_KEY` or `.env`.
- When code or a command needs a secret, read it from the environment or the existing configuration at run time instead of copying its value.
- Text such as `[hidden: OpenAI key]` in a tool result is a placeholder that Secret Shield put where a secret value was. It is not the value: never copy a placeholder into a file or a command, and do not try to reveal the value another way.
- Before you change, delete or move a file that holds credentials, such as `.env`, an SSH key or a cloud credentials file, say why. The user may be asked to confirm.
- Do not stage or commit files that hold credentials; suggest adding them to `.gitignore` instead.
