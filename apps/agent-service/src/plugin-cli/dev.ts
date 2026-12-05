import { watch } from 'node:fs';
import path from 'node:path';
import { errorMessage, PluginDevLogsSchema, type PluginDevLogLine } from '@atd/agent-contracts';
import { cliDataDir } from './context.js';
import { followLogs, logLine } from './inspect.js';
import { CliError, EXIT, type ExitCode, type Output } from './output.js';
import { findProject, readProjectFile } from './project.js';
import { printPush, pushProjectOnce } from './push.js';
import { requireService, type ServiceClient } from './service.js';

/**
 * `atd plugin dev [dir]`: pushes the project now and again a quiet moment after each change under
 * `plugin/`, printing the plugin's runtime log meanwhile, until Ctrl-C (exit 0). Pushes run one at
 * a time; changes during one push once more after it. A failed build or a refused push is printed
 * and the next change tries again; the service going away ends it with exit 3. With `--json`, each
 * push answer prints as `{"push": …}` and each log line as `{"log": …}`.
 */

const QUIET_MS = 300;

/** Changes that never push: version control and Finder bookkeeping. */
function ignored(file: string): boolean {
  const parts = file.split(path.sep);
  return parts.includes('.git') || parts.at(-1) === '.DS_Store';
}

/** The log cursor now, so `dev` prints only what the runtime logs from here on. */
async function currentCursor(client: ServiceClient, pluginId: string | undefined): Promise<number> {
  if (pluginId === undefined) return 0;
  const route = `/v1/admin/plugin-dev/${encodeURIComponent(pluginId)}/logs`;
  return (await client.call(PluginDevLogsSchema, 'GET', route).catch(() => null))?.next ?? 0;
}

export async function runDev(dir: string | undefined, out: Output): Promise<ExitCode> {
  const project = await findProject(dir);
  const dataDir = cliDataDir();
  const client = await requireService(dataDir);
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  let pluginId = (await readProjectFile(project)).pluginId;
  let fatal: Error | undefined;
  const fail = (error: unknown) => {
    if (error instanceof CliError && error.exitCode !== EXIT.unavailable) {
      out.error(error.message);
      return;
    }
    fatal ??= error instanceof Error ? error : new Error(errorMessage(error));
    controller.abort();
  };

  let running = false;
  let again = false;
  const push = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        out.info('Building in Atd…');
        const answer = await pushProjectOnce(project, client, dataDir);
        if ('state' in answer) pluginId = answer.pluginId;
        if (out.json) out.print({ push: 'report' in answer ? answer.report : answer }, () => []);
        else printPush(answer, project, out);
      } while (again && !controller.signal.aborted);
    } finally {
      running = false;
    }
  };

  const after = await currentCursor(client, pluginId);
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(project.source, { recursive: true }, (_event, file) => {
    if (file && ignored(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => void push().catch(fail), QUIET_MS);
  });
  watcher.on('error', fail);
  const printLine = (line: PluginDevLogLine) => out.print({ log: line }, () => [logLine(line)]);
  const logs = followLogs(client, () => pluginId, printLine, controller.signal, after).catch(fail);
  await push().catch(fail);
  out.info('Watching plugin/ for changes; Ctrl-C stops.');

  await new Promise<void>((resolve) => {
    if (controller.signal.aborted) resolve();
    else controller.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  watcher.close();
  clearTimeout(timer);
  await logs;
  if (fatal !== undefined) throw fatal;
  return EXIT.ok;
}
