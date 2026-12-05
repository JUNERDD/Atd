---
title: MCP servers
description: Give the agent tools from other programs and services. Add a local command or a remote server, sign in, allow it to run and manage it in Settings.
section: use
order: 6
updated: 2026-12-05
---

An MCP server is a program or service that offers the agent tools over the Model Context Protocol: your calendar, a database, a code host and so on. Once you add a server and it is ready, every task can use its tools. This page shows how to add one, what you approve, and how to manage it.

## What a server gives the agent

A server's page in Settings counts what it Offers: tools, resources and prompts. The agent works with the first two:

- **Tools** are actions the agent can call. Each call is approved like the task's other actions: Manual approval asks every time, Auto approval lets a model check it and asks about risky ones, and Always allow runs it. An automation running without you is refused a call that would need your answer.
- **Resources** are files and data the server shares. The agent reads them only when you turn on Let the agent read resources for that server.

## Local and remote servers

Atd connects to servers in three ways, which Settings calls the Transport:

| Transport             | What it is                                                  |
| --------------------- | ----------------------------------------------------------- |
| Local command (stdio) | A program Atd starts on your Mac                            |
| Streamable HTTP       | A remote server at a URL                                    |
| HTTP with SSE         | An older remote server that streams with Server-Sent Events |

A server's own documentation says which one it is, and gives the command or the URL to use.

## Ask the agent to add one

In any task, name the server, paste its setup instructions, or just say what you want, such as "connect my GitHub". The agent checks the servers you already have, takes the command or URL from the server's documentation, and asks only when it must:

- **Which server**, when you named only what you want. It offers the servers it found, the service's official one first.
- **How a remote server signs in**, when the documentation doesn't say.

It never asks you to paste a token or password. Before saving, Atd shows a plain summary of what will be stored and asks you to confirm, whatever permission level the task uses. If the server needs your approval to run, the conversation shows it right there.

## Add one in Settings

1. Open Settings › Extensions, click Add, and under Create choose MCP server.
2. On Add MCP server, enter a Server id, such as `github`: letters, digits, `-` and `_`, up to 128 characters. It can't be changed later.
3. Choose the Transport.
4. For Local command (stdio), enter the Command and its Arguments, one argument per line. Spaces inside a line stay part of the argument, so no quoting is needed.
5. For a remote server, enter its URL, starting with `http://` or `https://`, and choose its Authentication: None, Bearer token or OAuth.
6. Under Agent access, choose Tool loading and whether to Let the agent read resources.
7. Click Add server.

For example, the form's own example is a server for your files, with `npx` as its Command and these Arguments:

```text title="Arguments"
-y
@modelcontextprotocol/server-filesystem
~/Documents
```

Settings has no import for a JSON configuration from a server's documentation. Copy its command, arguments or URL into the fields, or paste the configuration into a task and ask the agent to add the server. The Add MCP server page also offers Create with AI.

## Allow a server to run

A local server runs a program on your Mac with your permissions, so it starts only after you allow it. So does a remote server that sends a token from an environment variable. You allow the server as it stands: if its command, arguments or token variable change, it needs your approval again and shows Changed since approval.

- **In the task where the agent added it**, the conversation says the server needs your approval to run. Click Allow….
- **In Settings**, open the server's page and, under Status, click Review and allow….

Either way, a system dialog asks Allow “name” to run on this Mac? and lists exactly what you allow: for a local server, the command, its arguments, working directory and environment; for a remote one, its address and the values it sends. Click Allow to Run. Its tools are available from your next message. To take the approval back, click Withdraw approval on the server's page.

> [!WARNING]
> Allow only servers you added yourself and trust. A local server can do anything you can do on your Mac.

## Sign in to a remote server

**OAuth.** Save the server, then click Authenticate in its status and sign in with your browser. If the browser shows an authorization code, paste it in the server's row in the Extensions list and click Complete authentication. Atd keeps the sign-in in the system credential store. The OAuth client fields are optional; fill them in only when the server needs a client registered in advance.

**Bearer token.** You don't type the token into Atd. In Token environment variable, name the variable it is read from, such as `GITHUB_TOKEN`. Atd reads the variable each time it connects. A variable you export only in your shell profile doesn't reach Atd when you open it from the Dock or Finder, so set it for apps on your Mac in Terminal, for example like this, then quit and reopen Atd:

```sh
launchctl setenv GITHUB_TOKEN your-token
```

## Use a server's tools

A task uses the tools of every server that is on and ready when they fit the request. To point the agent at one server, type `@` in the composer and pick it: the agent prefers that server's tools for the message, and every other tool stays available.

Tool loading decides how a server's tools reach the agent:

- **Automatic** offers them with every request while the server has up to 10 tools. With more, the agent searches for the ones it needs.
- **Always available** offers every tool with every request. It suits servers with a few tools.
- **Load on demand** keeps them out until the agent searches for them, which saves room on servers with many tools.

The server's state shows in Settings and in the `@` list: Ready, Connecting…, Needs sign-in, Waiting for approval, Disconnected, Error or Disabled. When an enabled server is unavailable when a run starts—for example, waiting for approval, needing sign-in or failing to connect—Atd skips its tools instead of blocking the task and reports the skipped server and reason to the agent, so it knows those tools are missing and can tell you what to check. When a server is disconnected or failed, Connect on its page tries again, and Last error says what went wrong.

## Manage and remove servers

In Settings › Extensions, choose the MCP filter.

- **Turn off** a server with its switch. Later runs don't use it, and its settings stay.
- **Change** it on its page: edit the fields and click Save changes, or use Edit with AI. To run a different command for a server that has environment variables, or to move a server with saved headers or a token to another site, remove it and add it again: Atd sends those values only where you first set them.
- **Remove** it with Remove on its page. Later runs can't use it. Its sign-in at the service is not revoked; do that at the service if you need to.

## Servers from plugins

A plugin can bring MCP servers. They appear as `<plugin>:<server>` and are read-only: you turn them on and off with the plugin or one by one, and a local one still needs your approval before it starts. They load their tools automatically and don't share resources with the agent.

To change one, open it and choose Duplicate to Personal. The copy starts turned off, and Atd lists the secret values it didn't copy so you can enter them again. See [Plugins overview](/docs/plugins), and [Skills and MCP servers](/docs/plugin-manifest#skills-and-mcp-servers) if you are building one.

## Related

- [Skills and subagents](/docs/skills-and-subagents): procedures and specialists for recurring work.
- [Memory](/docs/memory): what the agent remembers about you.
- [MCP and skills](/features/mcp-and-skills): an overview of what Atd connects to.
