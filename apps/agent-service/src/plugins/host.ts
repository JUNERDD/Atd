import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ATD_HOST_API_VERSION } from '@atd/agent-contracts';
import {
  createRunSnapshot,
  resolveCatalog,
  type InstalledPlugin,
  type PluginRunSnapshot,
  type PluginStateFile,
  type ResolvedCatalog,
  type ReviewedScope,
  type SecretStore,
  type SubstitutionContext,
} from '@atd/plugin-kit';
import {
  createPluginInstaller,
  type PluginInstaller,
  type ReviewedRevision,
  type RevisionRef,
} from '@atd/plugin-kit/node';
import { createLogger, type Logger } from '../logging.js';
import { readServiceId, servicePaths } from '../storage.js';
import { clearDevCatalog, devCatalogFetchFor } from './dev-catalog.js';
import {
  HOST_PLUGIN_IDS,
  loadHostPlugins,
  RESERVED_PLUGIN_IDS,
  type HostCatalog,
} from './host-plugins.js';
import { emitPluginLifecycle, type PluginLifecycleEvent } from './lifecycle-events.js';
import { migrateLegacySkills } from './migrate.js';
import { applyPluginPermissions, clearPluginPermissions, permissionTicket } from './permissions.js';
import { keyringSecretStore } from './secrets.js';
import {
  applySettingsNeedsConfig,
  readPluginSettingsSubstitution,
} from './settings-substitution.js';
import { readPluginShortcutPolicy } from './shortcut-policy.js';

/**
 * Refuses an agent bundle named like a built-in plugin, as the install preview does (routes.ts
 * `checkedPreview`). A missing or unreadable manifest is left to the installer to report.
 */
async function refuseHostPluginName(dir: string): Promise<void> {
  const text = await readFile(path.join(dir, 'plugin.json'), 'utf8').catch(() => null);
  let manifest: unknown;
  try {
    manifest = text === null ? null : JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return;
  }
  const name = typeof manifest === 'object' && manifest && 'name' in manifest && manifest.name;
  if (typeof name === 'string' && HOST_PLUGIN_IDS.includes(name))
    throw new TypeError(`Invalid plugin: "${name}" is the name of a built-in plugin.`);
  if (typeof name === 'string' && RESERVED_PLUGIN_IDS.includes(name))
    throw new TypeError(`Invalid plugin: "${name}" is a reserved plugin id.`);
}

/**
 * A path under `<dataDir>/plugin-host`, the host's own plugin files (rendered skills, run
 * snapshots, the migration marker). The installer owns `<dataDir>/plugins` except its `.work`
 * folder, the agent's authoring work area (build folders and build records,
 * `authoring/results.ts`), which the installer never lists.
 */
export function pluginHostPath(dataDir: string, ...parts: string[]): string {
  return path.join(dataDir, 'plugin-host', ...parts);
}

/**
 * Per dataDir, every holder of revisions outside runs (the profile's runtimes, the app versions),
 * kept from collection.
 */
const retainers = new Map<string, Set<() => Iterable<RevisionRef>>>();

/**
 * Keeps the revisions `retained` names from plugin-kit's revision collection for `dataDir` until
 * the returned release runs; collection keeps the union of every holder's. Runs keep theirs
 * through run references; this covers revisions a process still runs after an update and the
 * revisions an app's versions name, which no run references.
 */
export function retainPluginRevisions(
  dataDir: string,
  retained: () => Iterable<RevisionRef>,
): () => void {
  const holders = retainers.get(dataDir) ?? new Set();
  holders.add(retained);
  retainers.set(dataDir, holders);
  return () => {
    holders.delete(retained);
    if (!holders.size && retainers.get(dataDir) === holders) retainers.delete(dataDir);
  };
}

/** Every revision the holders of `dataDir` retain now. */
function retainedRevisions(dataDir: string): RevisionRef[] {
  return [...(retainers.get(dataDir) ?? [])].flatMap((retained) => [...retained()]);
}

/** Everything one resolution pass saw: the catalog and the inputs it was computed from. */
export interface PluginView {
  catalog: ResolvedCatalog;
  installed: InstalledPlugin[];
  /** The persisted installer state, without the memory-pause overlay. */
  state: PluginStateFile;
  host: HostCatalog;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The service's plugin authority for one dataDir (D1): one plugin-kit installer rooted at
 * `<dataDir>/plugins`, the keyring secret store, and the host plugins synthesized from the
 * service's own stores. Resolution is recomputed per call from those stores, so a store edited
 * elsewhere (a command save, an MCP configure) is reflected without a cache to invalidate. The one
 * thing kept between calls is authorization's view of installed plugins (plugins/permissions.ts),
 * rebuilt by every resolution pass and every change made through the host's own methods, which
 * also announce the lifecycle (plugins/lifecycle-events.ts).
 */
export class PluginHost {
  private static readonly hosts = new Map<string, Promise<PluginHost>>();

  private constructor(
    readonly dataDir: string,
    readonly agentDir: string,
    readonly installer: PluginInstaller,
    private readonly secrets: SecretStore,
    readonly log: Logger,
  ) {}

  /**
   * The host for `dataDir`, created once. Before anyone reads the catalog, creation brings the
   * stored models of installed plugins up to the running adapters (installer `renormalize`) and
   * migrates the legacy installed skills (plugins/migrate.ts); the first caller's logger is kept.
   */
  static for(dataDir: string, log?: Logger): Promise<PluginHost> {
    const existing = PluginHost.hosts.get(dataDir);
    if (existing) return existing;
    const pending = PluginHost.create(dataDir, log ?? createLogger('warn'));
    void pending.catch(() => PluginHost.hosts.delete(dataDir));
    PluginHost.hosts.set(dataDir, pending);
    return pending;
  }

  /**
   * Settles the profile's host for a stopping service. Creation writes under the dataDir (the
   * renormalized registry, the legacy migration and its marker), and the plugin routes start it
   * with the service without awaiting it, so a creation still running finishes first and none of
   * its writes outlive the service. A failed creation has nothing left to settle. The next `for`
   * creates the host anew; until it rebuilds authorization's view, plugin calls are refused.
   */
  static async closeFor(dataDir: string): Promise<void> {
    await PluginHost.hosts.get(dataDir)?.catch(() => undefined);
    PluginHost.hosts.delete(dataDir);
    clearDevCatalog(dataDir);
    clearPluginPermissions(dataDir);
  }

  private static async create(dataDir: string, log: Logger): Promise<PluginHost> {
    const paths = servicePaths(dataDir);
    const secrets = keyringSecretStore(await readServiceId(paths), log);
    const catalogUrl = process.env.ATD_PLUGIN_CATALOG_URL?.trim() || undefined;
    const installer = createPluginInstaller({
      root: path.join(dataDir, 'plugins'),
      secrets,
      logger: { info: log.info, warn: log.warn },
      hostApiVersion: ATD_HOST_API_VERSION,
      retainedRevisions: () => retainedRevisions(dataDir),
      fetch: devCatalogFetchFor(dataDir),
      ...(catalogUrl ? { catalogUrl } : {}),
    });
    const host = new PluginHost(dataDir, paths.agentDir, installer, secrets, log);
    await installer.renormalize().then(
      // Renormalizing never records a review, so a plugin whose declarations grew keeps running
      // only its reviewed part (D7); its list entry and page say it needs review.
      ({ needsReview }) => {
        if (needsReview.length)
          log.warn(
            'Installed plugins ask for more than was reviewed; only the reviewed part runs.',
            { plugins: needsReview },
          );
      },
      (error: unknown) => {
        log.warn('Re-normalizing installed plugins failed; it runs again on the next start.', {
          error: messageOf(error),
        });
      },
    );
    const migrated = await migrateLegacySkills(host).catch((error: unknown) => {
      log.warn('Legacy skill migration failed; it runs again on the next start.', {
        error: messageOf(error),
      });
      return [];
    });
    await host.refreshPermissions().catch((error: unknown) => {
      log.warn('Plugin permissions could not be read; plugin calls are refused until they are.', {
        error: messageOf(error),
      });
    });
    // Announced once `for` answers this host: a listener that reads the catalog awaits it.
    if (migrated.length)
      setImmediate(() => {
        for (const pluginId of migrated)
          void emitPluginLifecycle(dataDir, { type: 'installed', pluginId }, log);
      });
    return host;
  }

  hostDir(...parts: string[]): string {
    return pluginHostPath(this.dataDir, ...parts);
  }

  /**
   * Resolves host and installed plugins now. Host item switches come from their own stores
   * (loadHostPlugins), so installer state only ever holds installed and shared plugins' switches.
   */
  async view(): Promise<PluginView> {
    const ticket = permissionTicket(this.dataDir);
    const [installed, state, host] = await Promise.all([
      this.installer.list(),
      this.installer.readState(),
      loadHostPlugins(this.dataDir, this.agentDir, this.log),
    ]);
    applyPluginPermissions(this.dataDir, ticket, installed, state);
    const catalog = resolveCatalog({
      host: host.plugins,
      installed,
      state,
      secretsSet: await this.secretsSet(installed),
      hostApiVersion: ATD_HOST_API_VERSION,
      shortcuts: await readPluginShortcutPolicy(this.dataDir, host.commands, this.log),
    });
    for (const plugin of catalog.plugins)
      plugin.diagnostics.push(...(host.diagnostics.get(plugin.id) ?? []));
    await applySettingsNeedsConfig(this.dataDir, this.log, installed, catalog.plugins);
    return { catalog, installed, state, host };
  }

  /** The run snapshot of a view: effective items, and the revisions of the plugins they use. */
  static runSnapshot(view: PluginView): PluginRunSnapshot {
    const revisions = Object.fromEntries(
      view.installed.map((plugin) => [plugin.id, plugin.revision]),
    );
    return createRunSnapshot(view.catalog, revisions);
  }

  /**
   * Turns an installed or shared plugin on or off. Turning one on throws plugin-kit
   * `PluginEngineError` when its engine range rejects this host; turning one off ends its
   * capability calls in flight (`disabled`); turning one on lets its runtime and triggers start
   * (`enabled`).
   */
  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
    await this.installer.setPluginEnabled(pluginId, enabled);
    await this.changed({ type: enabled ? 'enabled' : 'disabled', pluginId });
  }

  /** Gives or withdraws the resident grant of the plugin's runtime (C12, `residentGrant`). */
  async setResidentGrant(pluginId: string, granted: boolean): Promise<void> {
    await this.installer.setResidentGrant(pluginId, granted);
    await this.changed({ type: 'residentGrant', pluginId, granted });
  }

  /** Installs or updates a previewed bundle (`installed`); an update keeps the reviewed scope (D7). */
  async install(previewId: string): Promise<InstalledPlugin> {
    const installed = await this.installer.install(previewId);
    await this.changed({ type: 'installed', pluginId: installed.id });
    return installed;
  }

  /**
   * Publishes a bundle an agent task built in `dir` as a revision of an `agent` source (plugin-kit
   * `publish`). A new plugin starts off and unreviewed; nothing beyond what installing always
   * allowed runs until the user accepts its review. App builds (apps/plugin/revision.ts) and the
   * `plugin` tool (authoring/build.ts) publish through it; a built-in plugin's name is refused.
   */
  async publishAgentPlugin(input: { dir: string; taskId: string }): Promise<InstalledPlugin> {
    await refuseHostPluginName(input.dir);
    const installed = await this.installer.publish(input);
    await this.changed({ type: 'installed', pluginId: installed.id });
    return installed;
  }

  /**
   * Records the installed revision's whole scope as reviewed. Throws plugin-kit
   * `PluginReviewConflictError` when `reviewed` no longer names the installed revision and hash.
   */
  async acceptReview(pluginId: string, reviewed: ReviewedRevision): Promise<ReviewedScope> {
    const scope = await this.installer.acceptReview(pluginId, reviewed);
    await this.changed({ type: 'reviewAccepted', pluginId, scope });
    return scope;
  }

  /** Removes an installed plugin with its state, data and secrets (`removed`). */
  async uninstall(pluginId: string): Promise<void> {
    await this.installer.uninstall(pluginId);
    await this.changed({ type: 'removed', pluginId });
  }

  /** After a stored change: rebuild authorization's view first, then notify lifecycle listeners. */
  private async changed(event: PluginLifecycleEvent | null): Promise<void> {
    await this.refreshPermissions();
    if (event) await emitPluginLifecycle(this.dataDir, event, this.log);
  }

  /** Rebuilds authorization's view of installed plugins from the registry and state. */
  private async refreshPermissions(): Promise<void> {
    const ticket = permissionTicket(this.dataDir);
    const [installed, state] = await Promise.all([
      this.installer.list(),
      this.installer.readState(),
    ]);
    applyPluginPermissions(this.dataDir, ticket, installed, state);
  }

  /** Substitution values for one installed plugin revision (plugin-kit `substitute*`). */
  async substitution(
    plugin: InstalledPlugin,
    revision = plugin.revision,
  ): Promise<SubstitutionContext> {
    const options = plugin.plugin.userConfig;
    return {
      root: this.installer.revisionDir(plugin.id, revision),
      data: await this.installer.dataDir(plugin.id),
      config: await this.installer.readConfig(plugin.id, options),
      sensitive: new Set(options.filter((option) => option.sensitive).map((option) => option.key)),
      env: process.env,
      ...(await readPluginSettingsSubstitution(this.dataDir, this.log, plugin)),
    };
  }

  /** Sensitive config keys with a stored secret, per installed plugin. */
  async secretsSet(installed: readonly InstalledPlugin[]): Promise<Record<string, string[]>> {
    const entries = await Promise.all(
      installed.map(async (plugin) => {
        const sensitive = plugin.plugin.userConfig.filter((option) => option.sensitive);
        const set = await Promise.all(
          sensitive.map(async (option) =>
            (await this.secrets.get(plugin.id, option.key)) === null ? [] : [option.key],
          ),
        );
        return [plugin.id, set.flat()] as const;
      }),
    );
    return Object.fromEntries(entries);
  }
}
