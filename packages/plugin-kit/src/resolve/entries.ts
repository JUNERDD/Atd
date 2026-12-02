import { installedItemName } from './names.js';
import type { PluginDiagnostic } from '../model/diagnostics.js';
import {
  isContentKind,
  kindRecord,
  type PluginCounts,
  type PluginItemKind,
} from '../model/kinds.js';
import type {
  HostPlugin,
  InstalledPlugin,
  ItemBlocker,
  PluginStateFile,
  ResolvedItem,
  ResolvedPlugin,
} from '../model/records.js';
import { checkEngine, engineMismatchMessage } from './engine.js';
import { itemKey } from './executables.js';
import { currentScope, itemAllowed, reviewStatus } from './review.js';

/**
 * One plugin and its items before collisions are applied. For an installed plugin `installed` is
 * its record, and `items[i]` is `installed.plugin.components[i]`.
 */
export interface CatalogEntry {
  plugin: ResolvedPlugin;
  items: ResolvedItem[];
  installed?: InstalledPlugin;
}

type Blocker = ItemBlocker;

/** Own-property lookup: plugin ids such as `constructor` are valid and must not hit the prototype. */
function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function countItems(items: readonly { kind: PluginItemKind }[]): PluginCounts {
  const counts = kindRecord(() => 0);
  for (const item of items) counts[item.kind] += 1;
  return counts;
}

function item(
  base: Omit<ResolvedItem, 'enabled' | 'blockedBy'>,
  blockedBy: Blocker | undefined,
): ResolvedItem {
  return blockedBy === undefined
    ? { ...base, enabled: true }
    : { ...base, enabled: false, blockedBy };
}

export function hostEntry(host: HostPlugin, state: PluginStateFile): CatalogEntry {
  const enabled = host.toggleable ? !state.disabled.includes(host.id) : true;
  const items = host.items.map((hostItem) =>
    item(
      {
        pluginId: host.id,
        kind: hostItem.kind,
        localName: hostItem.name,
        name: hostItem.name,
        itemEnabled: hostItem.enabled,
      },
      !enabled ? 'plugin' : !hostItem.enabled ? 'item' : undefined,
    ),
  );
  return {
    plugin: {
      id: host.id,
      origin: 'host',
      name: host.name,
      description: host.description,
      enabled,
      enableable: true,
      toggleable: host.toggleable,
      removable: false,
      updatable: false,
      needsConfig: false,
      counts: countItems(items),
      diagnostics: [],
    },
    items,
  };
}

/** Required options without a default and without a stored value (or stored secret). */
function missingConfigKeys(
  installed: InstalledPlugin,
  state: PluginStateFile,
  secretsSet: Record<string, string[]>,
): string[] {
  const values = own(state.config, installed.id) ?? {};
  const secrets = own(secretsSet, installed.id) ?? [];
  return installed.plugin.userConfig
    .filter((option) => option.required && option.default === undefined)
    .filter((option) =>
      option.sensitive ? !secrets.includes(option.key) : !Object.hasOwn(values, option.key),
    )
    .map((option) => option.key);
}

/**
 * Whether the stored resident grant was given for the installed revision's permissions hash (C12):
 * a grant counts only for the permissions it was given for.
 */
export function residentGranted(installed: InstalledPlugin, state: PluginStateFile): boolean {
  const grant = own(state.resident ?? {}, installed.id);
  return grant?.granted === true && grant.permissionsHash === installed.fingerprint.permissionsHash;
}

/**
 * An installed plugin and its items. Blockers apply in `ItemBlocker` order: an incompatible
 * engine range, the plugin switch, the item switch, the review (while the plugin needs review,
 * only items its reviewed scope covers run), then missing required config.
 */
export function installedEntry(
  installed: InstalledPlugin,
  state: PluginStateFile,
  secretsSet: Record<string, string[]>,
  hostApiVersion: string,
): CatalogEntry {
  const { id, plugin } = installed;
  const engine = checkEngine(plugin, hostApiVersion);
  const enableable = engine?.compatible ?? true;
  const enabled = enableable && !state.disabled.includes(id);
  const disabledItems = own(state.items, id) ?? [];
  const missing = missingConfigKeys(installed, state, secretsSet);
  const needsConfig = missing.length > 0;
  const scope = currentScope(plugin, installed.fingerprint);
  const review = reviewStatus(scope, own(state.reviews, id));
  const items = plugin.components.map((component) => {
    const key = itemKey(component);
    const itemEnabled = !disabledItems.includes(key);
    const outsideReview =
      review.state === 'needs-review' && !itemAllowed(component, review.allowed, scope.runtime);
    const blockedBy: Blocker | undefined = !enableable
      ? 'engine'
      : !enabled
        ? 'plugin'
        : !itemEnabled
          ? 'item'
          : outsideReview
            ? 'review'
            : needsConfig
              ? 'config'
              : undefined;
    const contentHash = isContentKind(component.kind)
      ? own(installed.fingerprint.content, key)
      : undefined;
    return item(
      {
        pluginId: id,
        kind: component.kind,
        localName: component.name,
        name: installedItemName(installed, component.name),
        itemEnabled,
        ...(contentHash === undefined ? {} : { contentHash }),
      },
      blockedBy,
    );
  });
  const diagnostics: PluginDiagnostic[] = [...plugin.diagnostics];
  if (engine !== undefined && !engine.compatible) {
    diagnostics.push({
      level: 'error',
      code: 'engine-mismatch',
      message: engineMismatchMessage(engine, hostApiVersion),
    });
  }
  if (review.state === 'needs-review') {
    diagnostics.push({
      level: 'warning',
      code: 'needs-review',
      message:
        'This version asks for more than you last reviewed. Only what you reviewed runs until you review it again.',
    });
  }
  if (needsConfig) {
    diagnostics.push({
      level: 'warning',
      code: 'needs-config',
      message: `Required settings are missing: ${missing.join(', ')}.`,
    });
  }
  return {
    plugin: {
      id,
      origin: 'installed',
      name: id,
      ...(plugin.manifest.displayName === undefined
        ? {}
        : { displayName: plugin.manifest.displayName }),
      description: plugin.manifest.description ?? '',
      ...(plugin.manifest.version === undefined ? {} : { version: plugin.manifest.version }),
      format: plugin.format,
      source: installed.source,
      revision: installed.revision,
      ...(plugin.manifest.license === undefined ? {} : { license: plugin.manifest.license }),
      installedAt: installed.installedAt,
      enabled,
      enableable,
      toggleable: true,
      removable: true,
      updatable: installed.source.kind !== 'agent',
      needsConfig,
      counts: countItems(items),
      diagnostics,
      ...(engine === undefined ? {} : { engine }),
      review,
      ...(plugin.atd?.runtime ? { runtime: { entry: plugin.atd.runtime.entry } } : {}),
      ...(installed.fingerprint.runtimeContentHash === undefined
        ? {}
        : { runtimeContentHash: installed.fingerprint.runtimeContentHash }),
      ...(plugin.atd?.runtime?.resident === true
        ? { resident: { granted: residentGranted(installed, state) } }
        : {}),
    },
    items,
    installed,
  };
}
