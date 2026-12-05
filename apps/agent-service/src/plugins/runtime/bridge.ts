import type { RuntimeCapReply } from '@atd/agent-contracts';
import type { CapabilityBroker } from '../../capabilities/broker.js';
import type { RuntimeCapCall, RuntimeProcess, RuntimeSubscribe } from './process.js';
import type { CapabilityWireError } from './wire-errors.js';

/**
 * A plugin runtime's capability requests (IPC v2 `capCall` and `subscribe`) through the broker,
 * as consumer `plugin-runtime`. The plugin id comes from the spawn closure, never from a message,
 * so a runtime can only ever act as itself; the broker then applies the plugin's reviewed
 * declarations and consents. Each request has its own abort controller: the child's `cancel`,
 * its exit or its stop ends the request's flight in the broker at once. Failures reach the child
 * as `wireError` words them: a plugin's as they are, a user app's in its SDK's codes.
 */
export class RuntimeCapabilities {
  private readonly requests = new Map<string, AbortController>();
  /** The open requests that are subscriptions. */
  private readonly subscriptions = new Set<string>();
  private readonly caller;

  constructor(
    private readonly broker: CapabilityBroker,
    pluginId: string,
    private readonly child: () => RuntimeProcess | undefined,
    private readonly wireError: CapabilityWireError,
  ) {
    this.caller = { kind: 'plugin-runtime', pluginId } as const;
  }

  /**
   * Calls whose answer is still owed; a runtime with one is not idle. Its own subscriptions do
   * not count: listening alone never keeps a runtime running (only residency does, C12).
   */
  get calls(): number {
    return this.requests.size - this.subscriptions.size;
  }

  call(request: RuntimeCapCall): void {
    const signal = this.open(request.id);
    if (!signal) return;
    const { id, op } = request;
    const onChunk = (data: unknown) => this.reply({ t: 'capChunk', id, data }, op);
    this.settle(
      id,
      op,
      this.broker.invoke(this.caller, op, request.input, { signal, onChunk }),
      (value) => value,
    );
  }

  /** Each event is a `capChunk`; the source's end answers `null`, a failure ends it. */
  subscribe(request: RuntimeSubscribe): void {
    const signal = this.open(request.id);
    if (!signal) return;
    const { id, event } = request;
    this.subscriptions.add(id);
    const onEvent = (data: unknown) => this.reply({ t: 'capChunk', id, data }, event);
    this.settle(
      id,
      event,
      this.broker.subscribe(this.caller, event, onEvent, { signal }),
      () => null,
    );
  }

  /** The child stopped waiting for request `id`. */
  cancel(id: string): void {
    this.requests.get(id)?.abort();
    this.forget(id);
  }

  /** Ends every request (the child exited or is stopping); nothing is answered any more. */
  endAll(): void {
    for (const controller of this.requests.values()) controller.abort();
    this.requests.clear();
    this.subscriptions.clear();
  }

  /** Registers request `id`; a duplicate id is refused, as the old request still owns it. */
  private open(id: string): AbortSignal | null {
    if (this.requests.has(id)) {
      const error = { code: 'bad_request', message: `Request ${id} is already open.` };
      this.child()?.send({ t: 'capResult', id, ok: false, error });
      return null;
    }
    const controller = new AbortController();
    this.requests.set(id, controller);
    return controller.signal;
  }

  private settle<T>(id: string, op: string, pending: Promise<T>, value: (result: T) => unknown) {
    pending.then(
      (result) => this.reply({ t: 'capResult', id, ok: true, value: value(result) ?? null }, op),
      (error: unknown) =>
        this.reply({ t: 'capResult', id, ok: false, error: this.wireError(error, op) }, op),
    );
  }

  /**
   * Answers while the request is open: a cancelled request gets nothing more. An answer the child
   * cannot receive ends the request (`replyCap` already told the child `payload_too_large`).
   */
  private reply(reply: RuntimeCapReply, op: string): void {
    const controller = this.requests.get(reply.id);
    if (!controller || controller.signal.aborted) return;
    const final = reply.t === 'capResult';
    const sent = this.child()?.replyCap(reply, op) ?? 'gone';
    if (final || sent !== 'sent') {
      if (!final) controller.abort();
      this.forget(reply.id);
    }
  }

  private forget(id: string): void {
    this.requests.delete(id);
    this.subscriptions.delete(id);
  }
}
