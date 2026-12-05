import type { RuntimeParentMessage } from '@atd/agent-contracts';

/**
 * How the owner names and reports failures: app backends answer with `AppFailure`s and their own
 * codes, plugin runtimes with `RuntimeFailure`s. `failure` also carries the runtime's own
 * `{code, message}` when a request fails inside it.
 */
export interface RuntimeErrors {
  /** `The app backend`, `The plugin runtime`: the subject of the messages below. */
  label: string;
  /** The code of a request to a runtime that is not running or did not start. */
  unavailable: string;
  failure: (code: string, message: string) => Error;
}

/** What became of a message to the child: sent, not sent because it exited, or over the limit. */
export type SendOutcome = 'sent' | 'gone' | 'too_large';

export interface RequestOptions {
  signal?: AbortSignal;
  /** Makes a `call` streaming: each `chunk` comes here before the result. */
  onChunk?: (data: unknown) => void;
  timeoutMs?: number;
}

interface Pending {
  chunk?: (data: unknown) => void;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * The parent's open requests to one runtime (`call`, `hook`, `widget`), by id: each ends with the
 * runtime's `result`, the caller's abort or its timeout (both send `cancel`, so the runtime
 * aborts the handler's signal), or the runtime's exit.
 */
export class PendingRequests {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly send: (message: RuntimeParentMessage) => SendOutcome,
    private readonly errors: RuntimeErrors,
  ) {}

  get size(): number {
    return this.pending.size;
  }

  /** Sends `message` (request `id`) and waits for its answer. */
  open(id: string, message: RuntimeParentMessage, options: RequestOptions): Promise<unknown> {
    const { signal } = options;
    const { failure, label, unavailable } = this.errors;
    if (signal?.aborted) return Promise.reject(failure('cancelled', 'Cancelled.'));
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
      };
      const fail = (error: Error) => {
        done();
        reject(error);
      };
      const onAbort = () => {
        this.send({ t: 'cancel', id });
        fail(failure('cancelled', 'The call was cancelled.'));
      };
      this.pending.set(id, {
        ...(options.onChunk ? { chunk: options.onChunk } : {}),
        resolve: (value) => {
          done();
          resolve(value);
        },
        reject: fail,
      });
      if (options.timeoutMs !== undefined)
        timer = setTimeout(() => {
          this.send({ t: 'cancel', id });
          fail(failure('timeout', `${label} did not answer in time.`));
        }, options.timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      const sent = this.send(message);
      if (sent === 'gone') fail(failure(unavailable, `${label} is not running.`));
      else if (sent === 'too_large')
        fail(failure('payload_too_large', 'The input exceeds the 4 MiB IPC limit.'));
    });
  }

  chunk(id: string, data: unknown): void {
    this.pending.get(id)?.chunk?.(data);
  }

  resolve(id: string, value: unknown): void {
    this.pending.get(id)?.resolve(value);
  }

  reject(id: string, error: Error): void {
    this.pending.get(id)?.reject(error);
  }

  /** The runtime is gone: every open request fails with `error`. */
  rejectAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
