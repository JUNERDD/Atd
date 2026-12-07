import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ConflictError } from './errors.js';

export const UPDATE_LEASE_MS = 10_000;

export type UpdateOperation = 'acquire' | 'renew' | 'commit' | 'release' | 'rollback';

interface Lease {
  id: string;
  connection: string;
  expires: number;
  rollbackToken?: string;
}

/** A synchronous boundary shared by mutation admission and the shell's update handoff. */
export class UpdateQuiescence {
  private lease: Lease | undefined;
  private preparing = 0;

  constructor(
    private readonly connectionId: () => string | undefined,
    private readonly busy: () => boolean,
    private readonly now = () => performance.now(),
  ) {}

  held(): boolean {
    return this.current() !== undefined;
  }

  assertOpen(): void {
    if (this.held()) throw new ConflictError('An app update is preparing to restart Atd.');
  }

  /** Hold admission from the first await through the write that exposes the work to the ledger. */
  reserve(): () => void {
    this.assertOpen();
    this.preparing += 1;
    return () => {
      this.preparing -= 1;
    };
  }

  change(
    operation: UpdateOperation,
    id: string,
    pendingWork: boolean,
    rollbackToken?: string,
  ): string | undefined {
    const lease = this.current();
    const connection = this.connectionId();
    if (!connection) throw new ConflictError('The shell control connection is unavailable.');
    if (operation === 'acquire') {
      if (lease) {
        if (lease.id !== id || lease.connection !== connection) throw staleLease();
        if (lease.rollbackToken === undefined) lease.expires = this.now() + UPDATE_LEASE_MS;
        return;
      }
      this.assertIdle(pendingWork);
      this.lease = { id, connection, expires: this.now() + UPDATE_LEASE_MS };
      return;
    }
    if (!lease && operation === 'release') return;
    if (lease?.id !== id) throw staleLease();
    // The authenticated HTTP transaction survives a reconnect of the shell's control stream.
    // A committed transaction can recover its lost receipt. A plain release can never unseal it.
    if (lease.rollbackToken === undefined && lease.connection !== connection) throw staleLease();
    if (operation === 'commit') {
      if (lease.rollbackToken === undefined) {
        this.assertIdle(pendingWork);
        // A delayed pre-commit release cannot reopen admission after a successful handoff.
        // Return the same abort authority to a commit retry whose first reply was lost.
        lease.rollbackToken = randomBytes(32).toString('hex');
      }
      return lease.rollbackToken;
    }
    if (operation === 'rollback') {
      if (!matchesRollback(lease.rollbackToken, rollbackToken)) throw staleLease();
      this.lease = undefined;
      return;
    }
    if (lease.rollbackToken !== undefined) throw staleLease();
    if (operation === 'release') this.lease = undefined;
    else lease.expires = this.now() + UPDATE_LEASE_MS;
  }

  private assertIdle(pendingWork: boolean): void {
    if (this.preparing || pendingWork || this.busy())
      throw new ConflictError('Finish active and queued work before installing the update.');
  }

  private current(): Lease | undefined {
    const lease = this.lease;
    if (
      lease &&
      lease.rollbackToken === undefined &&
      (lease.expires <= this.now() || lease.connection !== this.connectionId())
    )
      this.lease = undefined;
    return this.lease;
  }
}

function matchesRollback(expected: string | undefined, provided: string | undefined): boolean {
  if (!expected || !provided || provided.length !== expected.length) return false;
  const candidate = Buffer.from(provided);
  return candidate.length === expected.length && timingSafeEqual(Buffer.from(expected), candidate);
}

function staleLease(): ConflictError {
  return new ConflictError('The update lease is no longer owned by this shell.');
}
