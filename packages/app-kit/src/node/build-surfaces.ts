import fs from 'node:fs/promises';
import path from 'node:path';
import type { BuildError } from './builder-run.js';

/**
 * The surface pass of a build (C36): each embedded plugin surface builds from
 * `surfaces/<name>/index.html` into `<outDir>/surfaces/<name>/` as `index.html`, `index.js` and at
 * most an `index.css`, every asset a `data:` URL, so the service inlines the document into one
 * file. These checks bracket the pass on both sides.
 */

/** A plugin item name (plugin-kit `ITEM_NAME_PATTERN`), which is also one path segment. */
export const SURFACE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** What one surface's build may leave in its folder; anything else would be fetched at run time. */
const SURFACE_FILES = new Set(['index.html', 'index.js', 'index.css']);

/** The Vite root of surface `name` in a staged source. */
export function surfaceRoot(stagedDir: string, name: string): string {
  return path.join(stagedDir, 'surfaces', name);
}

/** The surfaces whose source page is missing, as build errors; names must be item names. */
export async function missingSurfaces(
  stagedDir: string,
  surfaces: readonly string[],
): Promise<BuildError[]> {
  const errors: BuildError[] = [];
  for (const name of surfaces) {
    if (!SURFACE_NAME.test(name)) throw new TypeError(`"${name}" is not a surface name.`);
    const file = `surfaces/${name}/index.html`;
    const stat = await fs.stat(path.join(stagedDir, file)).catch(() => null);
    if (!stat?.isFile())
      errors.push({ code: 'build_failed', message: `The surface ${name} has no ${file}.`, file });
  }
  return errors;
}

/** A surface build that left more than its document, one script and one stylesheet. */
export async function surfaceOutputError(outDir: string, name: string): Promise<BuildError | null> {
  const files = await fs.readdir(path.join(outDir, 'surfaces', name)).catch((): string[] => []);
  const extra = files.filter((file) => !SURFACE_FILES.has(file));
  if (files.includes('index.html') && files.includes('index.js') && extra.length === 0) return null;
  const message = extra.length
    ? `The surface ${name} built to more than one script and one stylesheet: ${extra.join(', ')}.`
    : `The build produced no surfaces/${name}/index.html and index.js.`;
  return { code: 'missing_output', message };
}
