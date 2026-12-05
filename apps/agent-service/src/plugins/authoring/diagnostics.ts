import type { PluginDetail } from '@atd/agent-contracts';
import { isAgentReservedName, isPluginName } from '@atd/plugin-kit';
import { pluginDetail } from '../detail.js';
import type { PluginHost } from '../host.js';
import type { PluginRuntimes } from '../runtime/index.js';
import { runtimeLogLines } from './logs.js';
import { readBuildRecord } from './results.js';

/**
 * `plugin diagnostics` (C40 §8): what an author needs to find out why a plugin misbehaves. The
 * last build (staging, build, type and manifest results, persisted per plugin), the runtime's
 * status and the end of its log ring (agent-built and local-folder plugins), and the plugin's own
 * diagnostics as its Settings page shows them. A plugin that never published answers its last
 * failed build.
 */

/** Runtime log lines one answer shows, newest last. */
const LOG_LINES = 60;

export async function pluginDiagnostics(
  host: PluginHost,
  runtimes: PluginRuntimes,
  pluginId: string,
): Promise<unknown> {
  if (isAgentReservedName(pluginId))
    throw new Error(`"${pluginId}" is a user app; the app tool's diagnostics covers apps.`);
  const view = await host.view();
  const plugin = view.catalog.plugins.find((entry) => entry.id === pluginId);
  const agentBuilt = !plugin || plugin.source?.kind === 'agent';
  const lastBuild =
    agentBuilt && isPluginName(pluginId) ? await readBuildRecord(host.dataDir, pluginId) : null;
  if (!plugin) {
    if (!lastBuild) throw new Error(`No plugin "${pluginId}" is installed or was built.`);
    return { pluginId, installed: false, lastBuild };
  }
  const detail = await pluginDetail(host, view, pluginId);
  const runtime = plugin.runtime ? await runtimes.status(pluginId) : null;
  const log = runtimeLogText(host.dataDir, pluginId);
  return {
    pluginId,
    installed: plugin.origin === 'installed',
    ...(plugin.source ? { source: plugin.source.kind } : {}),
    ...(plugin.revision ? { revision: plugin.revision } : {}),
    enabled: plugin.enabled,
    ...(plugin.review ? { review: plugin.review.state } : {}),
    ...(agentBuilt ? { lastBuild } : {}),
    ...(runtime ? { runtime } : {}),
    ...((agentBuilt || plugin.source?.kind === 'local') && plugin.runtime
      ? { runtimeLog: log }
      : {}),
    diagnostics: diagnosticText(detail),
  };
}

/** The newest runtime log lines of a plugin, one string each, newest last. */
export function runtimeLogText(dataDir: string, pluginId: string): string[] {
  return runtimeLogLines(dataDir, pluginId)
    .slice(-LOG_LINES)
    .map((line) => `${line.at} ${line.level} ${line.revision.slice(0, 12)}: ${line.message}`);
}

/** A plugin's diagnostics as its Settings page shows them, one string each. */
export function diagnosticText(detail: PluginDetail): string[] {
  return detail.plugin.diagnostics.map(
    (item) => `${item.level} ${item.code}${item.path ? ` ${item.path}` : ''}: ${item.message}`,
  );
}
