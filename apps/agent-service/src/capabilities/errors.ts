import { errorMessage, type CapabilityError, type CapabilityRemedy } from '@atd/agent-contracts';

/**
 * A capability call's failure: a broker code (`CapabilityErrorCode`), `bad_request` or `internal`,
 * or a code an op's host raised. Hosts throw it for failures their consumer should read
 * (`not_found`, `auth_required`…); anything else a host throws reaches the consumer as `internal`
 * with the error's message.
 */
export class CapabilityFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly remedy?: CapabilityRemedy,
  ) {
    super(message);
    this.name = 'CapabilityFailure';
  }

  toWire(): CapabilityError {
    return {
      code: this.code,
      message: this.message.slice(0, 4000),
      ...(this.remedy ? { remedy: this.remedy } : {}),
    };
  }
}

export const capabilityUnavailable = (message: string, remedy?: CapabilityRemedy) =>
  new CapabilityFailure('capability_unavailable', message, remedy);

export const capabilityDenied = (message: string, remedy?: CapabilityRemedy) =>
  new CapabilityFailure('capability_denied', message, remedy);

export const capabilityGone = (message: string) =>
  new CapabilityFailure('capability_gone', message);

export const payloadTooLarge = (message: string) =>
  new CapabilityFailure('payload_too_large', message);

export const callCancelled = () => new CapabilityFailure('cancelled', 'The caller cancelled.');

export const callTimedOut = (opId: string, timeoutMs: number) =>
  new CapabilityFailure(
    'timeout',
    `${opId} did not answer within ${Math.round(timeoutMs / 1000)} s.`,
  );

/** The failure anything thrown during a call stands for. */
export function toCapabilityFailure(error: unknown): CapabilityFailure {
  if (error instanceof CapabilityFailure) return error;
  return new CapabilityFailure('internal', errorMessage(error));
}

/**
 * HTTP statuses of the broker's codes, for routes that answer a capability failure; a host's own
 * code maps through its route's existing table.
 */
export const CAPABILITY_FAILURE_STATUS: ReadonlyMap<string, number> = new Map([
  ['bad_request', 400],
  ['capability_denied', 403],
  ['capability_gone', 410],
  ['payload_too_large', 413],
  ['cancelled', 499],
  ['internal', 500],
  ['capability_unavailable', 503],
  ['timeout', 504],
]);
