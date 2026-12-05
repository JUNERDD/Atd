// @ts-check
/**
 * The runtime child's half of IPC v2 (`@atd/agent-contracts` `plugin-runtime.ts`): sending with
 * the size limit, and the requests the child makes (capability ops and module event
 * subscriptions). What the parent asks for is served by `bootstrap.mjs`.
 */
import { createStream } from './channel.mjs';
import { fromWire, toWire } from './wire.mjs';

/** @typedef {import('../src/contracts.ts').RuntimeChildMessage} ChildMessage */
/** @typedef {import('../src/contracts.ts').RuntimeParentMessage} ParentMessage */
/** @typedef {import('../src/contracts.ts').AppError} AppError */

/**
 * `MAX_IPC_MESSAGE_BYTES` of the contract. The runtime cannot import the contracts package: the
 * sandbox lets the child read only its code, this runtime and its data directory.
 */
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

/** An error with the `{code, message}` the protocol carries, and a capability's `remedy`. */
export class WireFailure extends Error {
  /** @param {string} code @param {string} message @param {string} [remedy] */
  constructor(code, message, remedy) {
    super(message);
    this.code = code;
    if (remedy !== undefined) this.remedy = remedy;
  }
}

/**
 * Sends one message; throws `payload_too_large` instead of sending an oversized one.
 * @param {ChildMessage} message
 */
export function send(message) {
  if (!process.send) throw new Error('The runtime needs an IPC channel to the service.');
  if (Buffer.byteLength(JSON.stringify(message)) > MAX_MESSAGE_BYTES) {
    throw new WireFailure('payload_too_large', 'The message exceeds the 4 MiB IPC limit.');
  }
  process.send(message);
}

/**
 * The `{code, message}` of anything thrown.
 * @param {unknown} error
 * @param {string} fallbackCode
 * @returns {AppError}
 */
export function toWireError(error, fallbackCode) {
  const code = error instanceof WireFailure ? error.code : fallbackCode;
  const message = error instanceof Error ? error.message : String(error);
  return { code, message: message.slice(0, 4000) };
}

/**
 * @typedef {object} PendingCap
 * @property {(data: unknown) => void} chunk
 * @property {(value: unknown) => void} resolve
 * @property {(error: unknown) => void} reject
 */

/** @type {Map<string, PendingCap>} */
const pending = new Map();
let nextCapId = 0;

/**
 * Posts a `capCall` or `subscribe` and registers its reply handlers.
 * @param {(id: string) => ChildMessage} build
 * @param {PendingCap} handlers
 */
function request(build, handlers) {
  nextCapId += 1;
  const id = `c${nextCapId}`;
  pending.set(id, handlers);
  try {
    send(build(id));
  } catch (error) {
    pending.delete(id);
    handlers.reject(error);
  }
  return id;
}

/** Stops waiting for request `id` and tells the parent, once. */
function abandon(/** @type {string} */ id) {
  if (!pending.delete(id)) return;
  send({ t: 'cancel', id });
}

/**
 * How long `capCall` waits for its answer before failing with `timeout` and cancelling the
 * request: above the longest operation that answers once (`ai.generate`, which the service bounds
 * at 20 minutes) plus the 5 minutes a first use may wait for the user's consent. It only ends a
 * request whose answer never comes; streams and subscriptions end with their reader.
 */
export const CAP_CALL_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * A capability op that answers once (`net.fetch`, `ai.generate`…). The parent validates the
 * input and the answer against the op's schemas, so the caller states the type it gets. Aborting
 * `signal` stops waiting and cancels the request, rejecting with the signal's reason as `fetch`
 * does.
 * @template T
 * @param {string} op
 * @param {unknown} input
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<T>}
 */
export function capCall(op, input, options = {}) {
  const { signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const id = request((id) => ({ t: 'capCall', id, op, input: toWire(input) }), {
      chunk: () => {},
      resolve: (value) => {
        done();
        resolve(/** @type {T} */ (value));
      },
      reject: (error) => {
        done();
        reject(error);
      },
    });
    function onAbort() {
      done();
      abandon(id);
      reject(signal?.reason);
    }
    // A request that could not be sent has already failed.
    if (!pending.has(id)) return;
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      if (!pending.has(id)) return;
      done();
      abandon(id);
      reject(new WireFailure('timeout', `${op} did not answer within 30 minutes.`));
    }, CAP_CALL_TIMEOUT_MS);
  });
}

/**
 * A streaming capability op; leaving the stream early sends `cancel` to the parent.
 * @template Chunk, Result
 * @param {string} op
 * @param {unknown} input
 * @returns {import('./channel.mjs').StreamHandle<Chunk, Result>}
 */
export function capStream(op, input) {
  /** @type {string | null} */
  let id = null;
  /** @type {import('./channel.mjs').StreamSink<Chunk, Result>} */
  const sink = createStream(() => {
    if (id !== null) abandon(id);
  });
  id = request((id) => ({ t: 'capCall', id, op, input: toWire(input) }), {
    chunk: (data) => sink.push(/** @type {Chunk} */ (data)),
    resolve: (value) => sink.finish(/** @type {Result} */ (value)),
    reject: sink.fail,
  });
  return sink.handle;
}

/**
 * Subscribes to a module event (plugin runtimes only): each event is an item of the stream, which
 * ends when the source ends and fails when the subscription is refused, revoked or cancelled.
 * Leaving the stream unsubscribes.
 * @template Data
 * @param {string} event
 * @returns {import('./channel.mjs').StreamHandle<Data, null>}
 */
export function capSubscribe(event) {
  /** @type {string | null} */
  let id = null;
  /** @type {import('./channel.mjs').StreamSink<Data, null>} */
  const sink = createStream(() => {
    if (id !== null) abandon(id);
  });
  id = request((id) => ({ t: 'subscribe', id, event }), {
    chunk: (data) => sink.push(/** @type {Data} */ (data)),
    resolve: () => sink.finish(null),
    reject: sink.fail,
  });
  return sink.handle;
}

/**
 * Routes a `capChunk` or `capResult` to the request it answers; late replies to cancelled
 * requests are dropped.
 * @param {Extract<ParentMessage, { t: 'capChunk' | 'capResult' }>} message
 */
export function answerCap(message) {
  const handlers = pending.get(message.id);
  if (!handlers) return;
  if (message.t === 'capChunk') {
    handlers.chunk(fromWire(message.data));
    return;
  }
  pending.delete(message.id);
  if (message.ok) handlers.resolve(fromWire(message.value));
  else
    handlers.reject(
      new WireFailure(message.error.code, message.error.message, message.error.remedy),
    );
}
