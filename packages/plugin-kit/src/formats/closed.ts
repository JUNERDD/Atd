import type { Static, TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { isRecord, report, type AdapterContext } from './context.js';

/**
 * Closed-schema reading for manifest sections: fields a schema does not define are reported as
 * `unknown-field` and dropped, then the rest is validated. A value that still fails is reported as
 * `invalid-component` and skipped, so one bad entry never rejects its siblings or the plugin.
 */

/** Where a value sits in the manifest, for messages: `best.atd.contributes.tools[0]`. */
export type ManifestLocation = string;

function definedKeys(schema: Record<string, unknown>): Set<string> | null {
  if (schema.additionalProperties !== false || !isRecord(schema.properties)) return null;
  return new Set(Object.keys(schema.properties));
}

/** The `anyOf` branch whose `kind` constant matches the value's `kind`, if any. */
function unionBranch(
  branches: readonly unknown[],
  value: Record<string, unknown>,
): Record<string, unknown> | null {
  for (const branch of branches) {
    if (!isRecord(branch) || !isRecord(branch.properties)) continue;
    const kind = branch.properties.kind;
    if (isRecord(kind) && kind.const === value.kind) return branch;
  }
  return null;
}

/**
 * A copy of `value` without the fields `schema` does not define, at any depth. Records (pattern
 * properties) and objects that allow extra fields keep every key. Each dropped field is reported.
 */
function strip(
  ctx: AdapterContext,
  schema: unknown,
  value: unknown,
  at: ManifestLocation,
  path: string,
): unknown {
  if (!isRecord(schema)) return value;
  if (Array.isArray(value)) {
    return isRecord(schema.items)
      ? value.map((entry, index) => strip(ctx, schema.items, entry, `${at}[${index}]`, path))
      : value;
  }
  if (!isRecord(value)) return value;
  if (Array.isArray(schema.anyOf)) {
    const branch = unionBranch(schema.anyOf, value);
    return branch === null ? value : strip(ctx, branch, value, at, path);
  }
  const keys = definedKeys(schema);
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (keys !== null && !keys.has(key)) {
      report(ctx, 'warning', 'unknown-field', `Field "${at}.${key}" is not defined; ignored.`, {
        path,
      });
      continue;
    }
    result[key] = Object.hasOwn(properties, key)
      ? strip(ctx, properties[key], entry, `${at}.${key}`, path)
      : entry;
  }
  return result;
}

/** The first validation problem, as `at/field: message`. */
function firstError(schema: TSchema, value: unknown, at: ManifestLocation): string {
  const [error] = Value.Errors(schema, value);
  if (error === undefined) return `${at} is invalid.`;
  return `${at}${error.instancePath.replace(/\//g, '.')}: ${error.message}.`;
}

/**
 * Reads one manifest value against a closed schema. Returns the stripped value when it is valid,
 * or null after reporting why it is skipped. `component` names the item for the diagnostic.
 */
export function readClosed<T extends TSchema>(
  ctx: AdapterContext,
  schema: T,
  value: unknown,
  at: ManifestLocation,
  path: string,
  component?: { kind: string; name: string },
): Static<T> | null {
  const stripped = strip(ctx, schema, value, at, path);
  if (Value.Check(schema, stripped)) return stripped;
  report(ctx, 'warning', 'invalid-component', `${firstError(schema, stripped, at)} Skipped.`, {
    path,
    ...(component === undefined ? {} : { component }),
  });
  return null;
}

/**
 * Reads a manifest list entry by entry against `entry`. A value that is not a list is reported
 * and read as empty; invalid entries are skipped one by one.
 */
export function readClosedList<T extends TSchema>(
  ctx: AdapterContext,
  entry: T,
  value: unknown,
  at: ManifestLocation,
  path: string,
): Static<T>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    report(ctx, 'warning', 'invalid-component', `${at} must be a list; ignored.`, { path });
    return [];
  }
  return value.flatMap((item, index) => {
    const read = readClosed(ctx, entry, item, `${at}[${index}]`, path);
    return read === null ? [] : [read];
  });
}
