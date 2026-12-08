import { runtimeSpawnSpec, type RuntimeNetwork } from '@atd/app-kit/node';
import type {
  RuntimeCallTarget,
  RuntimeEvent,
  RuntimeRegistry,
  RuntimeShutdownReason,
  RuntimeTier,
} from '@atd/agent-contracts';
import type { CapabilityBroker } from '../../capabilities/broker.js';
import { pluginHostPath } from '../host.js';
import { RuntimeCapabilities } from './bridge.js';
import { PLUGIN_RUNTIME_ERRORS, RuntimeFailure } from './errors.js';
import { LimitWatch, RUNTIME_LIMITS, type Watched } from './limits.js';
import {
  RuntimeProcess,
  type RuntimeExit,
  type RuntimeHookMode,
  type RuntimeHooks,
  type RuntimePublication,
  type RuntimeWidgetFamily,
} from './process.js';
import type { RuntimeLogLevel } from './reporters.js';
import type { RequestOptions } from './requests.js';
import { checkRegistry, type RuntimeSpec } from './source.js';
import { appWireError, pluginWireError } from './wire-errors.js';

/** What an instance tells the manager that owns it. */
export interface InstanceOwner {
  broker: CapabilityBroker;
  dataDir: string;
  /** Ready and checked, before any lease can call. */
  ready: (instance: RuntimeInstance, registry: RuntimeRegistry) => void;
  /** The process is gone; `failure` is set when it went against its will, `exit` says how. */
  ended: (instance: RuntimeInstance, failure: RuntimeFailure | null, exit: RuntimeExit) => void;
  /** What the runtime receives once ready, before its first request (settings-events.ts). */
  startEvents: (pluginId: string) => Promise<RuntimeEvent[]>;
  publish: (instance: RuntimeInstance, publication: RuntimePublication) => void;
  widgetReload: (instance: RuntimeInstance, widgetId: string | undefined) => void;
  log: (instance: RuntimeInstance, level: RuntimeLogLevel, message: string) => void;
}

/**
 * A use of one plugin's running runtime. Calls reach the revision the lease was taken on, which
 * keeps running until every lease on it is released. Release once; later releases do nothing.
 */
export interface RuntimeLease {
  readonly pluginId: string;
  readonly revision: string;
  readonly tier: RuntimeTier;
  /** What the runtime registered (checked against its manifest). */
  readonly registry: RuntimeRegistry;
  /** Runs an `api`, command, tool, view or trigger function; rejects with `RuntimeFailure`. */
  call(target: RuntimeCallTarget, input: unknown, options?: RequestOptions): Promise<unknown>;
  /** Runs the runtime's hook for `event`; resolves with its unvalidated answer. */
  hook(
    event: string,
    mode: RuntimeHookMode,
    payload: unknown,
    options?: Omit<RequestOptions, 'onChunk'>,
  ): Promise<unknown>;
  /** Renders a widget; resolves with the unvalidated timeline. */
  widget(widgetId: string, family: RuntimeWidgetFamily, signal: AbortSignal): Promise<unknown>;
  release(): void;
}

/** A failure as the runtime reports it (`RuntimeFailure`, or anything else thrown). */
export function toRuntimeFailure(error: unknown): RuntimeFailure {
  if (error instanceof RuntimeFailure) return error;
  return new RuntimeFailure(
    'runtime_unavailable',
    error instanceof Error ? error.message : String(error),
  );
}

/**
 * One running revision of one plugin's runtime: its process (sandboxed or trusted, heap-capped,
 * at background QoS; a sandboxed one has `network`, sandbox.ts), its capability bridge and limit
 * watch, and the leases that keep it running. `ready` settles once the runtime reported what it
 * registered and that matched its manifest; a mismatch stops it and fails the start.
 */
export class RuntimeInstance {
  readonly process: RuntimeProcess;
  readonly caps: RuntimeCapabilities;
  readonly watch = new LimitWatch();
  readonly ready: Promise<RuntimeRegistry>;
  /** What it registered, once ready. */
  registry: RuntimeRegistry | undefined;
  /** Uses holding it (runs, consumers, event subscriptions); 0 lets it stop when idle. */
  leases = 0;
  private stopping = false;
  private failure: RuntimeFailure | null = null;

  constructor(
    readonly spec: RuntimeSpec,
    readonly tier: RuntimeTier,
    readonly network: RuntimeNetwork,
    private readonly owner: InstanceOwner,
  ) {
    // Throws when the entry is missing or leaves the revision directory.
    const spawn = runtimeSpawnSpec({
      runtimeId: spec.pluginId,
      versionDir: spec.versionDir,
      entry: spec.entry,
      dataDir: spec.dataDir,
      profileDir: pluginHostPath(owner.dataDir, 'runtime', 'profiles'),
      serviceRoot: owner.dataDir,
      tier,
      network,
      maxOldSpaceMiB: RUNTIME_LIMITS.heapMiB,
      background: true,
    });
    // The bridge answers the child it belongs to, which exists once the constructor returns.
    let child: RuntimeProcess | undefined;
    const wireError = spec.app ? appWireError : pluginWireError;
    this.caps = new RuntimeCapabilities(owner.broker, spec.pluginId, () => child, wireError);
    child = new RuntimeProcess(spawn, this.hooks(), PLUGIN_RUNTIME_ERRORS);
    this.process = child;
    this.ready = child.ready.then(
      async (registry) => {
        checkRegistry(registry, spec.declared);
        // Pushed before any lease can call: leases wait for `registry`, and IPC keeps the order.
        const events = await owner.startEvents(spec.pluginId).catch((error: unknown) => {
          owner.log(this, 'warn', `Its settings could not be read: ${String(error)}`);
          return [];
        });
        for (const event of events) this.process.push(event);
        this.registry = registry;
        owner.ready(this, registry);
        return registry;
      },
      (error: unknown) => {
        throw toRuntimeFailure(error);
      },
    );
    this.ready.catch((error: unknown) => {
      void this.stop('service', toRuntimeFailure(error));
    });
  }

  get pluginId(): string {
    return this.spec.pluginId;
  }

  get revision(): string {
    return this.spec.revision;
  }

  /** Serving or about to: neither stopping nor gone. */
  get alive(): boolean {
    return !this.stopping && this.process.alive;
  }

  /** Requests in flight both ways (not its own subscriptions); a busy runtime is not idle. */
  get busy(): boolean {
    return this.process.inflight > 0 || this.caps.calls > 0;
  }

  /**
   * Stops the process and ends its capability requests. `failure` records why when it was
   * stopped against its will (limits, a registry mismatch, changed trust).
   */
  stop(reason: RuntimeShutdownReason, failure?: RuntimeFailure): Promise<void> {
    if (failure) this.failure ??= failure;
    this.stopping = true;
    this.caps.endAll();
    return this.process.stop(reason);
  }

  /** Fails its requests in flight with `cancelled` (C24: a stop the user asked for). */
  cancelRequests(message: string): void {
    this.process.cancelAll(message);
  }

  /**
   * A lease on this ready process; `released` runs once, after the count dropped. A process that
   * stopped meanwhile is `runtime_unavailable`.
   */
  lease(released: () => void): RuntimeLease {
    const { registry } = this;
    if (!registry || !this.alive)
      throw new RuntimeFailure('runtime_unavailable', 'The plugin runtime stopped.');
    let open = true;
    const { process } = this;
    this.leases += 1;
    return {
      pluginId: this.pluginId,
      revision: this.revision,
      tier: this.tier,
      registry,
      call: (target, input, options) => process.call(target, input, options),
      hook: (event, mode, payload, options) => process.hook(event, mode, payload, options),
      widget: (widgetId, family, signal) => process.renderWidget(widgetId, family, signal),
      release: () => {
        if (!open) return;
        open = false;
        this.leases -= 1;
        released();
      },
    };
  }

  /** The process for the limit sampler while it serves; `changed` follows its warning. */
  watched(changed: () => void): Watched[] {
    const pid = this.process.pid;
    if (pid === undefined || !this.alive) return [];
    let warning = this.watch.warning;
    const sampled = () => {
      if (this.watch.warning !== warning) changed();
      warning = this.watch.warning;
    };
    const exceeded = (limit: 'memory' | 'cpu') => {
      const message = `The plugin runtime used too much ${limit === 'cpu' ? 'CPU' : 'memory'} and was stopped.`;
      void this.stop('limits', new RuntimeFailure('runtime_limits', message));
    };
    return [{ pid, watch: this.watch, sampled, exceeded }];
  }

  private hooks(): RuntimeHooks {
    return {
      capCall: (request) => this.caps.call(request),
      subscribe: (request) => this.caps.subscribe(request),
      cancelCap: (id) => this.caps.cancel(id),
      publish: (publication) => this.owner.publish(this, publication),
      log: (level, message) => this.owner.log(this, level, message),
      widgetReload: (widgetId) => this.owner.widgetReload(this, widgetId),
      protocolError: (message) => this.owner.log(this, 'error', message),
      exit: (info) => {
        this.stopping = true;
        this.caps.endAll();
        const how = info.signal ? `signal ${info.signal}` : `exit code ${info.code}`;
        const crashed = info.expected
          ? null
          : new RuntimeFailure('runtime_failed', `The plugin runtime exited (${how}).`);
        this.owner.ended(this, this.failure ?? crashed, info);
      },
    };
  }
}
