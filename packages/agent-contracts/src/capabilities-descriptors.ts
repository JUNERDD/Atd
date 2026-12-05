import type { Static, TSchema } from 'typebox';
import {
  isCapabilityOpId,
  type CapabilityConsumerKind,
  type CapabilityEffect,
  type CapabilityHost,
  type CapabilityModuleId,
  type CapabilityTier,
  type CapabilityUi,
} from './capabilities.js';

/**
 * Descriptors of the capability registry: what each module offers, to whom, at which tier and
 * within which limits. They are code, not data: the service compiles their schemas to validate
 * every input, answer, chunk and event, and the shell's bridge types are generated from them.
 * Define ops with `capabilityOps` and modules with `capabilityModule`, which check at compile time
 * that every op id belongs to its module; the registry seed is `capabilities-modules.ts`.
 */

/** Largest serialized message a consumer transport carries by default (the runtime IPC bound). */
export const CAPABILITY_DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Bounds the broker enforces on one call. Sizes are bytes of the value serialized as UTF-8 JSON;
 * anything over them ends the call with `payload_too_large` instead of being dropped silently.
 * `timeoutMs` runs from the moment authorization passed, so time spent waiting for a consent or a
 * task confirm does not count; the call then ends with `timeout`.
 */
export interface CapabilityLimits {
  maxInputBytes: number;
  maxOutputBytes: number;
  /** Required for streaming ops: the largest single chunk. */
  maxChunkBytes?: number;
  timeoutMs: number;
}

/** A one-answer op's limits; sizes left out default to the transport bound. */
export function capabilityLimits(
  timeoutMs: number,
  sizes: { maxInputBytes?: number; maxOutputBytes?: number } = {},
): CapabilityLimits {
  return {
    maxInputBytes: sizes.maxInputBytes ?? CAPABILITY_DEFAULT_MAX_BYTES,
    maxOutputBytes: sizes.maxOutputBytes ?? CAPABILITY_DEFAULT_MAX_BYTES,
    timeoutMs,
  };
}

/** A streaming op's limits: chunks of at most 256 KiB before an answer of the transport bound. */
export function streamingCapabilityLimits(timeoutMs: number): CapabilityLimits {
  return { ...capabilityLimits(timeoutMs), maxChunkBytes: 256 * 1024 };
}

/** The `unavailable` mark of an op or event this build declares without offering it. */
export function notOfferedYet(what: string): { reason: string } {
  return { reason: `${what} is not offered by this build of Atd yet.` };
}

/**
 * One operation: its schemas (`chunk` only for streaming ops, whose chunks precede the answer),
 * tier, effect, host UI and limits. `consumers` narrows the module's consumers for this op.
 * `unavailable` marks an op this build declares but does not offer (calls end with
 * `capability_unavailable`); the registry lists it so callers and plugin reviews see it.
 */
export interface CapabilityOpDescriptor<
  I extends TSchema = TSchema,
  O extends TSchema = TSchema,
  C extends TSchema = TSchema,
> {
  input: I;
  output: O;
  chunk?: C;
  tier: CapabilityTier;
  effect: CapabilityEffect;
  ui?: CapabilityUi;
  limits: CapabilityLimits;
  consumers?: readonly CapabilityConsumerKind[];
  unavailable?: { reason: string };
}

/**
 * One event a consumer can subscribe to: the schema of each delivery, its tier (authorized like an
 * op) and the largest delivery. Subscriptions end with the consumer, a revoked consent or the host.
 */
export interface CapabilityEventDescriptor<D extends TSchema = TSchema> {
  data: D;
  tier: CapabilityTier;
  maxEventBytes: number;
  consumers?: readonly CapabilityConsumerKind[];
  unavailable?: { reason: string };
}

/** Restricts every key of `T` to an id of module `M`, mapping the value to `V`. */
type InModule<M extends string, T, V> = {
  [K in keyof T]: K extends `${M}.${string}` ? V : never;
};

/**
 * A module: its id, where it runs, the consumers it serves and its ops and events, keyed by full
 * id. Whether it is available right now is decided at run time: a host must have registered it
 * (the service at startup, the shell while its control stream is connected).
 */
export interface CapabilityModuleDescriptor<
  M extends CapabilityModuleId = CapabilityModuleId,
  O extends Record<string, CapabilityOpDescriptor> = Record<string, CapabilityOpDescriptor>,
  E extends Record<string, CapabilityEventDescriptor> = Record<string, CapabilityEventDescriptor>,
> {
  id: M;
  host: CapabilityHost;
  consumers: readonly CapabilityConsumerKind[];
  ops: O;
  events: E;
}

function assertIds(module: string, ids: readonly string[]): void {
  for (const id of ids)
    // The types already pin the module prefix; only the C1 character rules need a run-time check.
    if (!isCapabilityOpId(id) || !id.startsWith(`${module}.`))
      throw new TypeError(`Capability id ${id} is not a valid id of module ${module}.`);
}

/**
 * Declares ops of `module`, type-checked: every key must be `<module>.<op>` and every value a
 * complete descriptor. Returns `ops` unchanged, keeping each schema's static type.
 */
export function capabilityOps<
  M extends CapabilityModuleId,
  O extends InModule<M, O, CapabilityOpDescriptor>,
>(module: M, ops: O): O {
  assertIds(module, Object.keys(ops));
  return ops;
}

/** Declares events of `module`, checked like `capabilityOps`. */
export function capabilityEvents<
  M extends CapabilityModuleId,
  E extends InModule<M, E, CapabilityEventDescriptor>,
>(module: M, events: E): E {
  assertIds(module, Object.keys(events));
  return events;
}

/** Declares a module whose ops and events all carry its id. */
export function capabilityModule<
  M extends CapabilityModuleId,
  O extends InModule<M, O, CapabilityOpDescriptor> & Record<string, CapabilityOpDescriptor>,
  E extends InModule<M, E, CapabilityEventDescriptor> & Record<string, CapabilityEventDescriptor>,
>(descriptor: CapabilityModuleDescriptor<M, O, E>): CapabilityModuleDescriptor<M, O, E> {
  assertIds(descriptor.id, [...Object.keys(descriptor.ops), ...Object.keys(descriptor.events)]);
  return descriptor;
}

/** The input, answer and chunk types of an op descriptor. */
export type CapabilityOpInput<D extends CapabilityOpDescriptor> = Static<D['input']>;
export type CapabilityOpOutput<D extends CapabilityOpDescriptor> = Static<D['output']>;
export type CapabilityOpChunk<D extends CapabilityOpDescriptor> = D extends {
  chunk: infer C extends TSchema;
}
  ? Static<C>
  : never;
export type CapabilityEventData<D extends CapabilityEventDescriptor> = Static<D['data']>;
