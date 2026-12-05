import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { PluginIcon } from '@atd/agent-contracts';
import type { InstalledPlugin, PluginDiagnostic } from '@atd/plugin-kit';
import type { PluginHost } from '../host.js';
import { MAX_ICON_BYTES, normalizeSvgIcon, type NormalizedIcon } from './svg-icon.js';

/**
 * Plugin icons for the UI (T5.3): a component's `icon`, an SVG inside its plugin, read from the
 * installed revision and normalized (`svg-icon.ts`). Revisions are content-addressed and never
 * change in place, so a file's result is kept per revision path; what was left out of it becomes
 * a warning on the plugin, and an unusable icon leaves the component without one, so hosts show
 * the plugin's initial badge.
 */

export interface LoadedIcon {
  icon?: PluginIcon;
  diagnostics: PluginDiagnostic[];
}

/** Normalized files by `<revision dir>\0<path>`; cleared whole once it holds this many. */
const MAX_CACHED = 512;
const normalized = new Map<string, Promise<NormalizedIcon & { escaped?: boolean }>>();

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function readIcon(root: string, relative: string) {
  let file: string;
  let realRoot: string;
  try {
    [realRoot, file] = await Promise.all([realpath(root), realpath(path.resolve(root, relative))]);
  } catch {
    return { problems: ['the file is missing'] };
  }
  if (!inside(realRoot, file)) return { problems: ['it is outside the plugin'], escaped: true };
  try {
    if ((await stat(file)).size > MAX_ICON_BYTES)
      return { problems: [`the file is larger than ${MAX_ICON_BYTES / 1024} KB`] };
    return normalizeSvgIcon(await readFile(file, 'utf8'));
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : 'the file could not be read'] };
  }
}

/** The icon `component` names, normalized, with what was wrong with it as its diagnostics. */
export async function componentIcon(
  host: PluginHost,
  plugin: InstalledPlugin,
  component: { kind: string; name: string; icon?: string },
): Promise<LoadedIcon> {
  const relative = component.icon;
  if (relative === undefined) return { diagnostics: [] };
  const root = host.installer.revisionDir(plugin.id, plugin.revision);
  const key = `${root}\0${relative}`;
  let pending = normalized.get(key);
  if (!pending) {
    if (normalized.size >= MAX_CACHED) normalized.clear();
    pending = readIcon(root, relative);
    normalized.set(key, pending);
  }
  const { icon, problems, escaped } = await pending;
  const about = { path: relative, component: { kind: component.kind, name: component.name } };
  const diagnostics: PluginDiagnostic[] = problems.map((problem) => ({
    level: 'warning',
    code: escaped ? 'path-escape' : 'invalid-component',
    message: `The icon of ${component.kind} "${component.name}" ${icon ? 'leaves out' : 'is not used:'} ${problem}.`,
    ...about,
  }));
  return icon === undefined ? { diagnostics } : { icon, diagnostics };
}
