import type { AtdPermissions } from '../model/atd.js';
import type { PluginComponent } from '../model/kinds.js';
import type { NormalizedPlugin } from '../model/manifest.js';
import { canonicalJson } from './canonical.js';

/**
 * Executable entry points (C3): what can run plugin code. Each is a kind-prefixed string, so the
 * set compares and diffs as plain strings:
 *
 * - `runtime:<entry>`: the runtime entry, by path only (C3 v2): code that changes within the
 *   declared permissions is not a new executable, so it needs no new review;
 * - `hook:<event>/<mode>`, `tool:<name>`, `command:<name>` (runtime handlers only) and
 *   `trigger:<name>`: the items the runtime answers for.
 */

/** The runtime's executable: its entry path, never its content (C3 v2). */
export function runtimeExecutable(entry: string): string {
  return `runtime:${entry}`;
}

/** The executable an item adds, or null for items that run no plugin code. */
export function itemExecutable(component: PluginComponent): string | null {
  switch (component.kind) {
    case 'hook':
      return `hook:${component.event}/${component.mode}`;
    case 'tool':
      return `tool:${component.name}`;
    case 'command':
      return component.handler.kind === 'runtime' ? `command:${component.name}` : null;
    case 'trigger':
      return `trigger:${component.name}`;
    case 'skill':
    case 'agent':
    case 'mcp':
    case 'instruction':
    case 'rule':
    case 'theme':
    case 'view':
    case 'surface':
    case 'automation':
    case 'preset':
    case 'statusItem':
      return null;
  }
}

/** Items that cannot work without the plugin runtime (views are filled by it). */
export function requiresRuntime(component: PluginComponent): boolean {
  return itemExecutable(component) !== null || component.kind === 'view';
}

/** Every executable of a plugin, sorted; `runtime` is `runtimeExecutable(...)` when it has one. */
export function pluginExecutables(plugin: NormalizedPlugin, runtime: string | null): string[] {
  const items = plugin.components.flatMap((component) => {
    const executable = itemExecutable(component);
    return executable === null ? [] : [executable];
  });
  const all = runtime === null ? items : [runtime, ...items];
  return [...new Set(all)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The plugin's permissions, or none when it has no Atd extension. */
export function pluginPermissions(plugin: NormalizedPlugin): AtdPermissions {
  return plugin.atd?.permissions ?? { capabilities: [], hooks: [] };
}

/** The text the permissions hash is the SHA-256 of (C3). */
export function permissionsHashInput(
  permissions: AtdPermissions,
  executables: readonly string[],
): string {
  return canonicalJson({ permissions, executables });
}

/**
 * The text a content-frozen item's hash is the SHA-256 of: the normalized component and, for an
 * item the runtime serves, the runtime's content hash, so a run that froze an item notices new
 * runtime code behind it (D14). This is run freezing only; review never reads it.
 */
export function contentHashInput(
  component: PluginComponent,
  runtimeContentHash: string | null,
): string {
  return canonicalJson({
    component,
    runtime: requiresRuntime(component) ? runtimeContentHash : null,
  });
}

/** `<kind>:<name>`, the key of item switches and fingerprint content hashes. */
export function itemKey(component: Pick<PluginComponent, 'kind' | 'name'>): string {
  return `${component.kind}:${component.name}`;
}
