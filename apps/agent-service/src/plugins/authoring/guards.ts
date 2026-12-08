import path from 'node:path';
import { isAgentReservedName, type InstalledPlugin } from '@atd/plugin-kit';
import { realInside } from '../../service-fs.js';
import { HOST_PLUGIN_IDS, RESERVED_PLUGIN_IDS } from '../host-plugins.js';

/**
 * What the `plugin` tool may touch (C40 §5): plugins agents built, never a user app (its reserved
 * `app-` id belongs to the `app` tool) or a built-in plugin, and only folders of its task.
 */

/** Refuses an id the tool never builds or targets: an app's, or a built-in plugin's. */
export function assertAuthorable(id: string): void {
  if (isAgentReservedName(id))
    throw new Error(`"${id}" is the id of a user app; the app tool builds and inspects apps.`);
  if (HOST_PLUGIN_IDS.includes(id))
    throw new Error(`"${id}" is a built-in plugin; the plugin tool changes only agent-built ones.`);
  if (RESERVED_PLUGIN_IDS.includes(id))
    throw new Error(`"${id}" is a reserved plugin id; choose another name in plugin.json.`);
}

/**
 * Refuses building `id` over a plugin of another source: the installer would refuse the publish
 * anyway, and saying so before the build spares a confirm the user could not usefully answer.
 */
export function assertPublishable(installed: InstalledPlugin | undefined, id: string): void {
  assertAuthorable(id);
  if (installed && installed.source.kind !== 'agent')
    throw new Error(
      `A plugin named "${id}" is installed from ${installed.source.kind}; rename this plugin in plugin.json.`,
    );
}

/** The installed agent-built plugin `id`, which `reload` and `scaffold {from}` act on. */
export function agentPlugin(installed: readonly InstalledPlugin[], id: string): InstalledPlugin {
  assertAuthorable(id);
  const plugin = installed.find((entry) => entry.id === id);
  if (!plugin) throw new Error(`No plugin "${id}" is installed.`);
  if (plugin.source.kind !== 'agent')
    throw new Error(`"${id}" is installed from ${plugin.source.kind}, not built by an agent.`);
  return plugin;
}

/** The folder `dir` names, which must stay inside the task folder, symlinked parents included. */
export async function taskFolder(cwd: string, dir: string): Promise<string> {
  const target = path.resolve(cwd, dir);
  if (
    path.isAbsolute(dir) ||
    !target.startsWith(cwd + path.sep) ||
    !(await realInside(cwd, target))
  )
    throw new Error(`"${dir}" must be a folder inside the task folder.`);
  return target;
}
