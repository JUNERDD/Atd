import { readFile } from 'node:fs/promises';
import type { PluginDevelopment } from '@atd/agent-contracts';
import type { InstalledPlugin } from '@atd/plugin-kit';
import { atomicWrite } from '../config.js';
import { pluginHostPath } from './host.js';

type DevelopmentFailure = NonNullable<PluginDevelopment['failure']>;

/** An installed plugin whose source is a local folder, the only kind that can follow it. */
export type LocalPlugin = InstalledPlugin & { source: { kind: 'local' } };

export function isLocal(plugin: InstalledPlugin): plugin is LocalPlugin {
  return plugin.source.kind === 'local';
}

/** What a running development mode knows beyond the stored switch (plugins/development.ts). */
export interface DevelopmentLive {
  state(pluginId: string): PluginDevelopment['state'];
  failure(pluginId: string): DevelopmentFailure | undefined;
}

/** The development mode each profile's service runs, by dataDir. */
const live = new Map<string, DevelopmentLive>();

const followFile = (dataDir: string) => pluginHostPath(dataDir, 'development.json');

/**
 * The plugins that follow their source folder (C23), as stored in the plugin host's directory so
 * the switch survives a service restart. A missing or unreadable file reads as none following:
 * the switch is a convenience, and the plugin page shows it off so it can be turned on again.
 */
export async function readFollowed(dataDir: string): Promise<Set<string>> {
  try {
    const raw: unknown = JSON.parse(await readFile(followFile(dataDir), 'utf8'));
    const follow = typeof raw === 'object' && raw !== null ? Reflect.get(raw, 'follow') : null;
    return new Set(
      Array.isArray(follow)
        ? follow.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [],
    );
  } catch {
    return new Set();
  }
}

export async function writeFollowed(dataDir: string, ids: ReadonlySet<string>): Promise<void> {
  await atomicWrite(followFile(dataDir), { follow: [...ids].sort() });
}

/** Makes `state` what plugin details report for `dataDir`; answers the withdrawal. */
export function serveDevelopmentState(dataDir: string, state: DevelopmentLive): () => void {
  live.set(dataDir, state);
  return () => {
    if (live.get(dataDir) === state) live.delete(dataDir);
  };
}

/**
 * `PluginDetail.development` (C27): present only for a plugin installed from a local folder. The
 * state and the last failure come from the running development mode; without one (a service
 * that does not watch), the plugin reads as idle.
 */
export async function developmentOf(
  dataDir: string,
  installed: LocalPlugin,
): Promise<PluginDevelopment>;
export async function developmentOf(
  dataDir: string,
  installed: InstalledPlugin,
): Promise<PluginDevelopment | undefined>;
export async function developmentOf(
  dataDir: string,
  installed: InstalledPlugin,
): Promise<PluginDevelopment | undefined> {
  if (!isLocal(installed)) return undefined;
  const served = live.get(dataDir);
  const failure = served?.failure(installed.id);
  return {
    sourcePath: installed.source.path.slice(0, 4096),
    follow: (await readFollowed(dataDir)).has(installed.id),
    state: served?.state(installed.id) ?? 'idle',
    ...(failure ? { failure } : {}),
  };
}
