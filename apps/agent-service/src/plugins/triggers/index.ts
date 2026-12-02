import type { FastifyInstance } from 'fastify';
import {
  CAPABILITY_MODULES,
  capabilityModuleOf,
  errorMessage,
  isCapabilityModuleId,
} from '@atd/agent-contracts';
import type { PluginDiagnostic, TriggerComponent } from '@atd/plugin-kit';
import { TICK_MS } from '../../automations/due.js';
import type { CapabilityBroker } from '../../capabilities/broker.js';
import type { Logger } from '../../logging.js';
import type { ResourceStore } from '../../resources.js';
import { PluginHost, type PluginView } from '../host.js';
import { componentsOfKind } from '../kind-components.js';
import { onPluginLifecycle } from '../lifecycle-events.js';
import type { Dispatch, PluginDispatcher } from './dispatcher.js';
import { EventTriggers, type EventTriggerSpec } from './events.js';
import { fileTriggerDiagnostics } from './file-handlers.js';
import { registerTriggerRoutes } from './routes.js';
import { dueOccurrence, pluginSchedule, startCursor, type ScheduleCursor } from './schedule.js';

export interface PluginTriggersDeps {
  dataDir: string;
  dispatcher: PluginDispatcher;
  broker: CapabilityBroker;
  resources: ResourceStore;
  log: Logger;
}

interface ScheduleEntry {
  dispatch: Omit<Dispatch, 'input' | 'signal'>;
  cursor: ScheduleCursor;
  controller: AbortController;
  running: boolean;
}

/** Why a schedule or event trigger can never run, or null. */
function neverRuns(on: TriggerComponent['on']): string | null {
  if (on.kind === 'schedule')
    return pluginSchedule(on.schedule, Date.now()) ? null : 'its schedule cannot be read';
  if (on.kind !== 'event') return null;
  const module = capabilityModuleOf(on.event);
  const events: Readonly<Record<string, unknown>> = isCapabilityModuleId(module)
    ? CAPABILITY_MODULES[module].events
    : {};
  return Object.hasOwn(events, on.event) ? null : `Atd offers no event ${on.event}`;
}

/**
 * The trigger diagnostics the plugin page shows beside the catalog's: a `fileOpen` trigger's types
 * Atd cannot map, a schedule that cannot be read, and an event Atd does not offer.
 */
export function triggerDiagnostics(view: PluginView, pluginId: string): PluginDiagnostic[] {
  const never = componentsOfKind(view, 'trigger').flatMap(({ item, component }) => {
    const reason = item.pluginId === pluginId ? neverRuns(component.on) : null;
    return reason
      ? [
          {
            level: 'warning' as const,
            code: 'invalid-component' as const,
            message: `Trigger "${component.name}" never runs: ${reason}.`,
            component: { kind: 'trigger' as const, name: component.name },
          },
        ]
      : [];
  });
  return [...fileTriggerDiagnostics(view, pluginId), ...never];
}

/**
 * Plugin triggers (plan T3.8, design §8) besides hotkeys, which are listed as plugin commands
 * (C28), and file opens, which the composer hands over (routes.ts). Schedule triggers keep
 * in-memory cursors on the automation engine's clock and tick: an occurrence runs when due and is
 * skipped when missed, and one still running makes the next occurrence a refused, audited
 * dispatch. Event triggers subscribe to module events (events.ts). Both follow the effective
 * triggers (plugin on, reviewed, item on) whenever the lifecycle or a plugin write changes them.
 */
class PluginTriggers {
  private readonly schedules = new Map<string, ScheduleEntry>();
  private readonly events: EventTriggers;
  private reading: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(private readonly deps: PluginTriggersDeps) {
    this.events = new EventTriggers(deps);
  }

  /** Reads the effective triggers again; concurrent calls collapse into one more read. */
  refresh(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = this.read().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async read(): Promise<void> {
    try {
      do {
        this.again = false;
        const view = await (await PluginHost.for(this.deps.dataDir, this.deps.log)).view();
        if (this.stopped) return;
        this.syncSchedules(view, Date.now());
        this.events.sync(eventSpecs(view), Date.now());
      } while (this.again);
    } catch (error) {
      this.deps.log.warn('Plugin triggers could not be read; they follow the next change.', {
        error: errorMessage(error),
      });
    }
  }

  tick(now: number): void {
    for (const entry of this.schedules.values()) {
      const due = dueOccurrence(entry.cursor, now);
      if (due === null) continue;
      if (entry.running) {
        this.deps.dispatcher.refused(entry.dispatch, 'The previous run is still running.');
        continue;
      }
      entry.running = true;
      void this.deps.dispatcher
        .run({
          ...entry.dispatch,
          input: { on: 'schedule', scheduledFor: new Date(due).toISOString() },
          signal: entry.controller.signal,
        })
        .catch((error: unknown) => {
          if (!entry.controller.signal.aborted)
            this.deps.log.warn('A plugin schedule trigger failed.', {
              pluginId: entry.dispatch.pluginId,
              item: entry.dispatch.item,
              error: errorMessage(error),
            });
        })
        .finally(() => {
          entry.running = false;
        });
    }
    this.events.retry(now);
  }

  /** Stops every trigger once a read in progress ended, so nothing reads the profile after. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.reading;
    for (const entry of this.schedules.values()) entry.controller.abort();
    this.schedules.clear();
    this.events.stop();
  }

  private syncSchedules(view: PluginView, now: number): void {
    const seen = new Set<string>();
    for (const { item, component } of componentsOfKind(view, 'trigger')) {
      if (!item.enabled || component.on.kind !== 'schedule') continue;
      // A changed schedule starts a new cursor; a changed function keeps the cursor.
      const key = `${item.pluginId}\0${component.name}\0${JSON.stringify(component.on.schedule)}`;
      const dispatch = {
        pluginId: item.pluginId,
        item: `trigger:${component.name}`,
        source: 'schedule' as const,
        target: { kind: 'trigger' as const, name: component.fn },
      };
      const entry = this.schedules.get(key);
      if (entry) {
        entry.dispatch = dispatch;
        seen.add(key);
        continue;
      }
      const trigger = pluginSchedule(component.on.schedule, now);
      if (!trigger) continue;
      seen.add(key);
      const cursor = startCursor(trigger, now);
      this.schedules.set(key, {
        dispatch,
        cursor,
        controller: new AbortController(),
        running: false,
      });
    }
    for (const [key, entry] of this.schedules)
      if (!seen.has(key)) {
        entry.controller.abort();
        this.schedules.delete(key);
      }
  }
}

function eventSpecs(view: PluginView): EventTriggerSpec[] {
  return componentsOfKind(view, 'trigger').flatMap(({ item, component }) =>
    item.enabled && component.on.kind === 'event' && !neverRuns(component.on)
      ? [
          {
            pluginId: item.pluginId,
            name: component.name,
            fn: component.fn,
            event: component.on.event,
          },
        ]
      : [],
  );
}

/**
 * Serves the profile's plugin triggers: the file trigger routes now, and the schedule and event
 * triggers once the service listens. They follow every lifecycle event and every successful
 * plugin write (an item switch announces no lifecycle event), and stop when the server closes.
 */
export function servePluginTriggers(app: FastifyInstance, deps: PluginTriggersDeps): void {
  registerTriggerRoutes(app, deps);
  const triggers = new PluginTriggers(deps);
  // Not awaited: the host awaits its listeners, and a refresh reads the host's catalog.
  const stopLifecycle = onPluginLifecycle(deps.dataDir, () => {
    void triggers.refresh();
  });
  let timer: NodeJS.Timeout | undefined;
  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url ?? '';
    if (request.method === 'GET' || reply.statusCode >= 400) return;
    if (route === '/v1/plugins' || route.startsWith('/v1/plugins/')) void triggers.refresh();
  });
  app.addHook('onListen', async () => {
    void triggers.refresh();
    timer = setInterval(() => triggers.tick(Date.now()), TICK_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    stopLifecycle();
    clearInterval(timer);
    await triggers.stop();
  });
}
