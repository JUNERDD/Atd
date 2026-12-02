import { stat } from 'node:fs/promises';
import {
  localize,
  normalizePlugin,
  type InstalledPlugin,
  type PluginComponent,
  type SurfaceComponent,
} from '@atd/plugin-kit';
import { isAppPlugin } from '../../apps/app-plugin.js';
import { LedgerNotFound } from '../../ledger.js';
import type { PluginHost, PluginView } from '../host.js';

/** One plugin surface as a route asks for it; `revision` absent means the installed one. */
export interface SurfaceRef {
  pluginId: string;
  surface: string;
  revision?: string;
}

/** A surface found for a route, with whether it may be shown now. */
export interface FoundSurface {
  installed: InstalledPlugin;
  pluginName: string;
  /** The revision asked for, or the installed one. */
  revision: string;
  /**
   * The surface as `revision` declares it; the installed revision's declaration when `revision`
   * was collected, so a description can still name its type and title.
   */
  component: SurfaceComponent;
  /** The revision's files are gone (plugin-kit collected it). */
  collected: boolean;
  /**
   * The plugin and the surface's item are effective (on, engine accepted, reviewed, configured)
   * and the revision's files exist.
   */
  available: boolean;
}

const isSurface = (component: PluginComponent): component is SurfaceComponent =>
  component.kind === 'surface';

/** Declared surfaces of older revisions by `<dataDir>\0<plugin>\0<revision>`; revisions never change. */
const MAX_REVISIONS = 32;
const older = new Map<string, Promise<readonly SurfaceComponent[] | null>>();

/**
 * The surfaces `revision` of an installed plugin declares, or null when its files are gone. The
 * installed registry keeps only the current revision's model, so an older revision a tool call
 * names is normalized again from its own files, as plugin-kit normalized it when it was current.
 */
async function revisionSurfaces(
  host: PluginHost,
  installed: InstalledPlugin,
  revision: string,
): Promise<readonly SurfaceComponent[] | null> {
  if (revision === installed.revision) return installed.plugin.components.filter(isSurface);
  const key = `${host.dataDir}\0${installed.id}\0${revision}`;
  let pending = older.get(key);
  if (!pending) {
    if (older.size >= MAX_REVISIONS) older.clear();
    pending = readRevisionSurfaces(host, installed, revision);
    older.set(key, pending);
    // A revision that is not there now may be published later; only what was read is kept.
    void pending.then((surfaces) => {
      if (surfaces === null) older.delete(key);
    });
  }
  return pending;
}

async function readRevisionSurfaces(
  host: PluginHost,
  installed: InstalledPlugin,
  revision: string,
): Promise<readonly SurfaceComponent[] | null> {
  try {
    if (!(await stat(host.installer.revisionDir(installed.id, revision))).isDirectory())
      return null;
  } catch {
    return null;
  }
  try {
    const plugin = await normalizePlugin(host.installer.revisionFs(installed.id, revision), {
      fallbackName: installed.plugin.manifest.name,
    });
    return plugin.components.filter(isSurface);
  } catch (error) {
    host.log.warn('An older plugin revision could not be read for its surfaces.', {
      pluginId: installed.id,
      revision,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * The surface `ref` names. Throws `LedgerNotFound` for a plugin that is not installed, or a
 * surface neither the revision nor (when the revision was collected) the installed one declares.
 * Whether it is effective comes from its catalog item; a surface only an older revision declares
 * has none, so it follows its plugin and the item switch the user may have left for its name.
 * A user app's window is declared only so the plugin model knows its size: it opens through the
 * app routes (C38 §2), so every surface route reads an app plugin's surfaces as unknown.
 */
export async function findSurface(
  host: PluginHost,
  view: PluginView,
  ref: SurfaceRef,
): Promise<FoundSurface> {
  const installed = view.installed.find((plugin) => plugin.id === ref.pluginId);
  const resolved = view.catalog.plugins.find((plugin) => plugin.id === ref.pluginId);
  if (!installed || !resolved) throw new LedgerNotFound('Plugin', ref.pluginId);
  if (isAppPlugin(installed)) throw new LedgerNotFound('Surface', ref.surface);
  const revision = ref.revision ?? installed.revision;
  const declared = await revisionSurfaces(host, installed, revision);
  const named = (component: SurfaceComponent) => component.name === ref.surface;
  const component = (declared ?? installed.plugin.components.filter(isSurface)).find(named);
  if (!component) throw new LedgerNotFound('Surface', ref.surface);
  const item = view.catalog.items.find(
    (entry) =>
      entry.pluginId === ref.pluginId &&
      entry.kind === 'surface' &&
      entry.localName === ref.surface,
  );
  const effective = item
    ? item.enabled
    : resolved.enabled &&
      resolved.engine?.compatible !== false &&
      !(view.state.items[ref.pluginId] ?? []).includes(`surface:${ref.surface}`);
  return {
    installed,
    pluginName: (installed.plugin.manifest.displayName || installed.id).slice(0, 256),
    revision,
    component,
    collected: declared === null,
    available: declared !== null && effective,
  };
}

/** The surface's title in `language`, or undefined when its manifest names none. */
export function surfaceTitle(found: FoundSurface, language: string): string | undefined {
  const { title } = found.component;
  if (title === undefined) return undefined;
  const text = localize(found.installed.plugin.atd?.locales, title, language).slice(0, 4000);
  return text || undefined;
}
