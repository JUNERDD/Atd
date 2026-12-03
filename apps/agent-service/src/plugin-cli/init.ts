import { appendFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ATD_HOST_API_VERSION } from '@atd/agent-contracts';
import { scaffoldPlugin } from '../plugins/authoring/scaffold.js';
import { PROJECT_SOURCE, PROJECT_STATE } from '../plugins/authoring/project-build.js';
import type { Output } from './output.js';
import type { Project } from './project.js';
import { editorTsconfig, writeSnapshot } from './types.js';

/**
 * `atd plugin init [dir]`: lays a project out in `dir` (the working directory by default): the
 * plugin template in `plugin/` with `engines.atd` set to this Atd's host API, an editor
 * `tsconfig.json`, `.atd/` in `.gitignore`, and the type snapshot. A file that exists is never
 * overwritten: an existing `plugin/` with content and an existing `tsconfig.json` stay as they are,
 * and a kept `tsconfig.json` brings a note that the project can live in a folder of its own.
 */

export interface InitResult {
  project: string;
  /** What init wrote, relative to the project. */
  written: string[];
  /** What it left alone because it existed. */
  kept: string[];
  notes: string[];
}

const OWN_FOLDER =
  'tsconfig.json existed, so init left it alone and the editor may not see the SDK types in .atd/sdk. In a repository that holds other work, the plugin project can live in a folder of its own, such as `atd plugin init atd-plugin`; its root need not be the repository root.';

async function exists(file: string): Promise<boolean> {
  return (await lstat(file).catch(() => null)) !== null;
}

/** Sets `extensions["best.atd"].engines.atd` of the scaffolded manifest to this host API. */
async function pinEngine(manifestFile: string): Promise<void> {
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as {
    extensions?: Record<string, { engines?: Record<string, string> }>;
  };
  const atd = manifest.extensions?.['best.atd'];
  if (!atd) return;
  atd.engines = { ...atd.engines, atd: `^${ATD_HOST_API_VERSION}` };
  await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Adds `.atd/` to `.gitignore` unless a line already ignores it. */
async function ignoreState(root: string): Promise<boolean> {
  const file = path.join(root, '.gitignore');
  const text = await readFile(file, 'utf8').catch(() => '');
  const ignored = text
    .split('\n')
    .map((line) => line.trim())
    .some((line) => line === PROJECT_STATE || line === `${PROJECT_STATE}/`);
  if (ignored) return false;
  await appendFile(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}${PROJECT_STATE}/\n`);
  return true;
}

export async function initProject(dir: string | undefined, out: Output): Promise<InitResult> {
  const requested = path.resolve(dir ?? '.');
  await mkdir(requested, { recursive: true });
  const root = await realpath(requested);
  const written: string[] = [];
  const kept: string[] = [];

  const source = path.join(root, PROJECT_SOURCE);
  const scaffold = await scaffoldPlugin(source);
  if (scaffold.created) {
    await pinEngine(path.join(source, 'plugin.json'));
    written.push(...scaffold.files.map((file) => `${PROJECT_SOURCE}/${file}`));
  } else kept.push(`${PROJECT_SOURCE}/`);

  const tsconfig = path.join(root, 'tsconfig.json');
  if (await exists(tsconfig)) kept.push('tsconfig.json');
  else {
    await writeFile(tsconfig, editorTsconfig(), { flag: 'wx' });
    written.push('tsconfig.json');
  }
  if (await ignoreState(root)) written.push('.gitignore');

  const project: Project = { root, source, state: path.join(root, PROJECT_STATE) };
  out.info('Copying the SDK types into .atd/sdk…');
  await writeSnapshot(project);
  written.push(`${PROJECT_STATE}/sdk/`);
  const notes = kept.includes('tsconfig.json') ? [OWN_FOLDER] : [];
  return { project: root, written, kept, notes };
}

export function initLines(result: InitResult): string[] {
  return [
    `Plugin project: ${result.project}`,
    ...(result.written.length ? ['Wrote:', ...result.written.map((file) => `  ${file}`)] : []),
    ...(result.kept.length ? ['Kept as it was:', ...result.kept.map((file) => `  ${file}`)] : []),
    ...result.notes.map((note) => `Note: ${note}`),
    'Next: edit plugin/, then `atd plugin check` and `atd plugin push`.',
  ];
}
