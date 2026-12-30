import type { CapabilityConsumerKind, CapabilityModuleDescriptor } from '@atd/agent-contracts';
import { runObservation, type TelemetryService } from '../telemetry/index.js';
import type { Logger } from '../logging.js';
import type { CapabilityAudit } from './audit.js';
import {
  authorize,
  reachesHost,
  type AuthorizeDeps,
  type AuthorizeHooks,
  type Authorized,
} from './authorize.js';
import { consumerOf, pluginOf, type CapabilityCaller } from './caller.js';
import type { ConsentRevocation } from './consents.js';
import {
  CapabilityFailure,
  callTimedOut,
  capabilityDenied,
  capabilityGone,
  capabilityUnavailable,
  toCapabilityFailure,
} from './errors.js';
import { Flights } from './flights.js';
import type { HostRegistration } from './registry.js';
import { checkInput, checkProduced, checkSize } from './validation.js';

export interface BrokerDeps extends AuthorizeDeps {
  telemetry?: TelemetryService | undefined;
  audit: CapabilityAudit;
  log: Logger;
}

export interface InvokeOptions {
  /** The caller's lifetime: aborting it ends the call `cancelled`. */
  signal?: AbortSignal;
  /** Receives each validated chunk of a streaming op before the answer; must not throw. */
  onChunk?: (chunk: unknown) => void;
}

/** Enough for a first host and every redirect `net.fetch` follows. */
const MAX_AUDITED_HOSTS = 8;

const NO_HOOKS: AuthorizeHooks = {
  taskApproval: () => undefined,
  host: () => undefined,
  consentSubject: () => Promise.resolve(undefined),
};

function checkConsumer(
  id: string,
  module: CapabilityModuleDescriptor,
  narrowed: readonly CapabilityConsumerKind[] | undefined,
  kind: CapabilityConsumerKind,
): void {
  if (!module.consumers.includes(kind) || (narrowed && !narrowed.includes(kind)))
    throw capabilityDenied(`${id} is not available to ${kind} callers.`);
}

/**
 * The capability broker: the one path from a consumer to a module's host. Every call goes:
 * registry lookup → consumer check → availability → input size and schema → live host →
 * authorization (task gate, plugin declarations and consents, trusted renderer) → the host, under
 * the op's timeout, with each chunk and the answer checked against schema and size → one audit
 * line. Input is validated before authorization so a malformed call never raises a prompt and the
 * authorization hooks read typed input. Revoking a consent, ending a plugin or losing a host ends
 * the calls they cover at once.
 */
export class CapabilityBroker {
  private readonly flights = new Flights();
  private readonly unsubscribe: (() => void)[];

  constructor(private readonly deps: BrokerDeps) {
    this.unsubscribe = [
      deps.consents.onRevoked((revocation) => this.revoked(revocation)),
      deps.modules.onClosed((registration, failure) => {
        this.flights.terminate((flight) => flight.registration === registration.id, failure);
      }),
    ];
  }

  /** Calls op `opId` for `caller`; resolves with its validated answer. */
  async invoke(
    caller: CapabilityCaller,
    opId: string,
    input: unknown,
    options: InvokeOptions = {},
  ): Promise<unknown> {
    const started = Date.now();
    let authorized: Authorized | undefined;
    let failureCode: string | undefined;
    const observation =
      caller.kind === 'task'
        ? runObservation(this.deps.telemetry, caller.runId)
        : this.deps.telemetry?.capture();
    // Hosts the call asked to reach, in order: its first host, then each one `allowsHost` was
    // asked about; when the call was denied, the last one is the host that was refused.
    const hosts: string[] = [];
    const asked = (host: string | undefined) => {
      if (host !== undefined && !hosts.includes(host) && hosts.length < MAX_AUDITED_HOSTS)
        hosts.push(host);
      return host;
    };
    try {
      const op = this.deps.modules.op(opId);
      if (!op) throw capabilityUnavailable(`Atd offers no capability ${opId}.`);
      const { descriptor, module } = op;
      checkConsumer(opId, module, descriptor.consumers, caller.kind);
      if (descriptor.unavailable) throw capabilityUnavailable(descriptor.unavailable.reason);
      checkSize(`The input of ${opId}`, input, descriptor.limits.maxInputBytes);
      checkInput(opId, descriptor.input, input);
      const registration = this.serving(module, opId);
      const handler = registration.ops.get(opId);
      if (!handler) throw capabilityUnavailable(`${opId} is not offered by its host right now.`);
      const target = { id: opId, module, tier: descriptor.tier };
      authorized = await authorize(
        this.deps,
        caller,
        target,
        {
          taskApproval: () => handler.taskApproval?.(input),
          host: () => asked(handler.host?.(input)),
          consentSubject: (signal) =>
            handler.consentSubject?.(input, signal, consumerOf(caller)) ??
            Promise.resolve(undefined),
        },
        options.signal,
      );
      const { limits } = descriptor;
      const value = await this.flights.run(
        this.scope(caller, module, authorized, registration),
        {
          signal: options.signal,
          timeout: { ms: limits.timeoutMs, failure: () => callTimedOut(opId, limits.timeoutMs) },
        },
        (signal, fail) =>
          handler.run(input, {
            signal,
            consumer: consumerOf(caller),
            allowsHost: (host) => {
              asked(host);
              return reachesHost(this.deps, caller, target, host);
            },
            emit: (chunk) => {
              if (signal.aborted) return;
              try {
                if (!descriptor.chunk)
                  throw new CapabilityFailure('internal', `${opId} does not stream.`);
                checkProduced(`A chunk of ${opId}`, descriptor.chunk, chunk);
                checkSize(
                  `A chunk of ${opId}`,
                  chunk,
                  limits.maxChunkBytes ?? limits.maxOutputBytes,
                );
              } catch (error) {
                fail(toCapabilityFailure(error));
                return;
              }
              options.onChunk?.(chunk);
            },
          }),
      );
      checkProduced(`The answer of ${opId}`, descriptor.output, value);
      checkSize(`The answer of ${opId}`, value, limits.maxOutputBytes);
      return value;
    } catch (error) {
      const failure = this.failed(opId, error);
      failureCode = failure.code;
      throw failure;
    } finally {
      this.audit(caller, opId, authorized, failureCode ?? 'ok', started, hosts);
      observation?.observe(
        'capability_caller',
        caller.kind === 'task' || caller.kind === 'renderer' ? caller.kind : 'plugin',
      );
      observation?.observe('capability_result', capabilityResult(failureCode));
      if (observation?.active('advanced') && observation.active('performance'))
        observation.duration('capability_duration', Date.now() - started);
    }
  }

  /**
   * Subscribes `caller` to event `eventId`: each validated delivery reaches `onEvent` until the
   * source ends (resolves) or the subscription ends with a failure (`cancelled` when `signal`
   * aborts, `capability_gone` on revocation, `capability_unavailable` when the host leaves).
   */
  async subscribe(
    caller: CapabilityCaller,
    eventId: string,
    onEvent: (data: unknown) => void,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const started = Date.now();
    let authorized: Authorized | undefined;
    let outcome = 'ended';
    try {
      const event = this.deps.modules.event(eventId);
      if (!event) throw capabilityUnavailable(`Atd offers no event ${eventId}.`);
      const { descriptor, module } = event;
      checkConsumer(eventId, module, descriptor.consumers, caller.kind);
      if (descriptor.unavailable) throw capabilityUnavailable(descriptor.unavailable.reason);
      const registration = this.serving(module, eventId);
      const handler = registration.events.get(eventId);
      if (!handler) throw capabilityUnavailable(`${eventId} is not offered by its host right now.`);
      const target = { id: eventId, module, tier: descriptor.tier };
      authorized = await authorize(this.deps, caller, target, NO_HOOKS, options.signal);
      await this.flights.run(
        this.scope(caller, module, authorized, registration),
        { signal: options.signal },
        (signal, fail) =>
          handler.subscribe({
            signal,
            consumer: consumerOf(caller),
            emit: (data) => {
              if (signal.aborted) return;
              try {
                checkProduced(`An event of ${eventId}`, descriptor.data, data);
                checkSize(`An event of ${eventId}`, data, descriptor.maxEventBytes);
              } catch (error) {
                fail(toCapabilityFailure(error));
                return;
              }
              onEvent(data);
            },
          }),
      );
    } catch (error) {
      const failure = this.failed(eventId, error);
      outcome = failure.code;
      throw failure;
    } finally {
      this.audit(caller, eventId, authorized, outcome, started);
    }
  }

  /** Ends every call and subscription of a plugin that was disabled, removed or stopped. */
  endPlugin(pluginId: string, message = 'The plugin is no longer enabled.'): void {
    this.flights.terminate((flight) => flight.pluginId === pluginId, capabilityGone(message));
  }

  /** Ends every call and subscription (service stop) and stops listening. */
  dispose(): void {
    for (const stop of this.unsubscribe) stop();
    this.flights.terminate(() => true, capabilityUnavailable('The service stopped.'));
  }

  private serving(module: CapabilityModuleDescriptor, id: string): HostRegistration {
    const registration = this.deps.modules.serving(module.id);
    if (registration) return registration;
    if (module.host === 'shell')
      throw capabilityUnavailable(`${id} needs Atd to be running.`, 'open-atd');
    throw capabilityUnavailable(`${id} is not available right now.`);
  }

  private scope(
    caller: CapabilityCaller,
    module: CapabilityModuleDescriptor,
    authorized: Authorized,
    registration: HostRegistration,
  ) {
    return {
      pluginId: pluginOf(caller),
      module: module.id,
      subject: authorized.subject,
      registration: registration.id,
    };
  }

  private revoked(revocation: ConsentRevocation): void {
    this.flights.terminate(
      (flight) =>
        flight.pluginId === revocation.pluginId &&
        (revocation.module === undefined || flight.module === revocation.module) &&
        (revocation.subject === undefined || flight.subject === revocation.subject),
      capabilityGone('Access was revoked.'),
    );
  }

  private failed(id: string, error: unknown): CapabilityFailure {
    const failure = toCapabilityFailure(error);
    // A contract violation or an unexpected host error: the consumer only sees the message.
    if (failure.code === 'internal')
      this.deps.log.warn('A capability call failed inside the service.', {
        id,
        error: failure.message,
      });
    return failure;
  }

  private audit(
    caller: CapabilityCaller,
    id: string,
    authorized: Authorized | undefined,
    outcome: string,
    started: number,
    hosts: readonly string[] = [],
  ): void {
    this.deps.audit.append(caller, {
      kind: 'capability',
      id,
      consumer: consumerOf(caller),
      ...(caller.kind === 'task' ? { toolCallId: caller.toolCallId } : {}),
      ...(authorized ? { authorized: authorized.via } : {}),
      ...(authorized?.subject ? { subject: authorized.subject } : {}),
      ...(hosts.length ? { hosts } : {}),
      outcome,
      durationMs: Date.now() - started,
    });
  }
}

/** Host-defined failure codes are untrusted strings. Collapse all unrecognized ones. */
function capabilityResult(code: string | undefined) {
  switch (code) {
    case undefined:
      return 'completed';
    case 'capability_denied':
      return 'denied';
    case 'capability_gone':
    case 'capability_unavailable':
      return 'unavailable';
    case 'cancelled':
      return 'cancelled';
    case 'timeout':
      return 'timeout';
    default:
      return 'failed';
  }
}
