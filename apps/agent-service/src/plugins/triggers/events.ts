import { errorMessage } from '@atd/agent-contracts';
import type { CapabilityBroker } from '../../capabilities/broker.js';
import type { Logger } from '../../logging.js';
import type { PluginDispatcher } from './dispatcher.js';

/** An effective `event` trigger: the module event its plugin subscribes to and its function. */
export interface EventTriggerSpec {
  pluginId: string;
  name: string;
  fn: string;
  event: string;
}

/** The first wait before a subscription that ended is tried again; it doubles up to the cap. */
const RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;

interface Subscription {
  spec: EventTriggerSpec;
  controller: AbortController;
  /** When a subscription that ended may be tried again; null while it is live. */
  retryAt: number | null;
  failures: number;
  busy: boolean;
  /** The latest event that arrived while the function still ran on an earlier one. */
  pending: { data: unknown } | null;
}

const keyOf = (spec: EventTriggerSpec) => `${spec.pluginId}\0${spec.name}\0${spec.event}`;

/**
 * The module event subscriptions of plugins' `event` triggers (design §8). Each effective trigger
 * subscribes through the broker as its plugin's runtime (`plugin-runtime`), so the plugin's
 * permissions and consents decide what it may hear, and every delivery runs the trigger function
 * with `{on: 'event', event, data}` through the dispatcher. The function runs on one event at a
 * time; events that arrive meanwhile collapse into the latest, which runs next. A subscription
 * that ends (its host left, the plugin's consent is missing) is tried again later with backoff;
 * one whose trigger is no longer effective is cancelled, which also cancels its running function.
 */
export class EventTriggers {
  private readonly subscriptions = new Map<string, Subscription>();
  private wanted: readonly EventTriggerSpec[] = [];

  constructor(
    private readonly deps: { broker: CapabilityBroker; dispatcher: PluginDispatcher; log: Logger },
  ) {}

  /** Follows the effective triggers `wanted`; also retries ended subscriptions that are due. */
  sync(wanted: readonly EventTriggerSpec[], now: number): void {
    this.wanted = wanted;
    const keys = new Set(wanted.map(keyOf));
    for (const [key, subscription] of this.subscriptions)
      if (!keys.has(key)) {
        subscription.controller.abort();
        this.subscriptions.delete(key);
      }
    for (const spec of wanted) {
      const current = this.subscriptions.get(keyOf(spec));
      if (current && (current.retryAt === null || current.retryAt > now)) {
        current.spec = spec;
        continue;
      }
      this.start(spec, current?.failures ?? 0);
    }
  }

  /** Retries the ended subscriptions that are due (the trigger tick). */
  retry(now: number): void {
    this.sync(this.wanted, now);
  }

  stop(): void {
    for (const subscription of this.subscriptions.values()) subscription.controller.abort();
    this.subscriptions.clear();
    this.wanted = [];
  }

  private start(spec: EventTriggerSpec, failures: number): void {
    const subscription: Subscription = {
      spec,
      controller: new AbortController(),
      retryAt: null,
      failures,
      busy: false,
      pending: null,
    };
    const key = keyOf(spec);
    this.subscriptions.set(key, subscription);
    const { signal } = subscription.controller;
    void this.deps.broker
      .subscribe(
        { kind: 'plugin-runtime', pluginId: spec.pluginId },
        spec.event,
        (data) => this.deliver(subscription, data),
        { signal },
      )
      .then(
        () => {
          subscription.failures = 0;
        },
        (error: unknown) => {
          if (signal.aborted) return;
          subscription.failures += 1;
          this.deps.log.warn('A plugin event trigger stopped listening; it tries again later.', {
            pluginId: spec.pluginId,
            trigger: spec.name,
            event: spec.event,
            error: errorMessage(error),
          });
        },
      )
      .finally(() => {
        if (signal.aborted || this.subscriptions.get(key) !== subscription) return;
        const wait = Math.min(RETRY_MS * 2 ** Math.max(0, subscription.failures - 1), MAX_RETRY_MS);
        subscription.retryAt = Date.now() + wait;
      });
  }

  private deliver(subscription: Subscription, data: unknown): void {
    if (subscription.busy) {
      subscription.pending = { data };
      return;
    }
    subscription.busy = true;
    const { spec, controller } = subscription;
    void this.deps.dispatcher
      .run({
        pluginId: spec.pluginId,
        item: `trigger:${spec.name}`,
        source: 'event',
        target: { kind: 'trigger', name: spec.fn },
        input: { on: 'event', event: spec.event, data },
        signal: controller.signal,
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        this.deps.log.warn('A plugin event trigger failed.', {
          pluginId: spec.pluginId,
          trigger: spec.name,
          error: errorMessage(error),
        });
      })
      .finally(() => {
        subscription.busy = false;
        const next = subscription.pending;
        subscription.pending = null;
        if (next && !controller.signal.aborted) this.deliver(subscription, next.data);
      });
  }
}
