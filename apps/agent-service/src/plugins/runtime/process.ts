import { spawn, type ChildProcess } from 'node:child_process';
import type { RuntimeSpawnSpec } from '@atd/app-kit/node';
import { Compile } from 'typebox/compile';
import {
  MAX_IPC_MESSAGE_BYTES,
  RuntimeChildMessageSchema,
  type RuntimeCallTarget,
  type RuntimeCapReply,
  type RuntimeChildMessage,
  type RuntimeEvent,
  type RuntimeParentMessage,
  type RuntimeRegistry,
  type RuntimeShutdownReason,
} from '@atd/agent-contracts';
import { forEachLine } from './lines.js';
import {
  PendingRequests,
  type RequestOptions,
  type RuntimeErrors,
  type SendOutcome,
} from './requests.js';

/** How long a runtime may take from spawn to `ready` (its `onStart` included). */
const READY_TIMEOUT_MS = 30_000;
/** Grace between `shutdown` or SIGTERM (the runtime runs `onStop`, at most 5 s) and SIGKILL. */
const STOP_GRACE_MS = 7_000;
/** Bytes of stderr kept for a crash report. */
const STDERR_TAIL = 8 * 1024;

const ChildMessageValidator = Compile(RuntimeChildMessageSchema);

export type RuntimeCapCall = Extract<RuntimeChildMessage, { t: 'capCall' }>;
export type RuntimeSubscribe = Extract<RuntimeChildMessage, { t: 'subscribe' }>;
export type RuntimePublication = Extract<RuntimeChildMessage, { t: 'publish' }>;
export type RuntimeHookMode = Extract<RuntimeParentMessage, { t: 'hook' }>['mode'];
export type RuntimeWidgetFamily = Extract<RuntimeParentMessage, { t: 'widget' }>['family'];

export interface RuntimeExit {
  /** `stop` asked for it. */
  expected: boolean;
  code: number | null;
  signal: string | null;
  stderr: string;
}

/** What one runtime child reports to its manager. */
export interface RuntimeHooks {
  capCall: (request: RuntimeCapCall) => void;
  subscribe: (request: RuntimeSubscribe) => void;
  /** The child no longer needs the answer to its `capCall` or `subscribe` request `id`. */
  cancelCap: (id: string) => void;
  publish: (publication: RuntimePublication) => void;
  /** `log` messages and the child's stdout (`info`) and stderr (`error`) lines. */
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  widgetReload: (widgetId: string | undefined) => void;
  /** A message that failed validation or the size limit; it was dropped. */
  protocolError: (message: string) => void;
  /** The child exited, however it went. */
  exit: (info: RuntimeExit) => void;
}

/**
 * One runtime child (`runtimeSpawnSpec`) and the parent half of IPC v2 (`plugin-runtime.ts`),
 * shared by app backends and plugin runtimes. Every inbound message is validated against the
 * child union and the 4 MiB limit before it is acted on; outbound ones are checked against the
 * limit too. Calls, hooks and widget renders are numbered `p<n>`; a caller's abort or timeout
 * sends `cancel`, so the runtime aborts the handler's signal.
 */
export class RuntimeProcess {
  readonly ready: Promise<RuntimeRegistry>;
  readonly startedAt = new Date().toISOString();
  /** Settles once the child is gone, however it went. */
  private readonly gone: Promise<void>;
  private readonly child: ChildProcess;
  private readonly pending: PendingRequests;
  private nextId = 0;
  private isReady = false;
  private stopping = false;
  private exited = false;
  private stderrTail = '';
  private rejectReady: (error: Error) => void = () => undefined;

  constructor(
    spec: RuntimeSpawnSpec,
    private readonly hooks: RuntimeHooks,
    private readonly errors: RuntimeErrors,
  ) {
    // Requests reach only a ready runtime; before `ready` they fail as not running.
    this.pending = new PendingRequests(
      (message) => (this.isReady ? this.send(message) : 'gone'),
      errors,
    );
    let markExited: () => void = () => undefined;
    this.gone = new Promise((resolve) => {
      markExited = resolve;
    });
    // The spec's environment is complete: never `process.env`.
    this.child = spawn(spec.command, spec.args, {
      env: spec.env,
      cwd: spec.cwd,
      stdio: spec.stdio,
    });
    forEachLine(this.child.stdout, (line) => hooks.log('info', line));
    forEachLine(this.child.stderr, (line) => {
      this.stderrTail = `${this.stderrTail}${line}\n`.slice(-STDERR_TAIL);
      hooks.log('error', line);
    });
    let readyResolve: (registry: RuntimeRegistry) => void = () => undefined;
    this.ready = new Promise<RuntimeRegistry>((resolve, reject) => {
      readyResolve = resolve;
      this.rejectReady = reject;
    });
    // Callers attach later; a rejection before then must not be unhandled.
    this.ready.catch(() => undefined);
    const timer = setTimeout(() => {
      this.rejectReady(this.unavailable(`${errors.label} did not start within 30 seconds.`));
      void this.stop('service');
    }, READY_TIMEOUT_MS);
    this.child.on('message', (raw: unknown) => {
      const message = this.validate(raw);
      if (!message) return;
      if (message.t !== 'ready') return this.receive(message);
      clearTimeout(timer);
      this.isReady = true;
      readyResolve(message.registry);
    });
    const onExit = (code: number | null, signal: string | null) => {
      if (this.exited) return;
      clearTimeout(timer);
      this.exited = true;
      markExited();
      const failure = this.unavailable(
        this.stopping
          ? `${errors.label} stopped.`
          : `${errors.label} exited (${signal ?? `code ${code}`}). ${this.stderrTail.slice(-1000)}`.trim(),
      );
      this.rejectReady(failure);
      this.pending.rejectAll(failure);
      hooks.exit({ expected: this.stopping, code, signal, stderr: this.stderrTail });
    };
    this.child.on('exit', onExit);
    this.child.on('error', (error) => {
      this.stderrTail += `${error.message}\n`;
      // A child that never spawned (no pid) emits no `exit`.
      if (this.child.pid === undefined) onExit(null, null);
    });
  }

  get pid(): number | undefined {
    return this.exited ? undefined : this.child.pid;
  }

  get alive(): boolean {
    return !this.exited && !this.stopping;
  }

  /** Requests in flight (calls, hooks and widget renders). */
  get inflight(): number {
    return this.pending.size;
  }

  /** Runs a registered function; rejects with the runtime's error, `cancelled` or `timeout`. */
  call(target: RuntimeCallTarget, input: unknown, options: RequestOptions = {}): Promise<unknown> {
    const id = this.id();
    const stream = options.onChunk !== undefined;
    return this.pending.open(id, { t: 'call', id, target, input, stream }, options);
  }

  /** Runs the runtime's hook for `event`; resolves with its unvalidated answer. */
  hook(
    event: string,
    mode: RuntimeHookMode,
    payload: unknown,
    options: Omit<RequestOptions, 'onChunk'> = {},
  ): Promise<unknown> {
    const id = this.id();
    return this.pending.open(id, { t: 'hook', id, event, mode, payload }, options);
  }

  /** Renders one widget; resolves with the unvalidated timeline the child returned. */
  renderWidget(widgetId: string, family: RuntimeWidgetFamily, signal: AbortSignal) {
    const id = this.id();
    const message: RuntimeParentMessage = { t: 'widget', id, widgetId, family, config: {} };
    return this.pending.open(id, message, { signal, timeoutMs: 30_000 });
  }

  /**
   * Fails every request in flight with `cancelled` at once (a stop the user asked for, C24); the
   * runtime's late answers to them are dropped.
   */
  cancelAll(message: string): void {
    this.pending.rejectAll(this.errors.failure('cancelled', message));
  }

  /** Pushes a settings, language or surface event to a ready runtime. */
  push(event: RuntimeEvent): SendOutcome {
    return this.isReady ? this.send({ t: 'event', event }) : 'gone';
  }

  /** Sends one message; a message over the limit is never sent, so its sender can answer that. */
  send(message: RuntimeParentMessage): SendOutcome {
    if (this.exited || !this.child.connected) return 'gone';
    if (Buffer.byteLength(JSON.stringify(message)) > MAX_IPC_MESSAGE_BYTES) return 'too_large';
    this.child.send(message);
    return 'sent';
  }

  /**
   * Sends one capability reply. A chunk or answer the child cannot receive ends the request with
   * `payload_too_large` instead of leaving the runtime waiting; the caller then ends its flight.
   */
  replyCap(reply: RuntimeCapReply, op: string): SendOutcome {
    const sent = this.send(reply);
    if (sent === 'too_large') {
      const message = `The answer to ${op} exceeds the 4 MiB IPC limit.`;
      const error = { code: 'payload_too_large', message };
      this.send({ t: 'capResult', id: reply.id, ok: false, error });
    }
    return sent;
  }

  /**
   * Asks a ready runtime to `shutdown` (a starting one gets SIGTERM), then SIGKILL after the
   * grace; resolves once the child is gone.
   */
  stop(reason: RuntimeShutdownReason): Promise<void> {
    if (this.exited || this.stopping) return this.gone;
    this.stopping = true;
    const kill = setTimeout(() => this.child.kill('SIGKILL'), STOP_GRACE_MS);
    void this.gone.finally(() => clearTimeout(kill));
    if (!this.isReady || this.send({ t: 'shutdown', reason }) !== 'sent')
      this.child.kill('SIGTERM');
    return this.gone;
  }

  private id(): string {
    this.nextId += 1;
    return `p${this.nextId}`;
  }

  private unavailable(message: string): Error {
    return this.errors.failure(this.errors.unavailable, message);
  }

  private receive(message: Exclude<RuntimeChildMessage, { t: 'ready' }>): void {
    switch (message.t) {
      case 'chunk':
        this.pending.chunk(message.id, message.data);
        return;
      case 'result':
        if (message.ok) this.pending.resolve(message.id, message.value);
        else
          this.pending.reject(
            message.id,
            this.errors.failure(message.error.code, message.error.message),
          );
        return;
      case 'capCall':
        this.hooks.capCall(message);
        return;
      case 'subscribe':
        this.hooks.subscribe(message);
        return;
      case 'cancel':
        this.hooks.cancelCap(message.id);
        return;
      case 'publish':
        this.hooks.publish(message);
        return;
      case 'log':
        this.hooks.log(message.level, message.message);
        return;
      case 'widgetReload':
        this.hooks.widgetReload(message.widgetId);
        return;
    }
  }

  /** The message when it is valid and within the limit; otherwise reports and drops it. */
  private validate(raw: unknown): RuntimeChildMessage | null {
    const size = Buffer.byteLength(JSON.stringify(raw) ?? '');
    if (size <= MAX_IPC_MESSAGE_BYTES && ChildMessageValidator.Check(raw)) return raw;
    const id = typeof raw === 'object' && raw !== null ? Reflect.get(raw, 'id') : undefined;
    const t = typeof raw === 'object' && raw !== null ? Reflect.get(raw, 't') : undefined;
    const tooLarge = size > MAX_IPC_MESSAGE_BYTES;
    const problem = tooLarge ? 'exceeds the 4 MiB IPC limit' : 'does not match the IPC protocol';
    const kind = typeof t === 'string' ? ` of type "${t}"` : '';
    const detail = `A message${kind} from ${this.errors.label.toLowerCase()} ${problem}.`;
    this.hooks.protocolError(detail);
    if (t === 'ready') {
      // A runtime that cannot say what it registered never serves.
      this.rejectReady(this.unavailable(detail));
      void this.stop('service');
      return null;
    }
    if (typeof id !== 'string') return null;
    // Answer what the bad message was about, so nothing waits forever.
    const request = t === 'capCall' || t === 'subscribe';
    const code = tooLarge ? 'payload_too_large' : request ? 'bad_request' : 'bad_response';
    if (request) this.send({ t: 'capResult', id, ok: false, error: { code, message: detail } });
    else this.pending.reject(id, this.errors.failure(code, detail));
    return null;
  }
}
