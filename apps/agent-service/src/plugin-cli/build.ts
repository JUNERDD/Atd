import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SANDBOX_EXEC, selfCheckSandbox } from '@atd/app-kit/node';
import { PluginDevReportSchema, type PluginDevReport } from '@atd/agent-contracts';
import { buildProject, checkProject } from '../plugins/authoring/project-build.js';
import { cliDataDir } from './context.js';
import { CliError, EXIT, reportLines, type ExitCode, type Output } from './output.js';
import { findProject, type Project } from './project.js';
import { connect, ServiceDown, serviceFailure } from './service.js';
import { snapshotNote } from './types.js';

/**
 * `atd plugin check [dir]` and `build [dir]`. With Atd running, its service runs the pipeline,
 * in its own sandbox, with the toolchain the in-app agent uses; without it, the CLI runs the same
 * code here. The local process checks that it can start its platform's build sandbox.
 */

export type ProjectCommand = 'check' | 'build';

const NESTED =
  'This shell runs inside a sandbox that cannot start the sandbox a local build needs. Open Atd and retry: with Atd running, its service runs the build.';

/** Whether this process may start a Seatbelt sandbox (it may not inside another one). */
function canSandbox(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(SANDBOX_EXEC, ['-p', '(version 1)(allow default)', '/usr/bin/true'], (error) =>
      resolve(error === null),
    );
  });
}

/** Runs `command` in the service; null when no service answers. */
async function inService(
  command: ProjectCommand,
  project: Project,
  notes: readonly string[],
): Promise<PluginDevReport | null> {
  const client = await connect(cliDataDir());
  if (!client) return null;
  try {
    const report = await client.call(
      PluginDevReportSchema,
      'POST',
      `/v1/admin/plugin-dev/${command}`,
      { project: project.root },
    );
    return { ...report, notes: [...notes, ...report.notes].slice(0, 200) };
  } catch (error) {
    if (error instanceof ServiceDown) return null;
    return serviceFailure(error);
  }
}

async function locally(
  command: ProjectCommand,
  project: Project,
  notes: readonly string[],
): Promise<PluginDevReport> {
  const workRoot = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-plugin-'));
  try {
    if (process.platform === 'win32') {
      const check = await selfCheckSandbox({ workDir: workRoot });
      if (!check.ok)
        throw new CliError(
          `The Windows build sandbox is unavailable. ${check.reason}`,
          EXIT.unavailable,
        );
    } else if (!(await canSandbox())) throw new CliError(NESTED, EXIT.unavailable);
    const run = command === 'check' ? checkProject : buildProject;
    return await run(project.root, { ran: 'local', workRoot, notes });
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }
}

/** The report of `command` on the project at `dir`, from the service or run here. */
export async function projectReport(
  command: ProjectCommand,
  dir: string | undefined,
): Promise<{ project: Project; report: PluginDevReport }> {
  const project = await findProject(dir);
  const note = await snapshotNote(project);
  const notes = note ? [note] : [];
  const report =
    (await inService(command, project, notes)) ?? (await locally(command, project, notes));
  return { project, report };
}

export async function runProjectCommand(
  command: ProjectCommand,
  dir: string | undefined,
  out: Output,
): Promise<ExitCode> {
  const { report } = await projectReport(command, dir);
  out.print(report, () => reportLines(command, report));
  return report.ok ? EXIT.ok : EXIT.failed;
}
