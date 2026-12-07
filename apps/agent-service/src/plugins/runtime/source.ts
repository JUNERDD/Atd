import {
  checkEngine,
  currentScope,
  NET_FETCH_OP,
  residentGranted,
  reviewStatus,
  runtimeExecutable,
  type AllowedScope,
  type InstalledPlugin,
  type PluginSourceSpec,
  type PluginStateFile,
  type RuntimeActivation,
} from '@atd/plugin-kit';
import {
  ATD_HOST_API_VERSION,
  CAPABILITY_ANY_HOST,
  type RuntimeRegistry,
} from '@atd/agent-contracts';
import { isAppPlugin } from '../../apps/app-plugin.js';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import { displayNameOf } from '../permissions.js';
import { RuntimeFailure } from './errors.js';

/** What the manifest lets a runtime register; `ready` may report nothing beyond it. */
export interface DeclaredRegistry {
  /** Functions of commands with a `runtime` handler. */
  commands: ReadonlySet<string>;
  tools: ReadonlySet<string>;
  /** Hook events. */
  hooks: ReadonlySet<string>;
  views: ReadonlySet<string>;
  /** Functions of triggers. */
  triggers: ReadonlySet<string>;
}

/** One installed revision's runtime, as the manager starts it. */
export interface RuntimeSpec {
  pluginId: string;
  /** What the user knows it by: an app's own name for a user app (`displayNameOf`). */
  name: string;
  version?: string;
  revision: string;
  source: PluginSourceSpec;
  /** The entry module, relative to `versionDir`. */
  entry: string;
  versionDir: string;
  dataDir: string;
  activation: readonly RuntimeActivation[];
  /** Binds the trusted tier (C3 v2); absent when plugin-kit could not hash the entry tree. */
  runtimeContentHash?: string;
  declared: DeclaredRegistry;
  /** Why the runtime may not start now, or null when it may. */
  blocked: string | null;
  /** Asks to keep running and the user granted it for the current permissions (C12). */
  resident: boolean;
  /** A user app that became a plugin (`isAppPlugin`): its runtime is the app's backend. */
  app: boolean;
  /**
   * A user app whose reviewed scope declares `net.fetch` for any host (the migration grant, C6):
   * its backend may run with direct internet while the user's grant for it stands (sandbox.ts).
   */
  anyHost: boolean;
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function declaredOf(plugin: InstalledPlugin): DeclaredRegistry {
  const commands = new Set<string>();
  const tools = new Set<string>();
  const hooks = new Set<string>();
  const views = new Set<string>();
  const triggers = new Set<string>();
  for (const component of plugin.plugin.components) {
    if (component.kind === 'command' && component.handler.kind === 'runtime')
      commands.add(component.handler.fn);
    else if (component.kind === 'tool') tools.add(component.name);
    else if (component.kind === 'hook') hooks.add(component.event);
    else if (component.kind === 'view') views.add(component.name);
    else if (component.kind === 'trigger') triggers.add(component.fn);
  }
  return { commands, tools, hooks, views, triggers };
}

/**
 * Why the installed plugin's runtime may not start: the same switch and engine check as
 * authorization's view (plugins/permissions.ts), and the reviewed scope, which must include the
 * runtime entry (`runtime:<entry>`, C3 v2) for it to run at all (D7).
 */
function blockedOf(
  plugin: InstalledPlugin,
  state: PluginStateFile,
  allowed: AllowedScope,
  entry: string,
): string | null {
  if (checkEngine(plugin.plugin, ATD_HOST_API_VERSION)?.compatible === false)
    return 'Its engine range does not accept this version of Atd.';
  if (state.disabled.includes(plugin.id)) return 'The plugin is turned off.';
  if (!allowed.executables.includes(runtimeExecutable(entry)))
    return 'Its runtime has not been reviewed yet.';
  return null;
}

/** Whether the reviewed scope lets the plugin reach any host through `net.fetch` (C6). */
function reachesAnyHost(allowed: AllowedScope): boolean {
  return allowed.capabilities.some(
    (capability) =>
      capability.op === NET_FETCH_OP && (capability.hosts ?? []).includes(CAPABILITY_ANY_HOST),
  );
}

/**
 * Reads installed plugins' runtimes from the plugin host's installer: the registry and state
 * files, without the catalog resolution (which reads keychain secrets) a full view needs.
 */
export class RuntimeSource {
  constructor(
    private readonly dataDir: string,
    private readonly log: Logger,
  ) {}

  /** Every installed plugin with a runtime, at its installed revision. */
  async all(): Promise<RuntimeSpec[]> {
    const host = await PluginHost.for(this.dataDir, this.log);
    const [installed, state] = await Promise.all([
      host.installer.list(),
      host.installer.readState(),
    ]);
    const specs = await Promise.all(installed.map((plugin) => this.spec(host, plugin, state)));
    return specs.filter((spec) => spec !== null);
  }

  /** One plugin's runtime at its installed revision; null when not installed or without one. */
  async get(pluginId: string): Promise<RuntimeSpec | null> {
    return (await this.all()).find((spec) => spec.pluginId === pluginId) ?? null;
  }

  private async spec(
    host: PluginHost,
    plugin: InstalledPlugin,
    state: PluginStateFile,
  ): Promise<RuntimeSpec | null> {
    const runtime = plugin.plugin.atd?.runtime;
    if (!runtime) return null;
    const { manifest } = plugin.plugin;
    const { allowed } = reviewStatus(
      currentScope(plugin.plugin, plugin.fingerprint),
      own(state.reviews, plugin.id),
    );
    const blocked = blockedOf(plugin, state, allowed, runtime.entry);
    const app = isAppPlugin(plugin);
    return {
      pluginId: plugin.id,
      name: displayNameOf(this.dataDir, plugin.id) ?? manifest.displayName ?? plugin.id,
      ...(manifest.version === undefined ? {} : { version: manifest.version }),
      revision: plugin.revision,
      source: plugin.source,
      entry: runtime.entry,
      versionDir: host.installer.revisionDir(plugin.id, plugin.revision),
      // The Windows guardian creates a missing data directory only under verified parents.
      dataDir:
        process.platform === 'win32'
          ? host.installer.dataPath(plugin.id)
          : await host.installer.dataDir(plugin.id),
      activation: runtime.activation,
      ...(plugin.fingerprint.runtimeContentHash === undefined
        ? {}
        : { runtimeContentHash: plugin.fingerprint.runtimeContentHash }),
      declared: declaredOf(plugin),
      blocked,
      resident: blocked === null && runtime.resident && residentGranted(plugin, state),
      app,
      anyHost: app && reachesAnyHost(allowed),
    };
  }
}

/**
 * Checks what a runtime registered against its manifest (IPC v2 `ready`): a command, tool, hook,
 * view or trigger the manifest does not declare fails the start, so a runtime never serves more
 * than was reviewed. `api` functions and widgets have no manifest declaration.
 */
export function checkRegistry(registry: RuntimeRegistry, declared: DeclaredRegistry): void {
  const extra = [
    ...registry.commands.filter((fn) => !declared.commands.has(fn)).map((fn) => `command ${fn}`),
    ...registry.tools.filter((name) => !declared.tools.has(name)).map((name) => `tool ${name}`),
    ...registry.hooks.filter((event) => !declared.hooks.has(event)).map((e) => `hook ${e}`),
    ...registry.views.filter((name) => !declared.views.has(name)).map((name) => `view ${name}`),
    ...registry.triggers.filter((fn) => !declared.triggers.has(fn)).map((fn) => `trigger ${fn}`),
  ];
  if (extra.length)
    throw new RuntimeFailure(
      'runtime_registry_mismatch',
      `The runtime registered what its manifest does not declare: ${extra.slice(0, 8).join(', ')}.`,
    );
}
