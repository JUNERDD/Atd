import { ATD_HOST_API_VERSION } from '@atd/agent-contracts';
import {
  checkEngine,
  pluginPermissions,
  type InstalledPlugin,
  type PluginStateFile,
} from '@atd/plugin-kit';
import type { PluginPermissionSource, PluginPermissionView } from '../capabilities/index.js';

/**
 * Authorization's view of the installed plugins (C10), per profile. The broker reads it
 * synchronously on every plugin call, so the plugin host rebuilds it from the registry and state
 * on every resolution pass and after every change it makes (plugins/host.ts). Each rebuild takes
 * a ticket before it reads, and a rebuild that read older files never replaces a newer one, so a
 * slow read cannot bring back a plugin that was turned off meanwhile.
 */
interface PermissionIndex {
  issued: number;
  applied: number;
  views: ReadonlyMap<string, PluginPermissionView>;
}

const indexes = new Map<string, PermissionIndex>();

function indexOf(dataDir: string): PermissionIndex {
  const existing = indexes.get(dataDir);
  if (existing) return existing;
  const created: PermissionIndex = { issued: 0, applied: 0, views: new Map() };
  indexes.set(dataDir, created);
  return created;
}

/** Names features give their plugins, per profile (`provideDisplayNames`). */
const namers = new Map<string, Set<(pluginId: string) => string | undefined>>();

/**
 * Lets a feature name the plugins it owns wherever authorization and the runtime name a plugin:
 * consent prompts and failures, the authorization view, runtime status and the trust dialog. An
 * app that became a plugin is named by its overlay (C38 §3), which a rename changes without a new
 * revision, never by the app id its manifest carries. Answers the withdrawal.
 */
export function provideDisplayNames(
  dataDir: string,
  name: (pluginId: string) => string | undefined,
): () => void {
  const set = namers.get(dataDir) ?? new Set();
  set.add(name);
  namers.set(dataDir, set);
  return () => {
    set.delete(name);
    if (!set.size && namers.get(dataDir) === set) namers.delete(dataDir);
  };
}

/** The name a feature gives the plugin, when one names it. */
export function displayNameOf(dataDir: string, pluginId: string): string | undefined {
  for (const name of namers.get(dataDir) ?? []) {
    const named = name(pluginId);
    if (named !== undefined) return named;
  }
  return undefined;
}

/**
 * The plugin permission source of the profile at `dataDir`. Until its plugin host first built
 * the view, and after the host closed, no plugin is installed as far as authorization knows, so
 * every plugin call is refused. A plugin a feature names (`provideDisplayNames`) shows that name.
 */
export function pluginPermissionSource(dataDir: string): PluginPermissionSource {
  return {
    view: (pluginId) => {
      const view = indexes.get(dataDir)?.views.get(pluginId);
      const name = view && displayNameOf(dataDir, pluginId);
      return view && name !== undefined ? { ...view, name } : view;
    },
  };
}

/** A ticket for a rebuild about to read the registry and state. */
export function permissionTicket(dataDir: string): number {
  const index = indexOf(dataDir);
  index.issued += 1;
  return index.issued;
}

/** Rebuilds the view from what a rebuild with `ticket` read, unless a later one already did. */
export function applyPluginPermissions(
  dataDir: string,
  ticket: number,
  installed: readonly InstalledPlugin[],
  state: PluginStateFile,
): void {
  const index = indexOf(dataDir);
  if (ticket <= index.applied) return;
  index.applied = ticket;
  index.views = new Map(installed.map((plugin) => [plugin.id, permissionView(plugin, state)]));
}

/** Forgets the profile's view when its plugin host closes. */
export function clearPluginPermissions(dataDir: string): void {
  indexes.delete(dataDir);
}

/**
 * One installed plugin as authorization sees it: on only while its switch is on and its engine
 * range accepts this host; its current declarations; and the declarations of the scope the user
 * last reviewed. Without a recorded review that is the baseline scope, which declares nothing, so
 * an upgraded or agent-published plugin reaches no capability until its review is accepted (D7).
 */
function permissionView(installed: InstalledPlugin, state: PluginStateFile): PluginPermissionView {
  const { id, plugin } = installed;
  const reviewed = Object.hasOwn(state.reviews, id) ? state.reviews[id] : undefined;
  return {
    name: plugin.manifest.displayName ?? id,
    enabled:
      (checkEngine(plugin, ATD_HOST_API_VERSION)?.compatible ?? true) &&
      !state.disabled.includes(id),
    permissionsHash: installed.fingerprint.permissionsHash,
    capabilities: pluginPermissions(plugin).capabilities,
    reviewedCapabilities: reviewed?.permissions.capabilities ?? [],
  };
}
