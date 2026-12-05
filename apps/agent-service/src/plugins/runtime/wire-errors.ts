import {
  APP_CAPABILITY_OPS,
  CAPABILITY_MODULES,
  capabilityModuleOf,
  isCapabilityModuleId,
  type CapabilityError,
  type CapabilityOpDescriptor,
} from '@atd/agent-contracts';
import { toAppError } from '../../apps/errors.js';
import { toCapabilityFailure } from '../../capabilities/errors.js';

/** How a runtime reads a failed capability request `op` (IPC v2 `capResult` error). */
export type CapabilityWireError = (error: unknown, op: string) => CapabilityError;

/** A plugin reads the broker's failure as it is, with the remedy its consent UI offers. */
export const pluginWireError: CapabilityWireError = (error) => toCapabilityFailure(error).toWire();

/** Why the registry declares `op` without offering it, when it does. */
function unavailableReason(op: string): string | undefined {
  const module = capabilityModuleOf(op);
  if (!isCapabilityModuleId(module)) return undefined;
  const ops: Readonly<Record<string, CapabilityOpDescriptor>> = CAPABILITY_MODULES[module].ops;
  return Object.hasOwn(ops, op) ? ops[op]?.unavailable?.reason : undefined;
}

/**
 * A user app's backend reads the codes its App SDK documents (C9), whoever runs it: the broker's
 * `capability_denied` is `app_capability_denied` and the remedy goes (`toAppError`), and an app
 * op this build declares without offering (`memory.write`) is `not_implemented`, as the apps'
 * own capability proxy answered it before every app's backend reached the broker.
 */
export const appWireError: CapabilityWireError = (error, op) => {
  const failure = toCapabilityFailure(error);
  const reason = unavailableReason(op);
  if (failure.code === 'capability_unavailable' && Object.hasOwn(APP_CAPABILITY_OPS, op) && reason)
    return {
      code: 'not_implemented',
      message: `${op} is not available yet: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`,
    };
  return toAppError(failure);
};
