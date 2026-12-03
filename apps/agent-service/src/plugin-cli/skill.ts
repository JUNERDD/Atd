import { copyFile, cp, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError, EXIT, type ExitCode, type Output } from './output.js';

/**
 * `atd plugin skill export <skills-dir>`: writes the skill that teaches an agent outside Atd to
 * build Atd plugins, `<skills-dir>/atd-plugin/`: its `SKILL.md` (`external-skills/atd-plugin/`)
 * and the references the in-app `create-plugin` skill reads, copied from this build so both agents
 * learn one contract. An existing, non-empty `atd-plugin` folder is refused, never overwritten.
 * Exporting into the shared `~/.agents/skills`, which Atd's own agent reads too, only warns: some
 * harnesses read nothing else.
 */

const SKILL = 'atd-plugin';

/** A path in the package: `src/plugin-cli/*.ts` and `dist/plugin-cli/*.js` both sit two below. */
function packagePath(...parts: string[]): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', ...parts);
}

async function isFile(file: string): Promise<boolean> {
  return (await lstat(file).catch(() => null))?.isFile() ?? false;
}

/** The folder `dir` names, with its links resolved where it exists. */
async function resolved(dir: string): Promise<string> {
  return realpath(dir).catch(() => path.resolve(dir));
}

/** Warns when `skillsDir` is the folder Atd's own agent reads skills from. */
async function sharedFolderWarnings(skillsDir: string): Promise<string[]> {
  // Imported here: the module brings the agent SDK, which no other command loads.
  const { userAgentsSkillsDir } = await import('../skills/user-agents.js');
  const shared = userAgentsSkillsDir();
  if ((await resolved(skillsDir)) !== (await resolved(shared))) return [];
  return [
    `Atd's own agent also reads ${shared}, so it will see the ${SKILL} skill too; the skill says it is for agents outside Atd.`,
  ];
}

/** Refuses a target that exists as anything but an empty folder. */
async function checkTarget(target: string): Promise<void> {
  const stats = await lstat(target).catch(() => null);
  if (!stats) return;
  if (stats.isDirectory() && (await readdir(target)).length === 0) return;
  throw new CliError(
    `${target} already exists${stats.isDirectory() ? ' and is not empty' : ''}; remove it, or export into another skills folder.`,
    EXIT.usage,
  );
}

export async function exportSkill(skillsDir: string | undefined, out: Output): Promise<ExitCode> {
  if (skillsDir === undefined)
    throw new CliError(
      'skill export needs the skills folder to write into, such as ~/.claude/skills.',
      EXIT.usage,
    );
  const skill = packagePath('external-skills', SKILL, 'SKILL.md');
  const references = packagePath('product-skills', 'create-plugin', 'references');
  if (!(await isFile(skill)) || !(await lstat(references).catch(() => null))?.isDirectory())
    throw new CliError(`This Atd build carries no ${SKILL} skill to export.`, EXIT.failed);

  const target = path.join(path.resolve(skillsDir), SKILL);
  await checkTarget(target);
  const warnings = await sharedFolderWarnings(skillsDir);
  for (const warning of warnings) out.info(`Warning: ${warning}`);
  await mkdir(target, { recursive: true });
  await copyFile(skill, path.join(target, 'SKILL.md'));
  await cp(references, path.join(target, 'references'), {
    recursive: true,
    filter: async (file) => {
      const stats = await lstat(file);
      return stats.isDirectory() || stats.isFile();
    },
  });
  const files = (await readdir(target, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(target, path.join(entry.parentPath, entry.name)))
    .sort();
  out.print({ skill: target, files, warnings }, () => [
    `Wrote the ${SKILL} skill to ${target}:`,
    ...files.map((file) => `  ${file}`),
  ]);
  return EXIT.ok;
}
