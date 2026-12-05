import type { CapabilityModuleId } from '@atd/agent-contracts';
import { callCancelled, type CapabilityFailure } from './errors.js';

/** What a running call or subscription is known by when something must end it. */
export interface FlightScope {
  pluginId: string | undefined;
  module: CapabilityModuleId;
  /** The consent subject that authorized it, if any. */
  subject: string | undefined;
  /** The host registration serving it (`HostRegistration.id`). */
  registration: number;
}

interface Flight extends FlightScope {
  stop: (failure: CapabilityFailure) => void;
}

export interface FlightOptions {
  /** The caller's signal: aborting it ends the call `cancelled`. */
  signal: AbortSignal | undefined;
  /** Ends a call with `timeout()` after this long; subscriptions pass none. */
  timeout?: { ms: number; failure: () => CapabilityFailure };
}

/**
 * The broker's running calls and subscriptions. Each one ends at the first of: its host's
 * answer, the caller cancelling, its time limit, or `terminate` (a revoked consent, a removed
 * plugin, a host that went away). Its failure settles the call at once; the host sees the same
 * failure as its signal's abort reason, and anything it delivers afterwards is ignored.
 */
export class Flights {
  private readonly live = new Set<Flight>();

  /**
   * Runs `body` as one flight. `body` gets the flight's signal and `fail`, which ends the flight
   * with a failure of its own (an invalid chunk, an oversized event).
   */
  run<T>(
    scope: FlightScope,
    options: FlightOptions,
    body: (signal: AbortSignal, fail: (failure: CapabilityFailure) => void) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const { signal, timeout } = options;
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      let done = false;
      const finish = () => {
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onCallerAbort);
        this.live.delete(flight);
      };
      const stop = (failure: CapabilityFailure) => {
        if (done) return;
        finish();
        controller.abort(failure);
        reject(failure);
      };
      const flight: Flight = { ...scope, stop };
      const onCallerAbort = () => stop(callCancelled());
      this.live.add(flight);
      if (timeout) {
        timer = setTimeout(() => stop(timeout.failure()), timeout.ms);
        timer.unref();
      }
      signal?.addEventListener('abort', onCallerAbort, { once: true });
      if (signal?.aborted) return stop(callCancelled());
      body(controller.signal, stop).then(
        (value) => {
          if (done) return;
          finish();
          resolve(value);
        },
        (error: unknown) => {
          if (done) return;
          finish();
          reject(error);
        },
      );
    });
  }

  /** Ends every flight `match` selects with `failure`; returns how many. */
  terminate(match: (scope: FlightScope) => boolean, failure: CapabilityFailure): number {
    let ended = 0;
    // `stop` deletes the flight; a Set iteration tolerates deleting the current entry.
    for (const flight of this.live)
      if (match(flight)) {
        flight.stop(failure);
        ended += 1;
      }
    return ended;
  }
}
