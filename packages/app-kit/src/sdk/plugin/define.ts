import type { PluginDefinition } from './types.ts';

/** The mark the runtime reads to tell a plugin from an app backend (`runtime/bootstrap.mjs`). */
const PLUGIN_MARK = Symbol.for('atd.definePlugin');

/**
 * Declares a plugin runtime: its entry default-exports the result. The runtime calls `onStart`
 * once per process, then serves the functions the service asks for (hooks, tools, commands, views,
 * triggers, api) with the plugin's `atd`, and calls `onStop` before the process exits. The result
 * is the definition itself, marked (`Symbol.for('atd.definePlugin') === true`, not enumerable).
 */
export function definePlugin<Definition extends PluginDefinition>(
  definition: Definition,
): Definition {
  return Object.defineProperty({ ...definition }, PLUGIN_MARK, { value: true });
}
