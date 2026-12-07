import { randomUUID } from 'node:crypto';
import type { Static } from 'typebox';
import {
  capabilityModuleOf,
  parse,
  rootExecutionId,
  ShellDeclareFrameSchema,
  ShellReplyFrameSchema,
  type CapabilityConsumer,
  type CapabilityOpDescriptor,
  type CapabilityRequest,
  type ShellCallFrame,
  type ShellCancelFrame,
  type ShellDeclaredFrame,
  type ShellModuleId,
  type ShellOpId,
} from '@atd/agent-contracts';
import type { EventLog } from '../event-log.js';
import type { Logger } from '../logging.js';
import type { UpdateQuiescence } from '../update-quiescence.js';
import { CapabilityFailure, capabilityUnavailable, toCapabilityFailure } from './errors.js';
import type { HostHandle, ModuleRegistry, OpHandler, TaskApproval } from './registry.js';
import { registerShellModule, type ShellForward } from './shell-host-modules.js';
import { ShellPresenter } from './shell-present.js';

/** One stream connection as the shell host addresses it (the stream hub's per-socket link). */
export interface ShellLink {
  readonly id: string;
  /** Sends one frame on this connection; false when its socket cannot take it. */
  send(frame: unknown): boolean;
}

export interface ShellHostDeps {
  modules: ModuleRegistry;
  events: EventLog;
  log: Logger;
}

type Outcome = { ok: true; value: unknown } | { ok: false; failure: CapabilityFailure };

interface ForwardedCall {
  /** The connection the call went to; only its reply settles the call. */
  link: string;
  settle: (outcome: Outcome) => void;
  /** A task's call, which its conversation lists until it ends. */
  request: CapabilityRequest | undefined;
}

const disconnected = () =>
  capabilityUnavailable('Atd disconnected before it answered.', 'open-atd');

/**
 * Serves the shell modules (`files`, `clipboard`, `selection`, `links`) on the broker for each
 * shell connection of the control stream (`capabilities-shell-wire.ts`):
 * - `capability.declare` registers the declared ops on the module registry, labelled with the
 *   connection id, replacing that connection's previous declaration;
 * - each broker call, already validated and authorized, goes to that connection as
 *   `capability.call`, and only a `capability.reply` on the same connection settles it;
 * - a call the broker ends first (the caller cancelled, a timeout, a revoked consent, the host
 *   closing) sends `capability.cancel`, so the shell closes its panel or prompt;
 * - a closed connection withdraws its registrations, ending its calls `capability_unavailable`.
 * A task's call is published as `capability.requested` / `capability.resolved` and listed in the
 * task's summary while it runs, so the conversation shows it waits for the desktop.
 */
export class ShellHost {
  private updateQuiescence?: UpdateQuiescence;
  private readonly declared = new Map<string, HostHandle[]>();
  private readonly calls = new Map<string, ForwardedCall>();
  /** Interface requests for work that started outside the app (`shell.present`). */
  readonly presenter: ShellPresenter;

  constructor(private readonly deps: ShellHostDeps) {
    this.presenter = new ShellPresenter(deps.log);
  }

  setUpdateQuiescence(gate: UpdateQuiescence): void {
    this.updateQuiescence = gate;
    this.presenter.setUpdateQuiescence(gate);
  }

  busyForUpdate(): boolean {
    return this.calls.size > 0 || this.presenter.busyForUpdate();
  }

  /** Registers the modules a `capability.declare` frame names for `link`, answering `declared`. */
  declare(link: ShellLink, raw: unknown): void {
    const frame = parse(ShellDeclareFrameSchema, raw);
    this.withdraw(link.id);
    const byModule = new Map<ShellModuleId, Set<ShellOpId>>();
    for (const { module, ops } of frame.modules) {
      const offered = byModule.get(module) ?? new Set<ShellOpId>();
      for (const op of ops) if (capabilityModuleOf(op) === module) offered.add(op);
      if (offered.size) byModule.set(module, offered);
    }
    const forward = this.forwarder(link);
    this.declared.set(
      link.id,
      [...byModule].map(([module, ops]) =>
        registerShellModule(this.deps.modules, module, ops, forward, link.id),
      ),
    );
    const ops = [...byModule.values()].flatMap((offered) => [...offered]);
    this.presenter.attach(link);
    link.send({
      type: 'capability.declared',
      connectionId: link.id,
      ops,
    } satisfies ShellDeclaredFrame);
  }

  /** Settles the call a `capability.reply` frame answers, if `link` is the one it went to. */
  reply(link: ShellLink, raw: unknown): void {
    const frame = parse(ShellReplyFrameSchema, raw);
    const call = this.calls.get(frame.id);
    if (!call || call.link !== link.id) {
      // The call ended already (cancelled, timed out) or went to another connection.
      this.deps.log.debug('Shell reply for no open call ignored.', { id: frame.id });
      return;
    }
    call.settle(
      frame.ok
        ? { ok: true, value: frame.value }
        : { ok: false, failure: new CapabilityFailure(frame.error.code, frame.error.message) },
    );
  }

  /** Withdraws everything a closed connection declared; its calls end `capability_unavailable`. */
  disconnected(linkId: string): void {
    this.withdraw(linkId, disconnected());
    this.presenter.detached(linkId);
  }

  /** Every task call the shell serves now, oldest first. */
  pending(): CapabilityRequest[] {
    const requests: CapabilityRequest[] = [];
    for (const call of this.calls.values()) if (call.request) requests.push(call.request);
    return requests.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  forTask(taskId: string): CapabilityRequest[] {
    return this.pending().filter((request) => request.taskId === taskId);
  }

  private withdraw(linkId: string, failure?: CapabilityFailure): void {
    const handles = this.declared.get(linkId);
    this.declared.delete(linkId);
    // Closing a registration ends its broker flights, whose aborts settle the calls below.
    for (const handle of handles ?? []) handle.close(failure);
  }

  private forwarder(link: ShellLink): ShellForward {
    return <D extends CapabilityOpDescriptor>(
      op: ShellOpId,
      descriptor: D,
      approval?: (input: Static<D['input']>) => TaskApproval,
    ): OpHandler<Static<D['input']>, Static<D['output']>, never> => ({
      // The broker checks the answer as well; parsing it here gives it the op's type.
      run: async (input, { signal, consumer }) =>
        parse<D['output']>(
          descriptor.output,
          await this.forward(link, op, input, consumer, signal, descriptor.limits),
        ),
      ...(approval ? { taskApproval: approval } : {}),
    });
  }

  private forward(
    link: ShellLink,
    op: ShellOpId,
    input: unknown,
    consumer: CapabilityConsumer,
    signal: AbortSignal,
    limits: { timeoutMs: number },
  ): Promise<unknown> {
    if (this.updateQuiescence?.held())
      return Promise.reject(capabilityUnavailable('An app update is preparing to restart Atd.'));
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(toCapabilityFailure(signal.reason));
      const id = randomUUID();
      const request =
        consumer.kind === 'task' ? this.requested(id, op, consumer, limits) : undefined;
      const settle = (outcome: Outcome) => {
        if (!this.calls.delete(id)) return;
        signal.removeEventListener('abort', onAbort);
        if (request) this.resolved(request, outcome);
        if (outcome.ok) resolve(outcome.value);
        else reject(outcome.failure);
      };
      // The broker ended the call first: the shell closes the panel or prompt it may show.
      const onAbort = () => {
        link.send({ type: 'capability.cancel', id } satisfies ShellCancelFrame);
        settle({ ok: false, failure: toCapabilityFailure(signal.reason) });
      };
      this.calls.set(id, { link: link.id, settle, request });
      signal.addEventListener('abort', onAbort, { once: true });
      const frame: ShellCallFrame = { type: 'capability.call', call: { id, op, consumer, input } };
      if (!link.send(frame)) settle({ ok: false, failure: disconnected() });
    });
  }

  private requested(
    id: string,
    op: ShellOpId,
    consumer: { taskId: string; runId: string },
    limits: { timeoutMs: number },
  ): CapabilityRequest {
    const now = Date.now();
    const { taskId, runId } = consumer;
    // Tasks reach the shell modules through the desktop tool, which only a task's own session has.
    const request: CapabilityRequest = {
      id,
      capability: op,
      taskId,
      runId,
      executionId: rootExecutionId(runId),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + limits.timeoutMs).toISOString(),
    };
    this.deps.events.publish({
      taskId,
      runId,
      executionId: request.executionId,
      type: 'capability.requested',
      data: { request },
    });
    return request;
  }

  private resolved(request: CapabilityRequest, outcome: Outcome): void {
    const { taskId, runId, executionId } = request;
    this.deps.events.publish({
      taskId,
      runId,
      executionId,
      type: 'capability.resolved',
      data: {
        requestId: request.id,
        ok: outcome.ok,
        error: outcome.ok ? '' : outcome.failure.message.slice(0, 2000),
      },
    });
  }
}
