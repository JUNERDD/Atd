import type { Static } from 'typebox';
import {
  CAPABILITY_MODULES,
  capabilityModuleOf,
  isCapabilityModuleId,
  type CapabilityConsentSubject,
  type CapabilityConsumer,
  type CapabilityEventDescriptor,
  type CapabilityEventIdOf,
  type CapabilityModuleDescriptor,
  type CapabilityModuleId,
  type CapabilityModules,
  type CapabilityOpChunk,
  type CapabilityOpDescriptor,
  type CapabilityOpIdOf,
  type GrantScope,
} from '@atd/agent-contracts';
import { capabilityUnavailable, type CapabilityFailure } from './errors.js';

/** What a host's op implementation receives besides its validated input. */
export interface OpContext<Chunk> {
  /** Aborts when the caller cancels, the call times out, its consent is revoked or the host closes. */
  signal: AbortSignal;
  /** Who calls, as the boundary identified them; hosts scope data by it (resources, tasks). */
  consumer: CapabilityConsumer;
  /** Streams one chunk; the broker validates it and drops it once the call ended. */
  emit: (chunk: Chunk) => void;
  /**
   * Whether this call may also reach `host` (a redirect or follow-up request) by the rule that
   * authorized its first host, without asking anyone; only plugins have host rules, so any other
   * caller is refused. Every host asked about is recorded in the call's audit line.
   */
  allowsHost: (host: string) => boolean;
}

/** The confirm a task's gate shows for a `grant` or `sensitive` op. */
export interface TaskApproval {
  scope: GrantScope;
  /** English fallback title; the renderer labels known scopes itself. */
  title: string;
  detail: string;
}

/**
 * One op's implementation. The optional hooks feed authorization, which runs before `run`:
 * - `taskApproval`: the gate request for a task; without it a task cannot use a `grant` or
 *   `sensitive` op (it is denied, never let through).
 * - `host`: the hostname the call reaches, checked against the plugin's declared hosts.
 * - `consentSubject`: a subject inside the module that needs its own consent (an MCP tool the
 *   server's policy guards), for this caller.
 */
export interface OpHandler<Input, Output, Chunk> {
  run(input: Input, context: OpContext<Chunk>): Promise<Output>;
  taskApproval?(input: Input): TaskApproval;
  host?(input: Input): string;
  consentSubject?(
    input: Input,
    signal: AbortSignal | undefined,
    consumer: CapabilityConsumer,
  ): Promise<CapabilityConsentSubject | undefined>;
}

/** What a host's event implementation receives. */
export interface EventContext<Data> {
  signal: AbortSignal;
  consumer: CapabilityConsumer;
  emit: (data: Data) => void;
}

/** One event's source: delivers through `emit` until `signal` aborts, or resolves when it ends. */
export interface EventHandler<Data> {
  subscribe(context: EventContext<Data>): Promise<void>;
}

type OpsOf<M extends CapabilityModuleId> = CapabilityModules[M]['ops'];
type EventsOf<M extends CapabilityModuleId> = CapabilityModules[M]['events'];
type OpHandlerFor<D> = D extends CapabilityOpDescriptor
  ? OpHandler<Static<D['input']>, Static<D['output']>, CapabilityOpChunk<D>>
  : never;
type EventHandlerFor<D> = D extends CapabilityEventDescriptor
  ? EventHandler<Static<D['data']>>
  : never;

/**
 * A module's implementation as a host registers it, typed from the registry: every handler's
 * input, answer and chunk types come from the op's schemas. A host may implement a subset; the
 * others answer `capability_unavailable` while it serves the module.
 */
export interface ModuleHost<M extends CapabilityModuleId> {
  ops: { [K in CapabilityOpIdOf<M>]?: OpHandlerFor<OpsOf<M>[K]> };
  events?: { [K in CapabilityEventIdOf<M>]?: EventHandlerFor<EventsOf<M>[K]> };
}

/** A handler with its types erased once registration checked them. */
export type AnyOpHandler = OpHandler<unknown, unknown, unknown>;
export type AnyEventHandler = EventHandler<unknown>;

/** One live registration of a module's host. */
export interface HostRegistration {
  readonly id: number;
  readonly module: CapabilityModuleId;
  /** Names the host in logs (`service`, a shell connection id). */
  readonly label: string;
  readonly ops: ReadonlyMap<string, AnyOpHandler>;
  readonly events: ReadonlyMap<string, AnyEventHandler>;
}

export interface HostHandle {
  /**
   * Withdraws the registration. Calls and subscriptions it serves end with `failure`
   * (`capability_unavailable` by default), so results stay bound to the host that took them.
   */
  close(failure?: CapabilityFailure): void;
}

export interface ResolvedOp {
  id: string;
  module: CapabilityModuleDescriptor;
  descriptor: CapabilityOpDescriptor;
}

export interface ResolvedEvent {
  id: string;
  module: CapabilityModuleDescriptor;
  descriptor: CapabilityEventDescriptor;
}

function entriesOf<T>(record: Readonly<Record<string, T | undefined>> | undefined): Map<string, T> {
  const map = new Map<string, T>();
  for (const [id, value] of Object.entries(record ?? {})) if (value) map.set(id, value);
  return map;
}

/**
 * The capability registry: the static descriptors of every module (`CAPABILITY_MODULES`) and the
 * hosts that currently serve them. The service registers its own modules at startup; a shell
 * connection registers the modules it declared and closes them when it drops; an external host
 * registers while its process runs. The newest live registration of a module serves its calls.
 */
export class ModuleRegistry {
  private readonly hosts = new Map<CapabilityModuleId, HostRegistration[]>();
  private readonly closedListeners = new Set<
    (registration: HostRegistration, failure: CapabilityFailure) => void
  >();
  private nextId = 1;

  module(id: string): CapabilityModuleDescriptor | undefined {
    return isCapabilityModuleId(id) ? CAPABILITY_MODULES[id] : undefined;
  }

  op(opId: string): ResolvedOp | undefined {
    const module = this.module(capabilityModuleOf(opId));
    if (!module || !Object.hasOwn(module.ops, opId)) return undefined;
    const ops: Readonly<Record<string, CapabilityOpDescriptor | undefined>> = module.ops;
    const descriptor = ops[opId];
    return descriptor && { id: opId, module, descriptor };
  }

  event(eventId: string): ResolvedEvent | undefined {
    const module = this.module(capabilityModuleOf(eventId));
    if (!module || !Object.hasOwn(module.events, eventId)) return undefined;
    const events: Readonly<Record<string, CapabilityEventDescriptor | undefined>> = module.events;
    const descriptor = events[eventId];
    return descriptor && { id: eventId, module, descriptor };
  }

  /** Registers `host` as the implementation of `module` until the returned handle closes it. */
  register<M extends CapabilityModuleId>(
    module: M,
    host: ModuleHost<M>,
    label: string,
  ): HostHandle {
    const registration: HostRegistration = {
      id: this.nextId++,
      module,
      label,
      ops: entriesOf<AnyOpHandler>(host.ops),
      events: entriesOf<AnyEventHandler>(host.events),
    };
    const list = this.hosts.get(module) ?? [];
    list.push(registration);
    this.hosts.set(module, list);
    let open = true;
    return {
      close: (failure) => {
        if (!open) return;
        open = false;
        const remaining = (this.hosts.get(module) ?? []).filter((item) => item !== registration);
        if (remaining.length) this.hosts.set(module, remaining);
        else this.hosts.delete(module);
        const reason =
          failure ?? capabilityUnavailable(`The host of ${module} (${label}) stopped serving it.`);
        for (const listener of this.closedListeners) listener(registration, reason);
      },
    };
  }

  /** The registration that serves `module` now, if any. */
  serving(module: CapabilityModuleId): HostRegistration | undefined {
    return this.hosts.get(module)?.at(-1);
  }

  /** Runs `listener` after a registration closed, with the failure its calls end with. */
  onClosed(
    listener: (registration: HostRegistration, failure: CapabilityFailure) => void,
  ): () => void {
    this.closedListeners.add(listener);
    return () => {
      this.closedListeners.delete(listener);
    };
  }
}
