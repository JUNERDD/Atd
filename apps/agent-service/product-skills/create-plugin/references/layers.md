# Choose the lowest layer that does the job

A plugin's parts come in four layers. Use the lowest one that delivers what the user asked for, and climb only for what it cannot do:

1. **Declarative content.** Skills, MCP servers, instructions, rules, prompt commands, themes, presets, layout, automations, a settings form and status items. Atd checks and applies them itself, and no plugin code runs.
2. **Host-rendered UI.** Commands placed in Atd's slots, and host views: lists, grids, details and forms that Atd draws from data the plugin returns. Also notifications and the status item in the menu bar or Windows system tray.
3. **Surfaces.** HTML documents for what Atd cannot draw: a tool's results shown in their own way, an overlay, the home screen, a window or a floating panel.
4. **Runtime code.** A sandboxed Node process. It runs hooks on the agent's work, tools, commands that run code, view handlers, triggers, and the functions the plugin's surfaces call.

Lower layers cost the user less:

- They need no process. A runtime starts on demand and must answer a hook within its deadline, start-up included.
- The review lists what they do in plain terms.
- They look and behave like the rest of Atd.
- They keep working when Atd changes.

Some typical choices:

- A fixed policy on a tool call is a rule, not a hook.
- Text the model should always see is an instruction, not a `prompt.compose` hook.
- A list the user acts on is a host view, not a surface.
- A recurring prompt is a plugin automation of a prompt command.

Reach for code when the behaviour depends on the user's settings, on data the plugin keeps, or on the outside world.

Where each layer is described: declarative parts in `manifest.md`, host-rendered UI and themes in `ui.md`, surfaces in `surfaces.md`, runtime code in `sdk.md` and its hooks in `hooks.md`.
