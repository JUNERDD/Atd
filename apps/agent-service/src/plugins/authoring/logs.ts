import type { FastifyInstance } from 'fastify';
import { errorMessage, type RuntimeRegistry } from '@atd/agent-contracts';
import type { InstalledPlugin } from '@atd/plugin-kit';
import { isAppPlugin } from '../../apps/app-plugin.js';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import { onPluginLifecycle } from '../lifecycle-events.js';
import type {
  PluginRuntimes,
  RuntimeExit,
  RuntimeFailure,
  RuntimeLogLevel,
  RuntimeReporter,
} from '../runtime/index.js';
import { forgetBuildRecord } from './results.js';

/**
 * The runtime log of each plugin an agent built (C40 §8): what its runtime processes report
 * (output, readiness, exits), kept in memory per plugin for `plugin diagnostics`. User apps keep
 * their own reporter (apps/plugin/runtime-backends.ts); other sources keep the service log alone.
 */

/** Lines kept per plugin; older ones drop off. */
const RING_LINES = 200;
const LINE_CHARS = 2000;

export interface RuntimeLogLine {
  at: string;
  revision: string;
  level: RuntimeLogLevel;
  message: string;
}

function readyLine(registry: RuntimeRegistry): string {
  const parts = (['commands', 'tools', 'hooks', 'views', 'triggers', 'api'] as const).flatMap(
    (key) => (registry[key].length ? [`${key} ${registry[key].join(', ')}`] : []),
  );
  return `Runtime ready${parts.length ? `: ${parts.join('; ')}` : ' with nothing registered'}.`;
}

function endedLine(failure: RuntimeFailure | null, exit: RuntimeExit): string {
  const how = exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`;
  if (!failure && exit.expected) return `Runtime stopped (${how}).`;
  const reason = failure ? ` ${failure.code}: ${failure.message}` : '';
  const stderr = exit.stderr.trim();
  return `Runtime ended (${how}).${reason}${stderr ? `\n${stderr.slice(-1500)}` : ''}`;
}

/**
 * One plugin's ring. It hears the plugin's processes in place of the service log, so it forwards
 * their output there exactly as the runtime reporters do for a plugin without a reporter.
 */
class RuntimeLogRing implements RuntimeReporter {
  readonly lines: RuntimeLogLine[] = [];

  constructor(
    private readonly pluginId: string,
    private readonly serviceLog: Logger,
  ) {}

  private push(revision: string, level: RuntimeLogLevel, message: string): void {
    this.lines.push({
      at: new Date().toISOString(),
      revision,
      level,
      message: message.slice(0, LINE_CHARS),
    });
    if (this.lines.length > RING_LINES) this.lines.splice(0, this.lines.length - RING_LINES);
  }

  ready(revision: string, registry: RuntimeRegistry): void {
    this.push(revision, 'info', readyLine(registry));
  }

  log(revision: string, level: RuntimeLogLevel, message: string): void {
    const fields = { pluginId: this.pluginId, revision, message };
    if (level === 'info') this.serviceLog.debug('Plugin runtime output.', fields);
    else this.serviceLog.warn('Plugin runtime reported a problem.', fields);
    this.push(revision, level, message);
  }

  /** Only user apps render widgets, and they keep their own reporter. */
  widgetReload(): void {}

  ended(revision: string, failure: RuntimeFailure | null, exit: RuntimeExit): void {
    this.push(revision, failure || !exit.expected ? 'error' : 'info', endedLine(failure, exit));
  }
}

/** The rings of one profile's agent-built plugins, while its service runs. */
class AuthoringLogs {
  private readonly rings = new Map<string, { ring: RuntimeLogRing; detach: () => void }>();

  constructor(
    private readonly runtimes: PluginRuntimes,
    private readonly log: Logger,
  ) {}

  /**
   * Starts a ring for an agent-built plugin that is not a user app; others are left alone.
   * Answers whether this call started it.
   */
  follow(plugin: Pick<InstalledPlugin, 'id' | 'source'>): boolean {
    if (plugin.source.kind !== 'agent' || isAppPlugin(plugin) || this.rings.has(plugin.id))
      return false;
    const ring = new RuntimeLogRing(plugin.id, this.log);
    this.rings.set(plugin.id, { ring, detach: this.runtimes.report(plugin.id, ring) });
    return true;
  }

  forget(pluginId: string): void {
    this.rings.get(pluginId)?.detach();
    this.rings.delete(pluginId);
  }

  lines(pluginId: string): readonly RuntimeLogLine[] {
    return this.rings.get(pluginId)?.ring.lines ?? [];
  }

  close(): void {
    for (const { detach } of this.rings.values()) detach();
    this.rings.clear();
  }
}

const profiles = new Map<string, AuthoringLogs>();

/**
 * Keeps the runtime logs of the profile's agent-built plugins from the service's start to its
 * close: every installed one now, each one a task publishes later, none once removed (its last
 * build record goes with it).
 */
export function serveAuthoringLogs(
  app: FastifyInstance,
  deps: { dataDir: string; runtimes: PluginRuntimes; log: Logger },
): void {
  const logs = new AuthoringLogs(deps.runtimes, deps.log);
  profiles.set(deps.dataDir, logs);
  const host = () => PluginHost.for(deps.dataDir, deps.log);
  void host()
    .then((plugins) => plugins.installer.list())
    .then(
      (installed) => installed.forEach((plugin) => logs.follow(plugin)),
      (error: unknown) =>
        deps.log.warn('Runtime logs of agent-built plugins are not kept.', {
          error: errorMessage(error),
        }),
    );
  const stopLifecycle = onPluginLifecycle(deps.dataDir, async (event) => {
    if (event.type === 'removed') {
      logs.forget(event.pluginId);
      await forgetBuildRecord(deps.dataDir, event.pluginId);
    } else if (event.type === 'installed') {
      const plugin = await (await host()).installer.get(event.pluginId);
      if (plugin) logs.follow(plugin);
    }
  });
  app.addHook('onClose', async () => {
    stopLifecycle();
    logs.close();
    if (profiles.get(deps.dataDir) === logs) profiles.delete(deps.dataDir);
  });
}

/**
 * Starts keeping the runtime log of a plugin a task is about to publish, so the runtime that the
 * publish may start at once is heard from its first line; a no-op while the service is not
 * serving. Answers what drops that ring again when the publish fails, which leaves a ring this
 * call did not start in place.
 */
export function followAgentPlugin(dataDir: string, pluginId: string, taskId: string): () => void {
  const logs = profiles.get(dataDir);
  const started = logs?.follow({ id: pluginId, source: { kind: 'agent', taskId } }) ?? false;
  return () => {
    if (started) logs?.forget(pluginId);
  };
}

/** The kept runtime log of an agent-built plugin, oldest first; empty while none is kept. */
export function runtimeLogLines(dataDir: string, pluginId: string): readonly RuntimeLogLine[] {
  return profiles.get(dataDir)?.lines(pluginId) ?? [];
}
