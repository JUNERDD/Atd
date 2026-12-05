import type { TSchema } from 'typebox';
import { Compile, type Validator } from 'typebox/compile';
import { CapabilityFailure, payloadTooLarge } from './errors.js';

/**
 * Validators of the registry's schemas, compiled on first use: every call checks its input and
 * answer (and each chunk), so compiling once is worth it. Compiling evaluates generated code,
 * which only the service may do; the shared contracts stay uncompiled.
 */
const compiled = new WeakMap<TSchema, Validator>();

function validator(schema: TSchema): Validator {
  let found = compiled.get(schema);
  if (!found) {
    found = Compile(schema);
    compiled.set(schema, found);
  }
  return found;
}

/** The first way `value` breaks `schema`, or undefined when it conforms. */
export function schemaIssue(schema: TSchema, value: unknown): string | undefined {
  const check = validator(schema);
  if (check.Check(value)) return undefined;
  const issue = check.Errors(value)[0];
  return issue ? `${issue.instancePath || '/'} ${issue.message}` : 'invalid value';
}

/** Input that breaks its op's schema: the caller's mistake. */
export function checkInput(opId: string, schema: TSchema, value: unknown): void {
  const issue = schemaIssue(schema, value);
  if (issue) throw new CapabilityFailure('bad_request', `Invalid input for ${opId}: ${issue}.`);
}

/** An answer, chunk or event that breaks its schema: the host's mistake. */
export function checkProduced(what: string, schema: TSchema, value: unknown): void {
  const issue = schemaIssue(schema, value);
  if (issue)
    throw new CapabilityFailure('internal', `${what} did not match its contract: ${issue}.`);
}

/** Bytes of `value` serialized as UTF-8 JSON, as a transport would carry it. */
export function jsonBytes(value: unknown): number {
  const text = JSON.stringify(value);
  return text === undefined ? 0 : Buffer.byteLength(text, 'utf8');
}

/** Fails with `payload_too_large` when `value` serializes to more than `limit` bytes. */
export function checkSize(what: string, value: unknown, limit: number): void {
  const bytes = jsonBytes(value);
  if (bytes > limit)
    throw payloadTooLarge(`${what} is ${bytes} bytes, over its limit of ${limit} bytes.`);
}
