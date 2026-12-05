import type { RuntimeRegistry } from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import type { RuntimeFailure } from './errors.js';
import type { RuntimeExit } from './process.js';

/** The plugin and revision a report is about. */
interface Reported {
  readonly pluginId: string;
  readonly revision: string;
}

export type RuntimeLogLevel = 'info' | 'warn' | 'error';

/**
 * Hears one plugin's runtime processes in place of the service log. A user app that became a
 * plugin reports to the app's diagnostics and widgets, as its legacy backend did
 * (apps/plugin/runtime-backends.ts); other plugins have none.
 */
export interface RuntimeReporter {
  /** A process of `revision` registered `registry`; runs before its first lease is handed out. */
  ready(revision: string, registry: RuntimeRegistry): void;
  /** `log` messages, stdout (`info`), stderr lines and dropped messages (`error`). */
  log(revision: string, level: RuntimeLogLevel, message: string): void;
  /** The runtime asked for one widget (or all) to render again. */
  widgetReload(revision: string, widgetId: string | undefined): void;
  /** The process of `revision` is gone: `failure` when it went against its will, `exit` how. */
  ended(revision: string, failure: RuntimeFailure | null, exit: RuntimeExit): void;
}

/**
 * The reporters of one profile's plugins, and the service log for plugins without one: output at
 * debug level, problems as warnings. Widget reloads of a plugin without a reporter have no
 * consumer (plugin widgets render on request).
 */
export class RuntimeReporters {
  private readonly reporters = new Map<string, RuntimeReporter>();

  constructor(private readonly log: Logger) {}

  /** Makes `reporter` hear the plugin's processes; answers the detach. */
  attach(pluginId: string, reporter: RuntimeReporter): () => void {
    this.reporters.set(pluginId, reporter);
    return () => {
      if (this.reporters.get(pluginId) === reporter) this.reporters.delete(pluginId);
    };
  }

  ready(instance: Reported, registry: RuntimeRegistry): void {
    this.reporters.get(instance.pluginId)?.ready(instance.revision, registry);
  }

  output(instance: Reported, level: RuntimeLogLevel, message: string): void {
    const reporter = this.reporters.get(instance.pluginId);
    if (reporter) return reporter.log(instance.revision, level, message);
    const fields = { pluginId: instance.pluginId, revision: instance.revision, message };
    if (level === 'info') this.log.debug('Plugin runtime output.', fields);
    else this.log.warn('Plugin runtime reported a problem.', fields);
  }

  widgetReload(instance: Reported, widgetId: string | undefined): void {
    this.reporters.get(instance.pluginId)?.widgetReload(instance.revision, widgetId);
  }

  ended(instance: Reported, failure: RuntimeFailure | null, exit: RuntimeExit): void {
    this.reporters.get(instance.pluginId)?.ended(instance.revision, failure, exit);
  }
}
