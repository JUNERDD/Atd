import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { parse } from '@atd/agent-contracts';
import type { ModuleRegistry } from '../../capabilities/registry.js';
import { recordCreated, type ViewSession } from '../../file-view/ledger.js';
import type { HarnessDeps } from '../../harness/deps.js';
import type { Gate } from '../../harness/gate.js';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import type { PluginRuntimes } from '../runtime/index.js';
import { buildFromTask } from './build.js';
import { pluginDiagnostics } from './diagnostics.js';
import { pluginDisplayName } from './gate-text.js';
import { agentPlugin, taskFolder } from './guards.js';
import { capabilitiesAnswer, listPlugins, slotsAnswer } from './queries.js';
import { scaffoldPlugin, snapshotOf } from './scaffold.js';
import { PLUGIN_TOOL_DESCRIPTION, PluginCallSchema, PluginToolParametersSchema } from './schema.js';
import { PLUGIN_TOOL } from './tool-name.js';

export { PLUGIN_TOOL } from './tool-name.js';

/** The default source folder, relative to the task folder. */
const DEFAULT_DIR = 'plugin';
/** Characters of one answer the model reads; the answers are bounded well below it. */
const RESULT_CHARS = 40_000;

interface ToolContext {
  dataDir: string;
  cwd: string;
  taskId: string;
  log: Logger;
  runtimes: PluginRuntimes;
  modules: ModuleRegistry;
  gate: Gate;
}

function answer(value: unknown): { text: string; details: unknown } {
  return { text: JSON.stringify(value).slice(0, RESULT_CHARS), details: {} };
}

/**
 * Runs one call. Read-only ops pass no gate; `scaffold` gates as a write inside the task folder,
 * `build` and `reload` with the plugin's `pluginBuild` scope. `session` is the session the call
 * runs in, which a scaffold records as the creator of the files it wrote.
 */
export async function runPluginCall(
  ctx: ToolContext,
  args: unknown,
  toolCallId: string,
  signal: AbortSignal | undefined,
  session?: ViewSession,
): Promise<{ text: string; details: unknown }> {
  const call = parse(PluginCallSchema, args);
  switch (call.op) {
    case 'list': {
      const plugins = await listPlugins(await PluginHost.for(ctx.dataDir, ctx.log), ctx.taskId);
      return plugins.length ? answer(plugins) : { text: 'No plugins are installed.', details: {} };
    }
    case 'slots':
      return answer(slotsAnswer(call.slot));
    case 'capabilities':
      return answer(capabilitiesAnswer(ctx.modules, call.module));
    case 'diagnostics': {
      const host = await PluginHost.for(ctx.dataDir, ctx.log);
      return answer(await pluginDiagnostics(host, ctx.runtimes, call.pluginId));
    }
    case 'scaffold': {
      const target = await taskFolder(ctx.cwd, call.dir ?? DEFAULT_DIR);
      const dir = path.relative(ctx.cwd, target);
      let from: string | undefined;
      let title = 'Start a plugin from the template';
      if (call.from !== undefined) {
        const host = await PluginHost.for(ctx.dataDir, ctx.log);
        const plugin = agentPlugin(await host.installer.list(), call.from);
        from = await snapshotOf(host.installer.revisionDir(plugin.id, plugin.revision), plugin.id);
        title = `Restore the source of ${pluginDisplayName(plugin.plugin)}`;
      }
      await ctx.gate({
        toolCallId,
        scope: { tool: 'write', location: 'inside' },
        title,
        detail: dir,
        signal,
      });
      const result = await scaffoldPlugin(target, from);
      // The session made these files, so replacing one with `write` needs no read first.
      if (session && result.created) {
        const created = result.files.map((file) => realpath(path.join(target, file)));
        const reals = (await Promise.allSettled(created)).flatMap((settled) =>
          settled.status === 'fulfilled' ? [settled.value] : [],
        );
        await recordCreated(session, reals, toolCallId);
      }
      return answer({ dir, ...result });
    }
    case 'build': {
      const folder = await taskFolder(ctx.cwd, call.dir ?? DEFAULT_DIR);
      const report = await buildFromTask(
        {
          dataDir: ctx.dataDir,
          taskId: ctx.taskId,
          log: ctx.log,
          gate: (request) => ctx.gate({ toolCallId, signal, ...request }),
        },
        { folder, dir: path.relative(ctx.cwd, folder), summary: call.summary },
      );
      return answer(report);
    }
    case 'reload': {
      const host = await PluginHost.for(ctx.dataDir, ctx.log);
      const plugin = agentPlugin(await host.installer.list(), call.pluginId);
      if (!plugin.plugin.atd?.runtime) throw new Error(`"${plugin.id}" has no runtime.`);
      const name = pluginDisplayName(plugin.plugin);
      await ctx.gate({
        toolCallId,
        scope: { tool: 'pluginBuild', pluginId: plugin.id, pluginName: name },
        title: `Restart the runtime of ${name}`,
        detail: `${plugin.id}: stops its runtime processes and clears their failures; a resident runtime starts again at once, others on their next use.`,
        signal,
      });
      return answer(await ctx.runtimes.restart(plugin.id));
    }
  }
}

/** The parent session's `plugin` tool (C40 §1). */
export function pluginExtension(deps: HarnessDeps): ExtensionFactory {
  const { runner } = deps;
  const ctx: ToolContext = {
    dataDir: runner.ctx.paths.root,
    cwd: deps.cwd,
    taskId: runner.taskId,
    log: runner.ctx.log,
    runtimes: runner.ctx.runtimes,
    modules: runner.ctx.capabilityLayer.modules,
    gate: deps.gate,
  };
  return (pi) => {
    pi.registerTool({
      name: PLUGIN_TOOL,
      label: 'Plugins',
      description: PLUGIN_TOOL_DESCRIPTION,
      parameters: PluginToolParametersSchema,
      executionMode: 'sequential',
      async execute(toolCallId, params, signal, _onUpdate, pi) {
        signal?.throwIfAborted();
        // The parent session, as its file tools know it (file-view/tools.ts `FileViews`).
        const session: ViewSession = {
          taskId: runner.taskId,
          id: pi.sessionManager.getSessionId(),
          role: 'parent',
        };
        const { text, details } = await runPluginCall(
          ctx,
          params,
          toolCallId,
          signal ?? undefined,
          session,
        );
        return { content: [{ type: 'text', text }], details };
      },
    });
  };
}
