import type { RuntimeEvent, RuntimeShutdownReason } from '@atd/agent-contracts';
import type { CapabilityBroker } from '../../capabilities/broker.js';
import type { CapabilityConsents } from '../../capabilities/consents.js';
import type { Logger } from '../../logging.js';
import { RuntimeFailure } from './errors.js';
import { RuntimeHealth } from './health.js';
import {
  RuntimeInstance,
  toRuntimeFailure,
  type InstanceOwner,
  type RuntimeLease,
} from './instance.js';
import { LimitSampler, type Watched } from './limits.js';
import type { RuntimePublication } from './process.js';
import { RuntimeReporters, type RuntimeReporter } from './reporters.js';
import { RuntimeSandbox } from './sandbox.js';
import { startEvents } from './settings-events.js';
import { RuntimeSource, type RuntimeSpec } from './source.js';
import { RuntimeSpecs } from './specs.js';
import { RuntimeTrust } from './trust.js';

/** How long the current revision keeps running after its last use. */
const IDLE_GRACE_MS = 5 * 60_000;

export interface RuntimeManagerDeps {
  dataDir: string;
  broker: CapabilityBroker;
  /** The `net` grants that let a user app's backend run online (sandbox.ts). */
  consents: Pick<CapabilityConsents, 'find' | 'onChanged'>;
  log: Logger;
}

/** Receives what a plugin's runtime publishes (`events.publish`, `views.refresh`). */
export type RuntimeListener = (publication: RuntimePublication, revision: string) => void;

interface Slot {
  instances: RuntimeInstance[];
  starting: Map<string, Promise<RuntimeInstance>>;
  health: RuntimeHealth;
  listeners: Set<RuntimeListener>;
  /** Bumped by every stop, so a start that was waiting (trust, sandbox check) does not spawn. */
  generation: number;
  idle?: NodeJS.Timeout | undefined;
  restart?: NodeJS.Timeout | undefined;
}

/**
 * The plugin runtimes of one profile (L4, plan T3): one process per plugin revision in use,
 * started on demand and stopped after the idle grace, residents kept running while their grant
 * is effective (C12), and old revisions kept until their last lease ends. Liveness counts leases,
 * requests in flight both ways, the plugin's publication listeners and residency.
 */
export class RuntimeManager {
  readonly specs: RuntimeSpecs;
  readonly trust: RuntimeTrust;
  /** Older revisions held outside instances (open runs), as `pluginId@revision` keys. */
  held: () => Iterable<string> = () => [];
  private readonly slots = new Map<string, Slot>();
  private readonly sampler: LimitSampler;
  private readonly statusListeners = new Set<(pluginId: string) => void>();
  private readonly owner: InstanceOwner;
  private readonly reporters: RuntimeReporters;
  private readonly sandbox: RuntimeSandbox;
  private closed = false;

  constructor(private readonly deps: RuntimeManagerDeps) {
    this.specs = new RuntimeSpecs(new RuntimeSource(deps.dataDir, deps.log));
    this.trust = new RuntimeTrust(deps.dataDir, deps.log);
    this.sampler = new LimitSampler(() => this.watched());
    this.reporters = new RuntimeReporters(deps.log);
    this.sandbox = new RuntimeSandbox(deps, () =>
      [...this.slots.values()].flatMap((slot) => slot.instances),
    );
    this.owner = {
      broker: deps.broker,
      dataDir: deps.dataDir,
      ready: (instance, registry) => this.reporters.ready(instance, registry),
      ended: (instance, failure, exit) => {
        this.ended(instance, failure);
        this.reporters.ended(instance, failure, exit);
      },
      startEvents: (pluginId) => startEvents(deps.dataDir, pluginId, deps.log),
      publish: (instance, publication) => {
        for (const listener of this.slot(instance.pluginId).listeners)
          listener(publication, instance.revision);
      },
      widgetReload: (instance, widgetId) => this.reporters.widgetReload(instance, widgetId),
      log: (instance, level, message) => this.reporters.output(instance, level, message),
    };
  }

  /** Takes a lease on the plugin's runtime at `revision` (the current one when absent). */
  async acquire(pluginId: string, revision?: string): Promise<RuntimeLease> {
    if (this.closed) throw new RuntimeFailure('runtime_unavailable', 'The service is stopping.');
    const spec = await this.specs.resolve(pluginId, revision);
    const instance = await this.ensure(spec);
    this.cancelIdle(this.slot(pluginId));
    return instance.lease(() => this.settle(pluginId));
  }

  /**
   * Listens to what the plugin's runtimes publish; while listening, the current revision is
   * kept running once it runs (it is not started for this). Answers the unsubscribe.
   */
  subscribe(pluginId: string, listener: RuntimeListener): () => void {
    const slot = this.slot(pluginId);
    slot.listeners.add(listener);
    this.cancelIdle(slot);
    return () => {
      slot.listeners.delete(listener);
      this.settle(pluginId);
    };
  }

  /** Pushes a settings, language or surface event to every ready runtime of the plugin. */
  push(pluginId: string, event: RuntimeEvent): void {
    for (const instance of this.slots.get(pluginId)?.instances ?? [])
      if (instance.alive) instance.process.push(event);
  }

  /** Starts the plugin's current revision when it is resident and not running. */
  async ensureResident(pluginId: string): Promise<void> {
    const spec = this.specs.currentOf(pluginId);
    if (!spec?.resident || spec.blocked !== null || this.closed) return;
    await this.ensure(spec).catch((error: unknown) => {
      this.deps.log.warn('A resident plugin runtime could not start.', {
        pluginId,
        error: toRuntimeFailure(error).message,
      });
    });
  }

  /** Makes `reporter` hear the plugin's processes instead of the service log; answers the detach. */
  report(pluginId: string, reporter: RuntimeReporter): () => void {
    return this.reporters.attach(pluginId, reporter);
  }

  /** Stops every runtime of the plugin. */
  async stop(pluginId: string, reason: RuntimeShutdownReason, failure?: RuntimeFailure) {
    const slot = this.slots.get(pluginId);
    if (!slot) return;
    slot.generation += 1;
    this.cancelIdle(slot);
    clearTimeout(slot.restart);
    await Promise.all(slot.instances.map((instance) => instance.stop(reason, failure)));
  }

  /** Stops trusted processes whose trust no longer holds (`changed` or withdrawn). */
  async enforceTrust(pluginId: string): Promise<void> {
    const spec = this.specs.currentOf(pluginId);
    const tier = spec ? await this.trust.tier(spec) : null;
    for (const instance of this.slots.get(pluginId)?.instances ?? []) {
      if (instance.tier !== 'trusted' || tier === 'trusted') continue;
      const failure =
        tier === null
          ? new RuntimeFailure('trust_required', 'The plugin’s code changed since it was trusted.')
          : undefined;
      await instance.stop('trust', failure);
    }
  }

  /** Clears the failure circuit so the next use starts it again (restart, change). */
  reset(pluginId: string): void {
    this.slots.get(pluginId)?.health.reset();
    this.changed(pluginId);
  }

  /** Lets a plugin's processes stop when nothing holds them any more. */
  settle(pluginId: string): void {
    const slot = this.slots.get(pluginId);
    if (!slot) return;
    const current = this.specs.currentOf(pluginId);
    let idle = false;
    for (const instance of slot.instances) {
      const isCurrent = current?.revision === instance.revision && current.blocked === null;
      if (instance.leases > 0 || instance.busy || !instance.alive) continue;
      if (!isCurrent) void instance.stop('revision');
      else if (!current.resident && slot.listeners.size === 0) idle = true;
    }
    if (idle && !slot.idle) {
      slot.idle = setTimeout(() => {
        slot.idle = undefined;
        const instance = slot.instances.find((entry) => entry.revision === current?.revision);
        if (instance?.leases === 0 && !instance.busy && slot.listeners.size === 0)
          void instance.stop('idle');
        else this.settle(pluginId);
      }, IDLE_GRACE_MS);
      slot.idle.unref();
    }
  }

  /** The processes of a plugin, newest last. */
  instances(pluginId: string): readonly RuntimeInstance[] {
    return this.slots.get(pluginId)?.instances ?? [];
  }

  health(pluginId: string): RuntimeHealth | undefined {
    return this.slots.get(pluginId)?.health;
  }

  /** Plugins with a process or a recorded failure. */
  known(): string[] {
    return [...this.slots.keys()];
  }

  onStatus(listener: (pluginId: string) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Revisions with a process, as plugin-kit's collection keeps them (`retainedRevisions`). */
  revisionsInUse(): { id: string; revision: string }[] {
    return [...this.slots.values()].flatMap((slot) =>
      slot.instances.map((instance) => ({ id: instance.pluginId, revision: instance.revision })),
    );
  }

  /** Forgets everything of a removed plugin once its processes stopped. */
  forget(pluginId: string): void {
    this.specs.forget(pluginId);
    const slot = this.slots.get(pluginId);
    if (slot && !slot.instances.length && !slot.listeners.size) this.slots.delete(pluginId);
  }

  /** Stops every runtime (service stop); nothing starts afterwards. */
  async close(): Promise<void> {
    this.closed = true;
    this.sandbox.close();
    this.sampler.stop();
    await Promise.all([...this.slots.keys()].map((pluginId) => this.stop(pluginId, 'service')));
  }

  private ensure(spec: RuntimeSpec): Promise<RuntimeInstance> {
    const slot = this.slot(spec.pluginId);
    const running = slot.instances.find((entry) => entry.revision === spec.revision && entry.alive);
    if (running) return running.ready.then(() => running);
    const pending = slot.starting.get(spec.revision);
    if (pending) return pending;
    const start = this.start(slot, spec).finally(() => slot.starting.delete(spec.revision));
    slot.starting.set(spec.revision, start);
    return start;
  }

  private async start(slot: Slot, spec: RuntimeSpec): Promise<RuntimeInstance> {
    slot.health.check(spec.revision);
    const generation = slot.generation;
    const tier = await this.trust.tier(spec);
    if (tier === null)
      throw new RuntimeFailure(
        'trust_required',
        'The plugin’s code changed since you trusted it; trust it again or withdraw trust.',
      );
    // The trusted tier runs outside the sandbox, so a network has no meaning there.
    const network = tier === 'sandboxed' ? this.sandbox.network(spec) : 'denied';
    if (tier === 'sandboxed') await this.sandbox.ready(network);
    if (this.closed) throw new RuntimeFailure('runtime_unavailable', 'The service is stopping.');
    if (slot.generation !== generation)
      throw new RuntimeFailure('runtime_unavailable', 'The plugin runtime was stopped meanwhile.');
    let instance: RuntimeInstance;
    try {
      instance = new RuntimeInstance(spec, tier, network, this.owner);
    } catch (error) {
      const failure = toRuntimeFailure(error);
      slot.health.record(failure, spec.revision);
      this.changed(spec.pluginId);
      throw failure;
    }
    slot.instances.push(instance);
    this.sampler.update();
    this.changed(spec.pluginId);
    await instance.ready;
    this.sampler.update();
    this.changed(spec.pluginId);
    return instance;
  }

  private ended(instance: RuntimeInstance, failure: RuntimeFailure | null): void {
    const { pluginId } = instance;
    const slot = this.slot(pluginId);
    slot.instances = slot.instances.filter((entry) => entry !== instance);
    this.sampler.update();
    this.pruneSpecs();
    if (failure) {
      const open = slot.health.record(failure, instance.revision);
      this.deps.log.warn('A plugin runtime stopped against its will.', {
        pluginId,
        revision: instance.revision,
        code: failure.code,
        error: failure.message,
        circuitOpen: open,
      });
      const current = this.specs.currentOf(pluginId);
      if (!open && !this.closed && current?.resident && current.revision === instance.revision) {
        clearTimeout(slot.restart);
        slot.restart = setTimeout(
          () => void this.ensureResident(pluginId),
          slot.health.backoffMs(),
        );
        slot.restart.unref();
      }
    }
    this.changed(pluginId);
  }

  /** Forgets older revisions that neither a process nor an open run holds. */
  pruneSpecs(): void {
    const held = new Set(this.held());
    for (const { id, revision } of this.revisionsInUse()) held.add(`${id}@${revision}`);
    this.specs.prune(held);
  }

  private watched(): Watched[] {
    return [...this.slots.values()].flatMap((slot) =>
      slot.instances.flatMap((instance) => instance.watched(() => this.changed(instance.pluginId))),
    );
  }

  private slot(pluginId: string): Slot {
    let slot = this.slots.get(pluginId);
    if (!slot) {
      slot = {
        instances: [],
        starting: new Map(),
        health: new RuntimeHealth(),
        listeners: new Set(),
        generation: 0,
      };
      this.slots.set(pluginId, slot);
    }
    return slot;
  }

  private cancelIdle(slot: Slot): void {
    clearTimeout(slot.idle);
    slot.idle = undefined;
  }

  private changed(pluginId: string): void {
    for (const listener of this.statusListeners) listener(pluginId);
  }
}
