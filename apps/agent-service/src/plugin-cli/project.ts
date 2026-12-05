import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isPluginName } from '@atd/plugin-kit';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { writeTextAtomic } from '../config.js';
import { PROJECT_SOURCE, PROJECT_STATE } from '../plugins/authoring/project-build.js';
import { CliError, EXIT } from './output.js';

/**
 * The project folder `atd plugin init` lays out: the plugin's source in `plugin/`, the CLI's own
 * state in `.atd/` (`project.json`, the type snapshot `sdk/`, the built `build/`). Commands find
 * it from the folder they are given, or from the working directory upwards.
 */

export interface Project {
  /** The project folder, absolute and real. */
  root: string;
  /** `<root>/plugin`. */
  source: string;
  /** `<root>/.atd`. */
  state: string;
}

/** What the CLI remembers about a project: the plugin it installed, and into which data dir. */
const ProjectFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    pluginId: Type.Optional(Type.String({ maxLength: 128 })),
    /** The data dir of the Atd that installed it (installed app or development). */
    dataDir: Type.Optional(Type.String({ maxLength: 4096 })),
  },
  { additionalProperties: false },
);
export type ProjectFile = Static<typeof ProjectFileSchema>;

async function isFile(file: string): Promise<boolean> {
  return (await lstat(file).catch(() => null))?.isFile() ?? false;
}

function projectOf(root: string): Project {
  return {
    root,
    source: path.join(root, PROJECT_SOURCE),
    state: path.join(root, PROJECT_STATE),
  };
}

/** Whether `dir` is a project: it has `.atd/project.json` or `plugin/plugin.json`. */
async function isProject(dir: string): Promise<boolean> {
  return (
    (await isFile(path.join(dir, PROJECT_STATE, 'project.json'))) ||
    (await isFile(path.join(dir, PROJECT_SOURCE, 'plugin.json')))
  );
}

/**
 * The project at `dir`, or the nearest one above the working directory when `dir` is absent.
 * Throws a usage error naming where it looked.
 */
export async function findProject(dir?: string): Promise<Project> {
  if (dir !== undefined) {
    const real = await realpath(path.resolve(dir)).catch(() => null);
    if (real && (await isProject(real))) return projectOf(real);
    throw new CliError(
      `${path.resolve(dir)} is not a plugin project (no plugin/plugin.json); \`atd plugin init\` lays one out.`,
      EXIT.usage,
    );
  }
  let current = await realpath(process.cwd());
  for (;;) {
    if (await isProject(current)) return projectOf(current);
    const parent = path.dirname(current);
    if (parent === current)
      throw new CliError(
        'No plugin project here or above (no plugin/plugin.json); pass its folder, or run `atd plugin init`.',
        EXIT.usage,
      );
    current = parent;
  }
}

export async function readProjectFile(project: Project): Promise<ProjectFile> {
  const text = await readFile(path.join(project.state, 'project.json'), 'utf8').catch(() => null);
  if (text === null) return { version: 1 };
  try {
    const value: unknown = JSON.parse(text);
    if (Value.Check(ProjectFileSchema, value)) return value;
  } catch {
    // An unreadable file is rewritten by the next push.
  }
  return { version: 1 };
}

export async function writeProjectFile(project: Project, file: ProjectFile): Promise<void> {
  await writeTextAtomic(
    path.join(project.state, 'project.json'),
    `${JSON.stringify(file, null, 2)}\n`,
    0o644,
  );
}

/** The plugin id `plugin/plugin.json` names; throws when it names none. */
export async function pluginIdOf(project: Project): Promise<string> {
  const manifest = path.join(project.source, 'plugin.json');
  let name: unknown;
  try {
    name = (JSON.parse(await readFile(manifest, 'utf8')) as { name?: unknown }).name;
  } catch {
    name = undefined;
  }
  if (typeof name === 'string' && isPluginName(name)) return name;
  throw new CliError(`${manifest} names no valid plugin ("name").`, EXIT.failed);
}

/**
 * A command's target: a plugin id, or a project folder whose plugin it means. A folder wins when
 * one exists by that name; without an argument the project around the working directory counts.
 */
export async function resolvePluginId(target?: string): Promise<string> {
  if (target !== undefined && !(await lstat(target).catch(() => null))) {
    if (isPluginName(target)) return target;
    throw new CliError(`"${target}" is neither a plugin id nor a project folder.`, EXIT.usage);
  }
  return pluginIdOf(await findProject(target));
}
