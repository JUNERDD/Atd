---
title: Connect a model
description: Connect Atd to a model provider by signing in, adding an API key, or using a cloud or local server, then manage models, aliases and usage.
section: start
order: 3
updated: 2026-12-05
---

Atd brings no model of its own. Its agent works with the model providers you connect: an account you sign in to, an API key, a cloud service or a model running on your own machine. Connect at least one before your first task.

## Ways to connect

Settings › Models › Add provider opens the provider catalog. It sorts providers by how they connect:

| Category         | How you connect                                                                                                                     | Examples                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Account login    | Sign in to your account in the browser. There is no key to copy.                                                                    | OpenAI with a ChatGPT plan, OpenRouter                                                                                        |
| API keys         | Paste a key you create in the provider's console.                                                                                   | Anthropic, Google, xAI, DeepSeek, Mistral, Groq, Kimi, Z.AI, Zhipu BigModel, MiniMax, Alibaba Cloud Model Studio, Xiaomi MiMo |
| Cloud services   | Use your cloud account. Amazon Bedrock and Google Vertex AI can use the AWS or Google Cloud credentials already set up on your Mac. | Amazon Bedrock, Azure, Google Vertex AI, Cloudflare                                                                           |
| Local and custom | Point Atd at a model server on your Mac or your network. A key is optional.                                                         | Ollama, LM Studio, llama.cpp, vLLM, Custom provider                                                                           |

Some providers offer more than one connection method, such as a ChatGPT plan or an API key for OpenAI, or a coding plan or a pay-as-you-go API for others. You pick one when you add the provider. To switch methods later, add another connection: you can keep several, even for the same provider.

## Add a provider

1. Open Settings from the task panel's header, or press ⌘ , and choose Models.
2. On the Providers tab, choose Add provider.
3. Pick a category or search, then choose a provider.
4. If the provider offers more than one, pick a Connection method.
5. Fill in what the form asks for: an API key, or for a local or custom server its address under Advanced settings. Cloud services also ask for details such as a region or a project.
6. Choose Save connection. For an account login, the button signs you in instead and continues in your browser.

The connection appears in the list with its status, for example API key saved · Not yet verified. Keys and sign-ins are encrypted on your Mac, in the macOS keychain.

![The Models page of Atd's Settings, on its Providers tab: one connected provider marked Default, with its models listed.](/media/docs/models/providers.en.webp)

Next, choose the connection's [default model](#choose-the-default-model). To check that it works, open the connection and choose Verify model access. It sends one small request, which may use credits, and runs no tools.

### Use a ChatGPT plan

Add OpenAI and choose ChatGPT plan. Atd shows what the connection shares: it receives your account ID and email to identify the connection, and sends OpenAI the content of your tasks. Turn on I understand and agree to connect, then choose Sign in to ChatGPT and finish in your browser.

Allow background use is off by default. While it is off, automations, memory maintenance and other background tasks don't use your plan. If your account can't share its plan with Atd, connect OpenAI with an API key instead.

### Use a local model or a custom server

Start your model server first. Then, under Local and custom, choose Ollama, LM Studio, llama.cpp or vLLM. Atd fills in the server's usual address, such as `http://localhost:11434/v1` for Ollama, and needs no key unless your server asks for one. It reads the list of models from the server and never downloads or loads a model itself.

For any other compatible server or gateway, choose Custom provider and enter its Base URL under Advanced settings. When the server doesn't list a model, add it under Custom models: its exact Model ID, its Protocol (OpenAI Chat Completions, OpenAI Responses or Anthropic Messages), its Context window and Maximum output tokens, and whether it supports Reasoning and Image input.

> [!WARNING]
> An address that starts with `http://` and isn't on your own Mac sends your key and your conversations unencrypted. Use one only with a server and a network you trust.

## Choose the default model

Each connection has its own default model, and one connection is the default provider, marked Default. New conversations start with the default provider's default model.

1. In Settings › Models, click the model button on a connection's row. It reads Choose model until you pick one.
2. Choose a Model. The same menu sets its Effort, how much the model reasons before it answers, and its Context when the model offers more than one context window.
3. To make another connection the default provider, open its More menu, or right-click its row, and choose Make default provider. The connection needs a default model first.

The first connection you connect becomes the default provider. If you set a [model alias](#model-aliases) as the default, new conversations start with that alias instead.

## Change the model for a task

In the task panel, the model button under the message box, on the right, shows the model your next message will use. Click it to choose another Model from any connected provider, or to change its Effort or Context. You can also type `/model` in the message box.

A conversation keeps the model you pick in it, and its later messages use it. Without a pick, it keeps the model it last ran with, so changing a default in Settings never changes a conversation you already started. A pick you make in a new conversation also stays for the next new conversations, until you pick again.

Commands, automations and Screen understanding in Settings › Computer use can each have a model of their own. See [Commands and shortcuts](/docs/commands), [Automations](/docs/automations) and [Computer use](/docs/computer-use).

### Model aliases

A model alias saves a connection, a model, a context window and an effort under one name, such as Daily or Complex tasks. Create one with Add alias on the Model aliases tab of Settings › Models, or save what the message box currently uses with Save as new alias in its model menu.

Switch aliases in the model menu, or cycle through them with ⌘ ⇧ M. To start new conversations with an alias, choose Set as default in its menu. Commands and automations can use an alias too: edit the alias once, and every command and automation bound to it follows.

## What goes to the provider

- Requests go from your Mac straight to the provider of the model in use. No Atd server sits in between, and there is no Atd account.
- A request carries your message, the conversation so far, and the attachments and tool results the task includes. The provider handles them under its own policies.
- Atd sends a few short requests of its own on the task's model: a title for a longer new conversation, the Auto approval check of an action, and suggested next steps after a reply. The Auto approval check sees only what you typed in the task and the action it checks. You can turn titles and suggestions off with Summary titles and Suggest next steps in Settings › Agent.
- With a local model, requests go to your own server. Tools you allow, such as web search or an MCP server, still reach the services they use.

## Costs and usage

Atd charges nothing for model use. Your provider bills its own account or plan, at its own prices, for every request: your tasks, Verify model access, and background work such as automations.

- A model with a long-context tier may charge more above a certain size. Its Context menu shows Higher rate above that size.
- When a ChatGPT plan reaches a limit, Atd pauses requests on that connection. Review your usage in ChatGPT settings (through View usage › Manage usage), then resume requests in the connection's settings, or pick another provider.

### Plan usage and balances

For providers that publish quota windows or prepaid balances, Atd surfaces your allowance right where you manage and pick models:

- **In Settings › Models:** each connection row displays a second line with its plan badge (when using a plan) and either the used percentage for each allowance window or the remaining balance.
- **In the composer's model menu:** the active connection shows an allowance strip at the top with progress bars for each window and the soonest reset time, or the remaining balance.
- **Warning colors:** window usage shifts to a warning color at 75% used and an alert color at 90% used.
- **Full details and manual refresh:** open a connection's More menu and choose View usage to see every reported window with its next reset time, or the account balance and monthly spend limit when reported, and click Refresh to fetch the latest numbers. If an automatic check fails or is paused, the connection row and model menu also show a Retry or Refresh action.

Supported providers:

| Kind              | Providers                                                                                           | What Atd shows                                                                                                                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Allowance windows | Kimi Code, Z.AI & Zhipu BigModel Coding Plan, MiniMax M Plan (International and China), OpenCode Go | 5-hour session and weekly windows; OpenCode Go also reports a monthly window (Kimi Code also reports monthly quotas and booster balance when returned; a Z.AI or Zhipu key without a Coding Plan falls back to balance) |
| Prepaid balances  | Moonshot API (International USD and China CNY), DeepSeek, OpenRouter                                | Remaining account or per-key balance (and monthly spend limit on OpenRouter when configured)                                                                                                                            |

Providers that do not publish plan usage (such as Anthropic, Google, OpenAI API, MiniMax pay-as-you-go API, or connections pointed at a custom gateway) show No usage limits reported inline, omit the strip in the model menu, and direct you to the provider's billing page in View usage.

## Next

- [Your first task](/docs/first-task): open the task panel and hand Atd something to do.
