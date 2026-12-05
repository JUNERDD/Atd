import { RuntimeFailure } from './errors.js';

/** Failures within this window count toward the circuit. */
const FAILURE_WINDOW_MS = 60_000;
/** Failures within the window that open the circuit. */
const FAILURE_LIMIT = 3;
/** Delays before restarting a resident after its first, second and later failures. */
const RESIDENT_BACKOFF_MS = [1000, 5000, 30_000] as const;

/**
 * One plugin's runtime failures: crashes, failed starts, a registry mismatch and limit stops.
 * Three within a minute open the circuit: the runtime is `failed` and refuses to start until the
 * user restarts it, the plugin changes (a new revision, review, trust or switch) or the service
 * restarts, so a runtime that crashes on start does not respawn on every hook or event. A new
 * revision starts with a closed circuit.
 */
export class RuntimeHealth {
  /** Why it last stopped against its will. */
  failure: RuntimeFailure | undefined;
  private failures: number[] = [];
  private open = false;
  /** The revision the failures in the window happened on. */
  private revision: string | undefined;

  get failed(): boolean {
    return this.open;
  }

  /** Records a failure of `revision`; answers whether the circuit is now open. */
  record(failure: RuntimeFailure, revision: string, now = Date.now()): boolean {
    if (revision !== this.revision) this.reset();
    this.revision = revision;
    this.failure = failure;
    this.failures = [...this.failures.filter((at) => now - at < FAILURE_WINDOW_MS), now];
    if (this.failures.length >= FAILURE_LIMIT) this.open = true;
    return this.open;
  }

  /** Throws `runtime_failed` while the circuit is open for `revision`. */
  check(revision: string): void {
    if (this.open && revision !== this.revision) this.reset();
    if (this.open)
      throw new RuntimeFailure(
        'runtime_failed',
        `The plugin runtime failed ${FAILURE_LIMIT} times in a minute and was stopped` +
          (this.failure ? `: ${this.failure.message}` : '.'),
      );
  }

  /** How long a resident waits before its restart after the failures in the window. */
  backoffMs(): number {
    const index = Math.min(this.failures.length, RESIDENT_BACKOFF_MS.length) - 1;
    return RESIDENT_BACKOFF_MS[Math.max(0, index)] ?? RESIDENT_BACKOFF_MS[0];
  }

  /** Closes the circuit and forgets past failures (restart, change). */
  reset(): void {
    this.revision = undefined;
    this.open = false;
    this.failures = [];
    this.failure = undefined;
  }
}
