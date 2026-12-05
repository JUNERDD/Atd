import {
  PluginDevPushAnswerSchema,
  PluginDevStatusSchema,
  type PluginDevPushRefusal,
  type PluginDevPushResult,
  type PluginDevReport,
  type PluginDevStatus,
} from '@atd/agent-contracts';
import { setTimeout as sleep } from 'node:timers/promises';
import { cliDataDir } from './context.js';
import { CliError, EXIT, reportLines, type ExitCode, type Output } from './output.js';
import { findProject, readProjectFile, writeProjectFile, type Project } from './project.js';
import { requireService, serviceFailure, type ServiceClient } from './service.js';

/**
 * `atd plugin push [dir] [--wait <seconds>]`: the running Atd builds the project and hands the
 * bundle to the user: the install review for a new plugin, a reinstall for one installed from
 * `.atd/build`. The CLI never installs, enables or accepts anything; with `--wait` it polls the
 * plugin's status until the user turned it on (and accepted its review), or exits 4. A refused
 * push (the name is another source's, or the plugin was installed from another folder) exits 1.
 */

const POLL_MS = 1000;

const short = (revision: string) => revision.slice(0, 12);

/** The plugin's status, `not-installed` included. */
export async function pluginStatus(
  client: ServiceClient,
  pluginId: string,
): Promise<PluginDevStatus> {
  try {
    return await client.call(
      PluginDevStatusSchema,
      'GET',
      `/v1/admin/plugin-dev/${encodeURIComponent(pluginId)}/status`,
    );
  } catch (error) {
    return serviceFailure(error);
  }
}

function pushLines(result: PluginDevPushResult, project: Project): string[] {
  const id = result.pluginId;
  const settings = `Settings › Extensions › ${id}`;
  switch (result.state) {
    case 'review-requested':
      return result.shown
        ? [`Atd opened the install review of ${id}; the user installs and turns it on there.`]
        : [
            `Atd could not open the install review of ${id}.`,
            `Install it in Settings › Extensions › Add › Install plugin, with this folder as the source: ${project.state}/build`,
          ];
    case 'installed-disabled':
      return [
        `${id} ${short(result.revision)} is installed but off; the user turns it on in ${settings}.`,
      ];
    case 'updated':
      return [
        result.enabled
          ? `${id} is now ${short(result.revision)} and on.`
          : `${id} is now ${short(result.revision)} but off; the user turns it on in ${settings}.`,
      ];
    case 'needs-review':
      return [
        `${id} ${short(result.revision)} asks for more than the user reviewed; only the reviewed scope runs until they accept it in ${settings}${result.shown ? ' (Atd opened it)' : ''}.`,
      ];
    case 'reinstall-failed':
      return [
        `The reinstall failed; ${short(result.failure.keptRevision)} keeps running.`,
        result.failure.message,
      ];
  }
}

/** The exit code a push result ends with when nothing waits for the user. */
export function pushExit(result: PluginDevPushResult): ExitCode {
  if (result.state === 'updated') return EXIT.ok;
  return result.state === 'reinstall-failed' ? EXIT.failed : EXIT.waiting;
}

/**
 * A push's answer: the result, the refusal, or the build report when the build published
 * nothing.
 */
export type PushOutcome = PluginDevPushResult | PluginDevPushRefusal | { report: PluginDevReport };

type Installed = Extract<PluginDevStatus, { installed: true }>;

const settled = (status: PluginDevStatus): status is Installed =>
  status.installed && status.enabled && status.review === 'reviewed';

async function waitForUser(
  client: ServiceClient,
  pluginId: string,
  seconds: number,
  out: Output,
): Promise<ExitCode> {
  out.info(`Waiting up to ${seconds}s for the user in Atd…`);
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const status = await pluginStatus(client, pluginId);
    if (settled(status)) {
      out.print(status, () => [`${pluginId} ${short(status.revision)} is installed and on.`]);
      return EXIT.ok;
    }
    if (Date.now() >= deadline) {
      out.info(`Still waiting for the user after ${seconds}s.`);
      return EXIT.waiting;
    }
    await sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
  }
}

/** One push of `project`: the service's answer, recorded in `.atd/project.json`. */
export async function pushProjectOnce(
  project: Project,
  client: ServiceClient,
  dataDir: string,
): Promise<PushOutcome> {
  let answer;
  try {
    answer = await client.call(PluginDevPushAnswerSchema, 'POST', '/v1/admin/plugin-dev/push', {
      project: project.root,
    });
  } catch (error) {
    return serviceFailure(error);
  }
  if ('reason' in answer) return answer;
  if (!('state' in answer)) return { report: answer };
  const stored = await readProjectFile(project);
  await writeProjectFile(project, { ...stored, version: 1, pluginId: answer.pluginId, dataDir });
  return answer;
}

/** Prints one push answer; answers the exit code it ends with. */
export function printPush(answer: PushOutcome, project: Project, out: Output): ExitCode {
  if ('report' in answer) {
    out.print(answer.report, () => reportLines('build', answer.report));
    return EXIT.failed;
  }
  if ('reason' in answer) {
    out.print(answer, () => [...reportLines('build', answer.build), answer.message]);
    return EXIT.failed;
  }
  out.print(answer, () => [...reportLines('build', answer.build), ...pushLines(answer, project)]);
  return pushExit(answer);
}

export async function runPush(
  dir: string | undefined,
  wait: number | undefined,
  out: Output,
): Promise<ExitCode> {
  if (wait !== undefined && !(Number.isInteger(wait) && wait > 0))
    throw new CliError('--wait takes a whole number of seconds above 0.', EXIT.usage);
  const project = await findProject(dir);
  const dataDir = cliDataDir();
  const client = await requireService(dataDir);
  out.info('Building in Atd…');
  const answer = await pushProjectOnce(project, client, dataDir);
  const exit = printPush(answer, project, out);
  if (exit !== EXIT.waiting || wait === undefined || !('state' in answer)) return exit;
  return waitForUser(client, answer.pluginId, wait, out);
}
