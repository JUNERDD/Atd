import { setTimeout as sleep } from 'node:timers/promises';
import { Type } from 'typebox';
import {
  PluginDevLogsSchema,
  PluginRuntimeStatusSchema,
  type PluginDevLogLine,
  type PluginDevStatus,
  type PluginRuntimeStatus,
} from '@atd/agent-contracts';
import { cliDataDir } from './context.js';
import { EXIT, type ExitCode, type Output } from './output.js';
import { resolvePluginId } from './project.js';
import { pluginStatus } from './push.js';
import { requireService, ServiceError, serviceFailure, type ServiceClient } from './service.js';

/**
 * `atd plugin status|logs|reload [id|dir]` and `slots|capabilities`: what the running Atd says
 * about a plugin installed from a local folder, and the slots and capabilities it offers.
 */

const FOLLOW_MS = 1000;

const route = (pluginId: string, rest: string) =>
  `/v1/admin/plugin-dev/${encodeURIComponent(pluginId)}/${rest}`;

export function logLine(line: PluginDevLogLine): string {
  return `${line.at} ${line.level} ${line.revision.slice(0, 12)}: ${line.message}`;
}

function runtimeLine(runtime: PluginRuntimeStatus): string {
  const failure = runtime.failure
    ? `; last failure ${runtime.failure.code}: ${runtime.failure.message}`
    : '';
  return `Runtime: ${runtime.state} (${runtime.tier}, trust ${runtime.trust}${runtime.resident ? ', resident' : ''})${failure}`;
}

function statusLines(status: PluginDevStatus): string[] {
  if (!status.installed)
    return [
      `${status.pluginId} is not installed in this Atd; \`atd plugin push\` hands it to the user.`,
    ];
  const { development } = status;
  const failure = development.failure;
  return [
    `${status.pluginId} ${status.revision.slice(0, 12)}: ${status.enabled ? 'on' : 'off'}, ${status.review === 'reviewed' ? 'reviewed' : 'needs review'}`,
    `Source: ${development.sourcePath} (${development.follow ? 'Atd follows it' : 'not followed'}; ${development.state})`,
    ...(failure
      ? [
          `Last reinstall failed at ${failure.at}; ${failure.keptRevision.slice(0, 12)} kept: ${failure.message}`,
        ]
      : []),
    ...(status.runtime ? [runtimeLine(status.runtime)] : ['Runtime: none']),
    ...(status.runtimeLog.length ? ['Runtime log (newest last):', ...status.runtimeLog] : []),
    ...(status.diagnostics.length ? ['Diagnostics:', ...status.diagnostics] : []),
  ];
}

export async function runStatus(target: string | undefined, out: Output): Promise<ExitCode> {
  const pluginId = await resolvePluginId(target);
  const status = await pluginStatus(await requireService(cliDataDir()), pluginId);
  out.print(status, () => statusLines(status));
  return EXIT.ok;
}

/**
 * Calls `onLine` for every runtime log line of the plugin from `after` on, until `signal` aborts.
 * A plugin that is not installed (yet) has no lines; the service going away ends it with exit 3.
 */
export async function followLogs(
  client: ServiceClient,
  pluginId: () => string | undefined,
  onLine: (line: PluginDevLogLine) => void,
  signal: AbortSignal,
  after = 0,
): Promise<void> {
  let cursor = after;
  while (!signal.aborted) {
    const id = pluginId();
    if (id !== undefined) {
      try {
        const logs = await client.call(
          PluginDevLogsSchema,
          'GET',
          `${route(id, 'logs')}?after=${cursor}`,
        );
        for (const line of logs.lines) onLine(line);
        cursor = logs.next;
      } catch (error) {
        if (!(error instanceof ServiceError && error.status === 404)) serviceFailure(error);
      }
    }
    await sleep(FOLLOW_MS, undefined, { signal }).catch(() => undefined);
  }
}

/** Aborts on Ctrl-C, so a follower ends with exit 0. */
export function untilInterrupted(): AbortSignal {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  return controller.signal;
}

export async function runLogs(
  target: string | undefined,
  follow: boolean,
  out: Output,
): Promise<ExitCode> {
  const pluginId = await resolvePluginId(target);
  const client = await requireService(cliDataDir());
  if (follow) {
    const print = (line: PluginDevLogLine) => out.print(line, () => [logLine(line)]);
    await followLogs(client, () => pluginId, print, untilInterrupted());
    return EXIT.ok;
  }
  let logs;
  try {
    logs = await client.call(PluginDevLogsSchema, 'GET', route(pluginId, 'logs'));
  } catch (error) {
    return serviceFailure(error);
  }
  out.print(logs, () =>
    logs.lines.length ? logs.lines.map(logLine) : ['No runtime log lines kept.'],
  );
  return EXIT.ok;
}

export async function runReload(target: string | undefined, out: Output): Promise<ExitCode> {
  const pluginId = await resolvePluginId(target);
  const client = await requireService(cliDataDir());
  let runtime: PluginRuntimeStatus;
  try {
    runtime = await client.call(PluginRuntimeStatusSchema, 'POST', route(pluginId, 'reload'));
  } catch (error) {
    return serviceFailure(error);
  }
  out.print(runtime, () => [`Restarted the runtime of ${pluginId}.`, runtimeLine(runtime)]);
  return EXIT.ok;
}

/** `slots` and `capabilities`: the `plugin` tool's answers, printed as JSON either way. */
export async function runQuery(
  kind: 'slots' | 'capabilities',
  filter: string | undefined,
  out: Output,
): Promise<ExitCode> {
  const client = await requireService(cliDataDir());
  const param = kind === 'slots' ? 'slot' : 'module';
  const query = filter === undefined ? '' : `?${param}=${encodeURIComponent(filter)}`;
  let answer: unknown;
  try {
    answer = await client.call(Type.Unknown(), 'GET', `/v1/admin/plugin-dev/${kind}${query}`);
  } catch (error) {
    return serviceFailure(error);
  }
  out.print(answer, () => [JSON.stringify(answer, null, 2)]);
  return EXIT.ok;
}
